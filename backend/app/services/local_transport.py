"""In-process transport for local development (MESSAGING_MODE=inprocess).

Does what the relay plus the Service Bus subscriptions do in Azure, minus the broker: it takes
unpublished outbox rows and runs the same job handlers on them, through the same envelope
validation, inbox idempotency and failure handling (`process_message`).
"""

from __future__ import annotations

import json
from datetime import UTC, datetime

import structlog
from sqlalchemy import select
from sqlalchemy.orm import Session, sessionmaker

from app.jobs.month_save import SPEC as MONTH_SAVE
from app.jobs.runner import JobSpec, process_message
from app.jobs.user_events import LOGGED_IN, REGISTERED
from app.models import Outbox

logger = structlog.get_logger()

HANDLERS: dict[str, JobSpec] = {
    spec.definition.name: spec for spec in (MONTH_SAVE, REGISTERED, LOGGED_IN)
}


def deliver_pending(session_factory: sessionmaker[Session], *, limit: int = 100) -> int:
    """Process unpublished outbox rows in order. Returns how many were completed."""
    with session_factory() as db:
        rows = [
            (row.id, row.type, json.dumps(row.payload))
            for row in db.scalars(
                select(Outbox)
                .where(Outbox.published_at.is_(None))
                .order_by(Outbox.created_at)
                .limit(limit)
            )
        ]

    done = 0
    for row_id, row_type, body in rows:
        spec = HANDLERS.get(row_type)  # events nobody consumes yet (month.saved) just complete
        try:
            if spec is not None:
                process_message(session_factory, spec, body)
        except Exception:
            # Transient failure: leave the row unpublished so the next delivery retries it.
            logger.exception("inprocess_delivery_failed", outbox_id=str(row_id), type=row_type)
            break
        with session_factory() as db:
            row = db.get(Outbox, row_id)
            if row is not None:
                row.published_at = datetime.now(UTC)
                db.commit()
        done += 1
    return done
