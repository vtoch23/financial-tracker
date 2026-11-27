import uuid
from contextlib import asynccontextmanager
from datetime import date

import structlog
from fastapi import BackgroundTasks, Depends, FastAPI, Header, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import settings
from app.core.errors import AppError, ValidationError
from app.core.logging import configure_logging
from app.db import SessionLocal, get_db
from app.models import Account, Command, Month, MonthBalance, MonthEntry, UserField
from app.schemas.month import MonthSavePayload
from app.services.action_catalog import is_action_enabled
from app.services.auth import (
    AuthenticatedUser,
    authenticate_user,
    get_current_user_from_token,
    refresh_tokens,
    register_user,
)
from app.services.local_transport import deliver_pending
from app.services.month_save import submit_month_save

configure_logging()
logger = structlog.get_logger()


@asynccontextmanager
async def lifespan(_: FastAPI):
    logger.info("starting_backend", app=settings.app_name, environment=settings.environment)
    yield
    logger.info("stopping_backend", app=settings.app_name)


app = FastAPI(title="Finance Tracker API", version="0.2.0", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:4200"],
    allow_methods=["GET", "POST"],
    allow_headers=["Authorization", "Content-Type", "Idempotency-Key"],
)


class Credentials(BaseModel):
    email: EmailStr
    password: str = Field(..., min_length=8)


class RefreshPayload(BaseModel):
    refresh_token: str


def current_user(request: Request) -> AuthenticatedUser:
    header = request.headers.get("Authorization", "")
    user = (
        get_current_user_from_token(header.split(" ", 1)[1].strip())
        if header.startswith("Bearer ")
        else None
    )
    if user is None:
        raise HTTPException(
            status_code=401, detail={"message": "Missing or invalid bearer token", "details": {}}
        )
    return user


def _deliver_locally(background: BackgroundTasks) -> None:
    """Local dev only: process outbox rows after the response, in place of relay + jobs."""
    if settings.messaging_mode == "inprocess":
        background.add_task(lambda: deliver_pending(SessionLocal))


def _parse_month(month: str) -> date:
    try:
        year, mon = month.split("-")
        return date(int(year), int(mon), 1)
    except ValueError as exc:
        raise HTTPException(
            status_code=422, detail={"message": "month must be YYYY-MM", "details": {}}
        ) from exc


@app.get("/health")
async def healthcheck() -> dict:
    return {"status": "ok", "service": settings.app_name}


@app.post("/api/auth/register", status_code=201)
def register(
    payload: Credentials, background: BackgroundTasks, db: Session = Depends(get_db)
) -> dict:
    try:
        result = register_user(db, payload.email, payload.password)
    except ValueError as exc:
        raise ValidationError(str(exc), details={}) from exc
    _deliver_locally(background)
    return result


@app.post("/api/auth/login")
def login(payload: Credentials, background: BackgroundTasks, db: Session = Depends(get_db)) -> dict:
    result = authenticate_user(db, payload.email, payload.password)
    if result is None:
        raise HTTPException(
            status_code=401, detail={"message": "Invalid email or password", "details": {}}
        )
    _deliver_locally(background)
    return result


@app.post("/api/auth/refresh")
def refresh(payload: RefreshPayload) -> dict:
    try:
        return refresh_tokens(payload.refresh_token)
    except ValueError as exc:
        raise HTTPException(status_code=401, detail={"message": str(exc), "details": {}}) from exc


@app.post("/api/months/{month}/save", status_code=202)
def save_month(
    month: str,
    payload: MonthSavePayload,
    background: BackgroundTasks,
    idempotency_key: uuid.UUID = Header(...),
    user: AuthenticatedUser = Depends(current_user),
    db: Session = Depends(get_db),
) -> dict:
    """Command: validate, record it with an outbox message, return 202. A job persists it."""
    if payload.month != _parse_month(month):
        raise HTTPException(
            status_code=422, detail={"message": "path month and body month differ", "details": {}}
        )
    if not is_action_enabled("month.save", settings):
        raise HTTPException(
            status_code=503,
            detail={"message": "Saving months is currently disabled", "details": {}},
        )

    try:
        command = submit_month_save(
            db, user_id=uuid.UUID(user["id"]), idempotency_key=idempotency_key, payload=payload
        )
    except PermissionError as exc:
        raise HTTPException(
            status_code=409, detail={"message": "Idempotency key already used", "details": {}}
        ) from exc
    db.commit()
    _deliver_locally(background)
    return {"commandId": str(command.id), "status": command.status}


@app.get("/api/commands/{command_id}")
def get_command(
    command_id: uuid.UUID,
    user: AuthenticatedUser = Depends(current_user),
    db: Session = Depends(get_db),
) -> dict:
    command = db.get(Command, command_id)
    if command is None or str(command.user_id) != user["id"]:
        raise HTTPException(status_code=404, detail={"message": "Command not found", "details": {}})
    return {
        "commandId": str(command.id),
        "type": command.type,
        "status": command.status,
        "error": command.error,
    }


@app.get("/api/months")
def list_months(
    user: AuthenticatedUser = Depends(current_user), db: Session = Depends(get_db)
) -> list[dict]:
    months = db.scalars(
        select(Month).where(Month.user_id == uuid.UUID(user["id"])).order_by(Month.month)
    )
    return [
        {
            "month": m.month.strftime("%Y-%m"),
            "status": m.status,
            "revision": m.revision,
            "totals": _totals(m),
        }
        for m in months
    ]


@app.get("/api/months/{month}")
def get_month(
    month: str, user: AuthenticatedUser = Depends(current_user), db: Session = Depends(get_db)
) -> dict:
    user_id = uuid.UUID(user["id"])
    row = db.scalar(
        select(Month).where(Month.user_id == user_id, Month.month == _parse_month(month))
    )
    if row is None:
        raise HTTPException(status_code=404, detail={"message": "Month not found", "details": {}})

    entries = db.scalars(
        select(MonthEntry).where(MonthEntry.month_id == row.id).order_by(MonthEntry.position)
    ).all()
    balances = db.scalars(select(MonthBalance).where(MonthBalance.month_id == row.id)).all()
    accounts = db.scalars(
        select(Account).where(Account.user_id == user_id).order_by(Account.position, Account.name)
    )
    fields = db.scalars(
        select(UserField)
        .where(UserField.user_id == user_id, UserField.archived.is_(False))
        .order_by(UserField.position)
    )
    return {
        "month": row.month.strftime("%Y-%m"),
        "status": row.status,
        "revision": row.revision,
        "totals": _totals(row),
        "accounts": [
            {
                "id": str(a.id),
                "name": a.name,
                "kind": a.kind,
                "fundedByAccountId": str(a.funded_by_account_id)
                if a.funded_by_account_id
                else None,
            }
            for a in accounts
        ],
        "entries": [
            {
                "kind": e.kind,
                "key": e.key,
                "label": e.label,
                "amountPence": e.amount_pence,
                "accountId": str(e.account_id),
                "isCustom": e.is_custom,
                "position": e.position,
                "meta": e.meta,
            }
            for e in entries
        ],
        "balances": [
            {
                "key": b.key,
                "label": b.label,
                "basePence": b.base_pence,
                "baseIsManual": b.base_is_manual,
                "deltaPence": b.delta_pence,
                "finalPence": b.final_pence,
            }
            for b in balances
        ],
        "fields": [
            {
                "kind": f.kind,
                "key": f.key,
                "label": f.label,
                "accountId": str(f.default_account_id) if f.default_account_id else None,
                "position": f.position,
            }
            for f in fields
        ],
    }


def _totals(month: Month) -> dict:
    return {
        "incomePence": month.total_income_pence,
        "outgoingPence": month.total_outgoing_pence,
        "remainingPence": month.remaining_pence,
    }


@app.exception_handler(AppError)
async def app_error_handler(_, exc: AppError):
    return JSONResponse(
        status_code=exc.status_code,
        content={"message": exc.message, "details": exc.details},
    )
