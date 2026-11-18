"""Shared job machinery: envelope validation, disposition, and the Service Bus receive loop.

One Container App Job image runs one handler (`python -m app.jobs.<name>`). The processing core
(`process_message`) has no Service Bus dependency, so it is unit-tested directly.
"""

from __future__ import annotations

import enum
import json
import uuid
from collections.abc import Callable
from dataclasses import dataclass

import structlog
from pydantic import BaseModel, ConfigDict, ValidationError
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session, sessionmaker

from app.config import settings
from app.services.action_catalog import ActionDefinition, is_action_enabled
from app.services.month_save import AccountOwnershipError, fail_command

logger = structlog.get_logger()

# (db, message_id, user_id, payload) -> None. Raises to signal failure.
Handler = Callable[[Session, uuid.UUID, uuid.UUID, dict], object]


class Disposition(enum.StrEnum):
    COMPLETE = "complete"
    DEAD_LETTER = "dead_letter"


class Envelope(BaseModel):
    model_config = ConfigDict(extra="forbid")

    action: str
    correlationId: uuid.UUID  # noqa: N815 - wire format
    userId: uuid.UUID  # noqa: N815
    payload: dict
    version: int
    timestamp: str


@dataclass(frozen=True)
class JobSpec:
    definition: ActionDefinition
    handle: Handler
    sessions: bool = False  # month.save uses session-enabled subscriptions (ordering)


def process_message(
    session_factory: sessionmaker[Session], spec: JobSpec, raw_body: str
) -> Disposition:
    """Validate and handle one message. Transient DB errors propagate (caller abandons)."""
    try:
        envelope = Envelope.model_validate_json(raw_body)
    except (ValidationError, json.JSONDecodeError) as exc:
        logger.warning("invalid_envelope", action=spec.definition.name, error=type(exc).__name__)
        return Disposition.DEAD_LETTER

    if envelope.action != spec.definition.name or envelope.version != 1:
        logger.warning("unexpected_action_or_version", action=envelope.action)
        return Disposition.DEAD_LETTER

    with session_factory() as db:
        try:
            spec.handle(db, envelope.correlationId, envelope.userId, envelope.payload)
            db.commit()
            return Disposition.COMPLETE
        except OperationalError:
            db.rollback()
            raise  # transient: Service Bus redelivers, inbox keeps it safe
        except (ValidationError, AccountOwnershipError) as exc:
            db.rollback()
            logger.warning(
                "poison_message", action=envelope.action, correlation_id=str(envelope.correlationId)
            )
            _record_failure(session_factory, envelope.correlationId, type(exc).__name__)
            return Disposition.DEAD_LETTER


def _record_failure(
    session_factory: sessionmaker[Session], command_id: uuid.UUID, reason: str
) -> None:
    with session_factory() as db:
        fail_command(db, command_id, reason)
        db.commit()


def run_job(spec: JobSpec) -> int:
    """Receive and process available messages, then exit (scale-to-zero friendly)."""
    from azure.servicebus import NEXT_AVAILABLE_SESSION

    from app.db import SessionLocal
    from app.messaging.servicebus import build_client

    if not is_action_enabled(spec.definition.name, settings):
        # Leave messages untouched so they stay observable and are retried once re-enabled.
        logger.warning("job_disabled", action=spec.definition.name)
        return 0

    logger.info(
        "job_started", action=spec.definition.name, subscription=spec.definition.subscription
    )
    with build_client() as client:
        while True:
            receiver = client.get_subscription_receiver(
                settings.action_topic,
                spec.definition.subscription,
                session_id=NEXT_AVAILABLE_SESSION if spec.sessions else None,
                max_wait_time=5,
            )
            with receiver:
                messages = receiver.receive_messages(max_message_count=20, max_wait_time=5)
                if not messages:
                    logger.info("job_idle_exit", action=spec.definition.name)
                    return 0
                for message in messages:
                    try:
                        disposition = process_message(SessionLocal, spec, str(message))
                    except Exception:
                        logger.exception("transient_failure", action=spec.definition.name)
                        receiver.abandon_message(message)
                        continue
                    if disposition is Disposition.DEAD_LETTER:
                        receiver.dead_letter_message(message, reason="invalid-or-poison")
                    else:
                        receiver.complete_message(message)
