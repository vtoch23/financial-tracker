"""Container App Job entry point for the month-save subscription."""

import sys

from app.jobs.runner import JobSpec, run_job
from app.services.action_catalog import get_action_definition
from app.services.month_save import apply_month_save

SPEC = JobSpec(
    definition=get_action_definition("month.save"),
    handle=lambda db, message_id, user_id, payload: apply_month_save(
        db, message_id=message_id, user_id=user_id, payload=payload
    ),
    sessions=True,
)

if __name__ == "__main__":
    sys.exit(run_job(SPEC))
