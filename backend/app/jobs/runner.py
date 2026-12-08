"""Job machinery: envelope validation, disposition, and the Service Bus receive loop.

The processing core (`process_message`) has no Service Bus dependency, so the same code runs in
Container App Jobs, in the in-process local transport, and in unit tests.
"""

from __future__ import annotations

import enum
import uuid
from collections.abc import Callable
from dataclasses import dataclass

import structlog
from pydantic import BaseModel, ConfigDict, ValidationError
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session, sessionmaker

from app.config import settings
from app.services.month_save import AccountNameConflictError, AccountOwnershipError, finish_command
from app.services.outbox import ENVELOPE_VERSION

logger = structlog.get_logger()


@dataclass(frozen=True)
class JobSpec:
    action: str  # message subject, e.g. "month.save"
    subscription: str  # Service Bus subscription the job reads
    feature_setting: str  # Settings flag that switches this job on and off
    # handle(db, *, message_id, user_id, payload). Raises to signal failure; the caller commits.
    handle: Callable[..., object]
    sessions: bool = False  # month.save uses session-enabled subscriptions (ordering)

    @property
    def enabled(self) -> bool:
        return settings.feature_job_execution_enabled and bool(
            getattr(settings, self.feature_setting)
        )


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


def process_message(
    session_factory: sessionmaker[Session], spec: JobSpec, raw_body: str
) -> Disposition:
    """Validate and handle one message. Transient DB errors propagate (caller abandons)."""
    try:
        envelope = Envelope.model_validate_json(raw_body)  # also rejects malformed JSON
    except ValidationError:
        logger.warning("invalid_envelope", action=spec.action)
        return Disposition.DEAD_LETTER

    if envelope.action != spec.action or envelope.version != ENVELOPE_VERSION:
        logger.warning("unexpected_action_or_version", action=envelope.action)
        return Disposition.DEAD_LETTER

    with session_factory() as db:
        try:
            spec.handle(
                db,
                message_id=envelope.correlationId,
                user_id=envelope.userId,
                payload=envelope.payload,
            )
            db.commit()
            return Disposition.COMPLETE
        except OperationalError:
            db.rollback()
            raise  # transient: Service Bus redelivers, the inbox keeps it safe
        except (ValidationError, AccountOwnershipError, AccountNameConflictError) as exc:
            db.rollback()
            logger.warning(
                "poison_message", action=envelope.action, correlation_id=str(envelope.correlationId)
            )
            finish_command(db, envelope.correlationId, "failed", error=type(exc).__name__)
            db.commit()
            return Disposition.DEAD_LETTER
        except Exception as exc:
            # Anything else is unexpected, but it still must not be allowed to crash-loop forever:
            # with no `except` here, `run_job` only abandons the message (lock released, redelivered
            # unchanged) and never touches `Command`, so the frontend's poll never resolves and the
            # message, if it's genuinely unretriable, redelivers until it's silently dead-lettered
            # with the command stuck "pending" forever. Treat it the same as a known poison message.
            db.rollback()
            logger.exception(
                "unexpected_apply_failure",
                action=envelope.action,
                correlation_id=str(envelope.correlationId),
            )
            finish_command(db, envelope.correlationId, "failed", error=type(exc).__name__)
            db.commit()
            return Disposition.DEAD_LETTER


def run_job(spec: JobSpec) -> int:
    """Receive and process available messages, then exit (scale-to-zero friendly)."""
    from azure.servicebus import NEXT_AVAILABLE_SESSION
    from azure.servicebus.exceptions import OperationTimeoutError

    from app.db import SessionLocal
    from app.messaging.servicebus import build_client

    if not spec.enabled:
        # Leave messages untouched so they stay observable and are retried once re-enabled.
        logger.warning("job_disabled", action=spec.action)
        return 0

    logger.info("job_started", action=spec.action, subscription=spec.subscription)
    with build_client() as client:
        while True:
            try:
                receiver = client.get_subscription_receiver(
                    settings.action_topic,
                    spec.subscription,
                    session_id=NEXT_AVAILABLE_SESSION if spec.sessions else None,
                    max_wait_time=30,
                )
            except OperationTimeoutError:
                # Only reachable for session-enabled subscriptions: no session was available to
                # lock within the wait window, which is the normal "nothing to do yet" case for a
                # scale-to-zero job, not a failure. The non-session path (session_id=None) doesn't
                # acquire a session lock here, so it can't time out this way.
                if not spec.sessions:
                    raise
                logger.info("job_idle_exit", action=spec.action)
                return 0
            with receiver:
                messages = receiver.receive_messages(max_message_count=20, max_wait_time=5)
                if not messages:
                    logger.info("job_idle_exit", action=spec.action)
                    return 0
                for message in messages:
                    try:
                        disposition = process_message(SessionLocal, spec, str(message))
                    except Exception:
                        logger.exception("transient_failure", action=spec.action)
                        receiver.abandon_message(message)
                        continue
                    if disposition is Disposition.DEAD_LETTER:
                        receiver.dead_letter_message(message, reason="invalid-or-poison")
                    else:
                        receiver.complete_message(message)
