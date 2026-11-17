import structlog
from fastapi import FastAPI

from worker.app.config import settings

logger = structlog.get_logger()
app = FastAPI(title="Finance Tracker Worker", version="0.1.0")


@app.get("/health")
async def healthcheck() -> dict:
    logger.info("worker_healthy", service=settings.app_name)
    return {"status": "ok", "service": settings.app_name}


@app.get("/api/worker/status")
async def status() -> dict:
    return {"status": "waiting_for_messages", "topic": settings.action_topic}
