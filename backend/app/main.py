from contextlib import asynccontextmanager

import structlog
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, EmailStr, Field

from app.config import settings
from app.core.errors import AppError, ValidationError
from app.core.logging import configure_logging
from app.services.action_catalog import get_action_definition, is_action_enabled
from app.services.auth import (
    AuthenticatedUser,
    authenticate_user,
    get_current_user_from_token,
    refresh_tokens,
    register_user,
)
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


class RegisterPayload(BaseModel):
    email: EmailStr
    password: str = Field(..., min_length=8)


class LoginPayload(BaseModel):
    email: EmailStr
    password: str = Field(..., min_length=8)


class RefreshPayload(BaseModel):
    refresh_token: str


def _require_user_from_request(request: Request) -> AuthenticatedUser:
    header = request.headers.get("Authorization", "")
    if not header.startswith("Bearer "):
        raise HTTPException(
            status_code=401,
            detail={"message": "Missing or invalid bearer token", "details": {}},
        )

    token = header.split(" ", 1)[1].strip()
    user = get_current_user_from_token(token)
    if user is None:
        raise HTTPException(
            status_code=401,
            detail={"message": "Invalid or expired token", "details": {}},
        )
    return user


@app.get("/health")
async def healthcheck() -> dict:
    return {"status": "ok", "service": settings.app_name}


@app.get("/api/dashboard/summary")
async def dashboard_summary() -> dict:
    return get_dashboard_summary()


@app.post("/api/auth/register", status_code=201)
async def register(payload: RegisterPayload) -> dict:
    try:
        result = register_user(payload.email, payload.password)
        return {
            "user": result["user"],
            "access_token": result["access_token"],
            "refresh_token": result["refresh_token"],
        }
    except ValueError as exc:
        raise ValidationError(str(exc), details={"email": payload.email}) from exc


@app.post("/api/auth/login")
async def login(payload: LoginPayload) -> dict:
    result = authenticate_user(payload.email, payload.password)
    if result is None:
        raise HTTPException(
            status_code=401,
            detail={"message": "Invalid email or password", "details": {}},
        )
    return {
        "user": result["user"],
        "access_token": result["access_token"],
        "refresh_token": result["refresh_token"],
    }


@app.post("/api/auth/refresh")
async def refresh(payload: RefreshPayload) -> dict:
    try:
        tokens = refresh_tokens(payload.refresh_token)
        return {
            "access_token": tokens["access_token"],
            "refresh_token": tokens["refresh_token"],
        }
    except ValueError as exc:
        raise HTTPException(status_code=401, detail={"message": str(exc), "details": {}}) from exc


@app.post("/api/actions/{action_name}")
async def publish_action_route(action_name: str, payload: dict, request: Request) -> dict:
    try:
        user = _require_user_from_request(request)
        user_id = user["id"]

        try:
            get_action_definition(action_name)
        except KeyError as exc:
            raise HTTPException(
                status_code=404,
                detail={"message": "Unknown action", "details": {"action": action_name}},
            ) from exc

        if not is_action_enabled(action_name, settings):
            raise HTTPException(
                status_code=403,
                detail={"message": "Action is disabled", "details": {"action": action_name}},
            )

        result = await publish_action(action_name, payload, user_id=str(user_id))
        return {"status": "accepted", "user_id": user_id, "result": result}
    except AppError as exc:
        raise HTTPException(
            status_code=exc.status_code,
            detail={"message": exc.message, "details": exc.details},
        ) from exc


@app.exception_handler(AppError)
async def app_error_handler(_, exc: AppError):
    return JSONResponse(
        status_code=exc.status_code,
        content={"message": exc.message, "details": exc.details},
    )
