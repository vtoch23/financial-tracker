"""Transactional outbox: events are written with the data, then published by a relay.

Delivery is at-least-once. If the process dies between send and commit a row is sent again, which
is safe because both the topic (duplicate detection on the message id) and the consumer (inbox)
deduplicate.
"""

from __future__ import annotations

import json
import uuid
from datetime import UTC, datetime
from typing import Protocol

import structlog
from sqlalchemy import Select, select
from sqlalchemy.orm import Session

from app.models import Outbox

logger = structlog.get_logger()

ENVELOPE_VERSION = 1


def enqueue_event(
    db: Session,
    action: str,
    *,
    user_id: uuid.UUID,
    payload: dict,
    correlation_id: uuid.UUID | None = None,
) -> None:
    """Add an event to the outbox in the caller's transaction (the caller commits)."""
    db.add(
        Outbox(
            type=action,
            payload={
                "action": action,
                "correlationId": str(correlation_id or uuid.uuid4()),
                "userId": str(user_id),
                "payload": payload,
                "version": ENVELOPE_VERSION,
                "timestamp": datetime.now(UTC).isoformat(),
            },
        )
    )


def unpublished(limit: int) -> Select[tuple[Outbox]]:
    """Oldest unpublished rows first, so events are delivered in the order they happened."""
    return (
        select(Outbox).where(Outbox.published_at.is_(None)).order_by(Outbox.created_at).limit(limit)
    )


class MessageSender(Protocol):
    def send(
        self, *, subject: str, body: str, message_id: str, session_id: str | None = None
    ) -> None: ...


def relay_outbox(db: Session, sender: MessageSender, *, batch_size: int = 50) -> int:
    """Publish up to `batch_size` unpublished rows. Returns how many were published."""
    rows = db.scalars(unpublished(batch_size).with_for_update(skip_locked=True)).all()

    published = 0
    for row in rows:
        envelope = row.payload
        is_month_save = row.type == "month.save"
        try:
            sender.send(
                subject=row.type,
                body=json.dumps(envelope),
                # month.save is keyed by the client's Idempotency-Key, so retries deduplicate.
                message_id=envelope["correlationId"] if is_month_save else str(row.id),
                # Session = user id so ALL of a user's month.save saves are serialized, not just
                # same-month ones: _upsert_accounts mutates Account rows shared across a user's
                # whole account list (uq_accounts_user_name is per-user, not per-user-per-month),
                # so two different months saving concurrently can still collide on account names.
                session_id=envelope["userId"] if is_month_save else None,
            )
        except Exception:
            logger.exception("outbox_publish_failed", outbox_id=str(row.id), type=row.type)
            break  # keep ordering; the next relay run retries from here
        row.published_at = datetime.now(UTC)
        published += 1

    db.commit()
    return published
