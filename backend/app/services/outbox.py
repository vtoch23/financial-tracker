"""Outbox relay: publish committed outbox rows to Service Bus, then mark them published."""

from __future__ import annotations

import json
from datetime import UTC, datetime
from typing import Protocol

import structlog
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import Outbox

logger = structlog.get_logger()


class MessageSender(Protocol):
    def send(
        self, *, subject: str, body: str, message_id: str, session_id: str | None = None
    ) -> None: ...


def relay_outbox(db: Session, sender: MessageSender, *, batch_size: int = 50) -> int:
    """Publish up to `batch_size` unpublished rows. Returns how many were published.

    Delivery is at-least-once: if the process dies between send and commit the row is sent
    again, which is safe because the message id is the row's correlation id and both the topic
    (duplicate detection) and the consumer (inbox) deduplicate on it.
    """
    rows = db.scalars(
        select(Outbox)
        .where(Outbox.published_at.is_(None))
        .order_by(Outbox.created_at)
        .limit(batch_size)
        .with_for_update(skip_locked=True)
    ).all()

    published = 0
    for row in rows:
        envelope = row.payload
        try:
            sender.send(
                subject=row.type,
                body=json.dumps(envelope),
                message_id=envelope["correlationId"] if row.type == "month.save" else str(row.id),
                # Session = user:month so one user's saves for a month are processed in order.
                session_id=_session_id(row.type, envelope),
            )
        except Exception:
            logger.exception("outbox_publish_failed", outbox_id=str(row.id), type=row.type)
            break  # keep ordering; the next relay run retries from here
        row.published_at = datetime.now(UTC)
        published += 1

    db.commit()
    return published


def _session_id(event_type: str, envelope: dict) -> str | None:
    if event_type != "month.save":
        return None
    return f"{envelope['userId']}:{envelope['payload']['month']}"
