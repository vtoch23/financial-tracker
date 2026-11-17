from contextlib import asynccontextmanager

import structlog
from fastapi import FastAPI, HTTPException
from fastapi.responses import JSONResponse

from app.config import settings
from app.core.errors import AppError
from app.core.logging import configure_logging
from app.services.publisher import publish_action
from app.services.summary import get_dashboard_summary

configure_logging()
logger = structlog.get_logger()


@asynccontextmanager
async def lifespan(_: FastAPI):
    logger.info("starting_backend", app=settings.app_name, environment=settings.environment)
    yield
    logger.info("stopping_backend", app=settings.app_name)


app = FastAPI(title="Finance Tracker API", version="0.1.0", lifespan=lifespan)


@app.get("/health")
async def healthcheck() -> dict:
    return {"status": "ok", "service": settings.app_name}


@app.get("/api/dashboard/summary")
async def dashboard_summary() -> dict:
    return get_dashboard_summary()


@app.post("/api/actions/{action_name}")
async def publish_action_route(action_name: str, payload: dict) -> dict:
    try:
        result = await publish_action(action_name, payload, user_id="placeholder-user")
        return {"status": "accepted", "result": result}
    except AppError as exc:
        raise HTTPException(status_code=exc.status_code, detail={"message": exc.message, "details": exc.details}) from exc


@app.exception_handler(AppError)
async def app_error_handler(_, exc: AppError):
    return JSONResponse(status_code=exc.status_code, content={"message": exc.message, "details": exc.details})
