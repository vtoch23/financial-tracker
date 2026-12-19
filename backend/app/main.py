import asyncio
import uuid
from contextlib import asynccontextmanager, suppress
from datetime import date

import structlog
from fastapi import BackgroundTasks, Depends, FastAPI, Header, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import settings
from app.core.logging import configure_logging
from app.db import SessionLocal, get_db
from app.messaging.servicebus import TopicSender
from app.models import Command, Month, MonthAccount, MonthBalance, MonthEntry, UserField
from app.schemas.month import MonthSavePayload
from app.services.auth import (
    authenticate_user,
    refresh_tokens,
    register_user,
    user_id_from_access_token,
)
from app.services.local_transport import deliver_pending
from app.services.month_save import submit_month_save
from app.services.outbox import relay_outbox

configure_logging()
logger = structlog.get_logger()

# Matches caj-relay's old `*/1 * * * *` cron cadence, which this loop replaces (see
# `_relay_outbox_periodically`). A plain module constant rather than a Settings field so tests can
# monkeypatch it down to make the loop tick fast, instead of a real test waiting on a real minute.
_RELAY_SWEEP_INTERVAL_SECONDS = 60


async def _relay_outbox_periodically() -> None:
    """Safety net for `_relay_outbox_eagerly`, replacing caj-relay's scheduled Container App Job.

    The API already relays eagerly right after a register/login response; this sweep only exists
    to catch the rare case where that eager attempt is lost (e.g. the container restarting mid
    -background-task before it runs). One bad tick must not kill the loop — the next tick, a
    minute later, is the whole point of a safety net — so exceptions are logged and swallowed,
    mirroring `_relay_outbox_eagerly`'s own handling.
    """
    while True:
        await asyncio.sleep(_RELAY_SWEEP_INTERVAL_SECONDS)
        db = SessionLocal()
        try:
            relay_outbox(db, TopicSender())
        except Exception:
            logger.exception("periodic_relay_failed")
        finally:
            db.close()


@asynccontextmanager
async def lifespan(_: FastAPI):
    logger.info("starting_backend", app=settings.app_name, environment=settings.environment)
    # Local dev ("inprocess") delivers synchronously after each response and has no broker to
    # relay to at all; only "servicebus" mode needs this sweep, same gating as `_deliver_locally`.
    relay_task = (
        asyncio.create_task(_relay_outbox_periodically())
        if settings.messaging_mode == "servicebus"
        else None
    )
    yield
    if relay_task is not None:
        relay_task.cancel()
        with suppress(asyncio.CancelledError):
            await relay_task
    logger.info("stopping_backend", app=settings.app_name)


app = FastAPI(title="Finance Tracker API", version="0.2.0", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=[origin.strip() for origin in settings.allowed_origins.split(",")],
    allow_methods=["GET", "POST"],
    allow_headers=["Authorization", "Content-Type", "Idempotency-Key"],
)


class Credentials(BaseModel):
    email: EmailStr
    password: str = Field(..., min_length=8)


class RefreshPayload(BaseModel):
    refresh_token: str


def api_error(status_code: int, message: str) -> HTTPException:
    """Every error the API returns has the same shape: {"detail": {"message": ...}}."""
    return HTTPException(status_code=status_code, detail={"message": message, "details": {}})


_bearer = HTTPBearer(auto_error=False)


def current_user_id(
    credentials: HTTPAuthorizationCredentials | None = Depends(_bearer),
) -> uuid.UUID:
    user_id = user_id_from_access_token(credentials.credentials) if credentials else None
    if user_id is None:
        raise api_error(401, "Missing or invalid bearer token")
    return user_id


def _relay_outbox_eagerly() -> None:
    """Nudge the relay immediately after responding, instead of waiting up to a minute for its
    cron. This is a latency fix only: the cron keeps running as a safety net for whatever this
    attempt misses (e.g. the container restarting before this task gets to run).
    """
    db = SessionLocal()
    try:
        relay_outbox(db, TopicSender())
    except Exception:
        logger.exception("eager_relay_failed")
    finally:
        db.close()


def _deliver_locally(background: BackgroundTasks) -> None:
    """Local dev: process outbox rows after the response, in place of relay + jobs.

    Azure: eagerly publish the outbox after responding (see `_relay_outbox_eagerly`).
    """
    if settings.messaging_mode == "inprocess":
        background.add_task(deliver_pending, SessionLocal)
    elif settings.messaging_mode == "servicebus" and settings.relay_eagerly_enabled:
        background.add_task(_relay_outbox_eagerly)


def _parse_month(month: str) -> date:
    try:
        year, mon = month.split("-")
        return date(int(year), int(mon), 1)
    except ValueError as exc:
        raise api_error(422, "month must be YYYY-MM") from exc


def _month_key(month: Month) -> str:
    return month.month.strftime("%Y-%m")


def _totals(month: Month) -> dict:
    return {
        "incomePence": month.total_income_pence,
        "outgoingPence": month.total_outgoing_pence,
        "remainingPence": month.remaining_pence,
    }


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
        raise api_error(400, str(exc)) from exc
    _deliver_locally(background)
    return result


@app.post("/api/auth/login")
def login(payload: Credentials, background: BackgroundTasks, db: Session = Depends(get_db)) -> dict:
    result = authenticate_user(db, payload.email, payload.password)
    if result is None:
        raise api_error(401, "Invalid email or password")
    _deliver_locally(background)
    return result


@app.post("/api/auth/refresh")
def refresh(payload: RefreshPayload) -> dict:
    try:
        return refresh_tokens(payload.refresh_token)
    except ValueError as exc:
        raise api_error(401, str(exc)) from exc


@app.post("/api/months/{month}/save", status_code=202)
def save_month(
    month: str,
    payload: MonthSavePayload,
    idempotency_key: uuid.UUID = Header(...),
    user_id: uuid.UUID = Depends(current_user_id),
    db: Session = Depends(get_db),
) -> dict:
    """Command: validate, apply and resolve it in this request's own transaction, return 202.

    No outbox row, no job: `submit_month_save` does the whole thing synchronously, so by the
    time this returns the command is already resolved (succeeded or failed) for the frontend's
    first poll of `GET /api/commands/{id}` to see.
    """
    if payload.month != _parse_month(month):
        raise api_error(422, "path month and body month differ")
    if not settings.feature_month_save_enabled:
        raise api_error(503, "Saving months is currently disabled")

    try:
        command = submit_month_save(
            db, user_id=user_id, idempotency_key=idempotency_key, payload=payload
        )
    except PermissionError as exc:
        raise api_error(409, "Idempotency key already used") from exc
    db.commit()
    return {"commandId": str(command.id), "status": command.status}


@app.get("/api/commands/{command_id}")
def get_command(
    command_id: uuid.UUID,
    user_id: uuid.UUID = Depends(current_user_id),
    db: Session = Depends(get_db),
) -> dict:
    command = db.get(Command, command_id)
    if command is None or command.user_id != user_id:
        raise api_error(404, "Command not found")
    return {
        "commandId": str(command.id),
        "type": command.type,
        "status": command.status,
        "error": command.error,
    }


@app.get("/api/months")
def list_months(
    user_id: uuid.UUID = Depends(current_user_id), db: Session = Depends(get_db)
) -> list[dict]:
    months = db.scalars(select(Month).where(Month.user_id == user_id).order_by(Month.month))
    return [
        {"month": _month_key(m), "status": m.status, "revision": m.revision, "totals": _totals(m)}
        for m in months
    ]


@app.get("/api/months/{month}")
def get_month(
    month: str, user_id: uuid.UUID = Depends(current_user_id), db: Session = Depends(get_db)
) -> dict:
    row = db.scalar(
        select(Month).where(Month.user_id == user_id, Month.month == _parse_month(month))
    )
    if row is None:
        raise api_error(404, "Month not found")

    entries = db.scalars(
        select(MonthEntry).where(MonthEntry.month_id == row.id).order_by(MonthEntry.position)
    )
    balances = db.scalars(select(MonthBalance).where(MonthBalance.month_id == row.id))
    accounts = db.scalars(
        select(MonthAccount)
        .where(MonthAccount.month_id == row.id)
        .order_by(MonthAccount.position)
    )
    fields = db.scalars(
        select(UserField)
        .where(UserField.user_id == user_id, UserField.archived.is_(False))
        .order_by(UserField.position)
    )

    def as_str(value: uuid.UUID | None) -> str | None:
        return str(value) if value else None

    return {
        "month": _month_key(row),
        "status": row.status,
        "revision": row.revision,
        "totals": _totals(row),
        "accounts": [
            {
                # The account's own id, not this row's: `MonthAccount.id` is this snapshot row's
                # own primary key, never surfaced on the wire.
                "id": str(a.account_id),
                "name": a.name,
                "kind": a.kind,
                "currency": a.currency,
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
                "sourceAccountId": as_str(e.source_account_id),
                "destAmountPence": e.dest_amount_pence,
                "fxRateMicros": e.fx_rate_micros,
            }
            for e in entries
        ],
        "balances": [
            {
                "key": b.key,
                "label": b.label,
                "basePence": b.base_pence,
                "baseIsManual": b.base_is_manual,
                "annualRateBp": b.annual_rate_bp,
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
                "accountId": as_str(f.default_account_id),
                "position": f.position,
            }
            for f in fields
        ],
    }
