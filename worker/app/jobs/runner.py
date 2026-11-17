import os

import structlog

from app.config import settings
from app.jobs.catalog import ActionJob

logger = structlog.get_logger()


def run_action_job(job: ActionJob) -> int:
    feature_value = os.getenv(job.feature_flag, "true").lower()
    if feature_value not in {"1", "true", "yes", "on"}:
        logger.warning("job_disabled", action=job.action, feature_flag=job.feature_flag)
        return 0

    if not settings.feature_job_execution_enabled:
        logger.warning("job_execution_disabled", action=job.action)
        return 0

    logger.info(
        "job_started",
        action=job.action,
        subscription=job.subscription,
        topic=settings.action_topic,
    )

    # A real receiver is implemented in messaging/receiver.py. This entry point
    # deliberately owns one action/subscription and can be deployed as one Job.
    logger.info("job_waiting_for_messages", action=job.action)
    return 0
