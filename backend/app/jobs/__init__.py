"""Every asynchronous action, in one place: its subscription, feature flag and handler.

Used by the Container App Job entry point (`python -m app.jobs <action>`) and by the in-process
local transport. month.save is not here: it's synchronous now (see `services/month_save.py`'s
`submit_month_save`), applied inline in the API request rather than through a job.
"""

from __future__ import annotations

import uuid
from functools import partial

import structlog
from sqlalchemy.orm import Session

from app.jobs.runner import JobSpec
from app.services.month_save import claim_inbox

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
