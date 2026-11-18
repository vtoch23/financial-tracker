"""Side-effect handlers for user.registered / user.logged_in (audit log, welcome email, ...).

The sync API already did the real work; these only react. They are idempotent through the
inbox, so a redelivered message never repeats the side effect.
"""

import uuid

import structlog
from sqlalchemy.orm import Session

from app.jobs.runner import JobSpec
from app.services.action_catalog import get_action_definition
from app.services.month_save import claim_inbox

logger = structlog.get_logger()


def _make_handler(action: str):
    def handle(db: Session, message_id: uuid.UUID, user_id: uuid.UUID, payload: dict) -> str:
        if not claim_inbox(db, message_id, handler=action):
            return "duplicate"
        # Placeholder side effect: structured audit line (no email, no tokens).
        logger.info("user_event_processed", action=action, user_id=str(user_id))
        return "applied"

    return handle


REGISTERED = JobSpec(get_action_definition("user.registered"), _make_handler("user.registered"))
LOGGED_IN = JobSpec(get_action_definition("user.logged_in"), _make_handler("user.logged_in"))
