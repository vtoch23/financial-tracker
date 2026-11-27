"""Every asynchronous action, in one place: its subscription, feature flag and handler.

Used by the Container App Job entry point (`python -m app.jobs <action>`), by the in-process
local transport, and by the API's feature-flag check.
"""

from __future__ import annotations

import uuid
from functools import partial

import structlog
from sqlalchemy.orm import Session

from app.jobs.runner import JobSpec
from app.services.month_save import apply_month_save, claim_inbox

logger = structlog.get_logger()


def _record_user_event(
    db: Session, *, message_id: uuid.UUID, user_id: uuid.UUID, payload: dict, action: str
) -> None:
    """Side effect for user.registered / user.logged_in (the sync API already did the work).

    Idempotent through the inbox, so a redelivered message never repeats it.
    """
    if claim_inbox(db, message_id, handler=action):
        logger.info("user_event_processed", action=action, user_id=str(user_id))


JOBS: dict[str, JobSpec] = {
    spec.action: spec
    for spec in (
        JobSpec("month.save", "month-save", "feature_month_save_enabled", apply_month_save, True),
        JobSpec(
            "user.registered",
            "user-register",
            "feature_user_registered_enabled",
            partial(_record_user_event, action="user.registered"),
        ),
        JobSpec(
            "user.logged_in",
            "user-login",
            "feature_user_logged_in_enabled",
            partial(_record_user_event, action="user.logged_in"),
        ),
    )
}
