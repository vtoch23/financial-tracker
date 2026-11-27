"""The month.save command: submit (API side) and apply (job side).

`apply_month_save` is the replay-safe handler. Everything happens in the caller's transaction:
inbox claim, stale-revision guard, replace entries/balances, recompute totals server-side,
carry balances into next month's draft, refresh the user's custom-field definitions, and write
the `month.saved` outbox event. The caller commits.
"""

from __future__ import annotations

import enum
import uuid
from datetime import UTC, date, datetime

import structlog
from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models import (
    Account,
    Command,
    Inbox,
    Month,
    MonthBalance,
    MonthEntry,
    Outbox,
    UserField,
)
from app.schemas.month import MonthSavePayload
from app.services.summary import calculate_month

logger = structlog.get_logger()

HANDLER_NAME = "month.save"
SCHEMA_VERSION = 1


class Outcome(enum.StrEnum):
    APPLIED = "applied"
    DUPLICATE = "duplicate"
    SUPERSEDED = "superseded"


class AccountOwnershipError(Exception):
    """A payload tried to use an account id that belongs to another user."""


def build_envelope(
    action: str, *, correlation_id: uuid.UUID, user_id: uuid.UUID, payload: dict
) -> dict:
    return {
        "action": action,
        "correlationId": str(correlation_id),
        "userId": str(user_id),
        "payload": payload,
        "version": SCHEMA_VERSION,
        "timestamp": datetime.now(UTC).isoformat(),
    }


# --------------------------------------------------------------------------- API side


def submit_month_save(
    db: Session, *, user_id: uuid.UUID, idempotency_key: uuid.UUID, payload: MonthSavePayload
) -> Command:
    """Record the command and its outbox message in one transaction (the caller commits).

    Re-submitting the same Idempotency-Key returns the existing command and queues nothing.
    """
    existing = db.get(Command, idempotency_key)
    if existing is not None:
        if existing.user_id != user_id:
            raise PermissionError("idempotency key belongs to another user")
        return existing

    command = Command(id=idempotency_key, user_id=user_id, type="month.save", status="pending")
    db.add(command)
    db.add(
        Outbox(
            type="month.save",
            payload=build_envelope(
                "month.save",
                correlation_id=idempotency_key,
                user_id=user_id,
                payload=payload.model_dump(mode="json", by_alias=True),
            ),
        )
    )
    return command


# --------------------------------------------------------------------------- job side


def apply_month_save(
    db: Session, *, message_id: uuid.UUID, user_id: uuid.UUID, payload: dict
) -> Outcome:
    """Idempotently persist a month. `payload` is the envelope's payload (validated here)."""
    command = MonthSavePayload.model_validate(payload)

    if not claim_inbox(db, message_id):
        return Outcome.DUPLICATE

    _upsert_accounts(db, user_id, command)

    month = db.scalar(select(Month).where(Month.user_id == user_id, Month.month == command.month))
    if month is not None and month.revision >= command.revision:
        _finish_command(db, message_id, "superseded")
        return Outcome.SUPERSEDED

    totals = calculate_month(command.entries, command.balances, command.accounts)
    if command.client_totals and (
        command.client_totals.remaining_pence != totals.remaining_pence
        or command.client_totals.outgoing_pence != totals.outgoing_pence
    ):
        # Server totals win; a mismatch means the client calculation drifted.
        logger.warning("client_totals_mismatch", message_id=str(message_id))

    previous_finals: dict[str, int] | None = None
    if month is None:
        month = Month(user_id=user_id, month=command.month)
        db.add(month)
        db.flush()
    else:
        if month.status == "saved":
            previous_finals = {
                b.key: b.final_pence
                for b in db.scalars(select(MonthBalance).where(MonthBalance.month_id == month.id))
            }
        db.execute(delete(MonthEntry).where(MonthEntry.month_id == month.id))
        db.execute(delete(MonthBalance).where(MonthBalance.month_id == month.id))

    month.status = "saved"
    month.revision = command.revision
    month.schema_version = command.schema_version
    month.total_income_pence = totals.income_pence
    month.total_outgoing_pence = totals.outgoing_pence
    month.remaining_pence = totals.remaining_pence
    month.last_idempotency_key = message_id
    month.saved_at = datetime.now(UTC)

    for entry in command.entries:
        db.add(
            MonthEntry(
                month_id=month.id,
                kind=entry.kind,
                key=entry.key,
                label=entry.label,
                is_custom=entry.is_custom,
                amount_pence=entry.amount_pence,
                account_id=entry.account_id,
                position=entry.position,
                meta=dict(entry.meta),
            )
        )
    for balance in command.balances:
        db.add(
            MonthBalance(
                month_id=month.id,
                key=balance.key,
                label=balance.label,
                base_pence=balance.base_pence,
                base_is_manual=balance.base_is_manual,
                delta_pence=totals.balances_delta[balance.key],
                final_pence=totals.balances_final[balance.key],
            )
        )

    if previous_finals is not None:
        _shift_later_months(db, user_id, command.month, previous_finals, totals.balances_final)
    _carry_forward(db, user_id, command, totals.balances_final)
    _sync_user_fields(db, user_id, command)

    _finish_command(db, message_id, "succeeded")
    db.add(
        Outbox(
            type="month.saved",
            payload=build_envelope(
                "month.saved",
                correlation_id=message_id,
                user_id=user_id,
                payload={"month": command.month.isoformat(), "revision": command.revision},
            ),
        )
    )
    db.flush()
    return Outcome.APPLIED


def fail_command(db: Session, command_id: uuid.UUID, error: str) -> None:
    """Mark a command failed (used by the job before dead-lettering a poison message)."""
    _finish_command(db, command_id, "failed", error=error[:500])


# --------------------------------------------------------------------------- helpers


def claim_inbox(db: Session, message_id: uuid.UUID, *, handler: str = HANDLER_NAME) -> bool:
    """Record (message, handler) as processed. False means it already was: skip the work."""
    try:
        with db.begin_nested():
            db.add(Inbox(message_id=message_id, handler=handler))
            db.flush()
    except IntegrityError:
        return False
    return True


def _finish_command(
    db: Session, command_id: uuid.UUID, status: str, error: str | None = None
) -> None:
    command = db.get(Command, command_id)
    if command is None:
        return
    command.status = status
    command.error = error
    command.completed_at = datetime.now(UTC)


def _upsert_accounts(db: Session, user_id: uuid.UUID, command: MonthSavePayload) -> None:
    for incoming in command.accounts:
        account = db.get(Account, incoming.id)
        if account is None:
            account = Account(
                id=incoming.id, user_id=user_id, name=incoming.name, kind=incoming.kind
            )
            db.add(account)
        elif account.user_id != user_id:
            raise AccountOwnershipError(str(incoming.id))
        account.name = incoming.name
        account.kind = incoming.kind
        account.position = incoming.position
        account.funded_by_account_id = None  # set in a second pass: the source row must exist first
    db.flush()
    for incoming in command.accounts:
        if incoming.funded_by_account_id is not None:
            account = db.get(Account, incoming.id)
            assert account is not None
            account.funded_by_account_id = incoming.funded_by_account_id
    db.flush()


def _shift_later_months(
    db: Session,
    user_id: uuid.UUID,
    saved_month: date,
    previous_finals: dict[str, int],
    new_finals: dict[str, int],
) -> None:
    """Keep carried-forward balances consistent after an earlier month changes.

    A month's starting balance is last month's total. If an already-saved month's total moves by
    some amount (say Savings +300 because December was edited), every later month's starting
    balance and total moves by the same amount. The shift is additive, so a figure the user set
    by hand with "Edit amount" survives, and entries, income and outgoing are never touched.
    """
    deltas = {
        key: final - previous_finals[key]
        for key, final in new_finals.items()
        if key in previous_finals and final != previous_finals[key]
    }
    later_months = db.scalars(
        select(Month)
        .where(Month.user_id == user_id, Month.month > saved_month)
        .order_by(Month.month)
    ).all()
    for later in later_months:
        if not deltas:
            return
        balances = db.scalars(
            select(MonthBalance).where(
                MonthBalance.month_id == later.id, MonthBalance.key.in_(list(deltas))
            )
        ).all()
        for balance in balances:
            if balance.base_is_manual:
                # This month starts from a figure the user typed. It does not follow the months
                # before it, so nothing after it moves either.
                deltas.pop(balance.key, None)
                continue
            balance.base_pence += deltas[balance.key]
            balance.final_pence += deltas[balance.key]


def _next_month(month: date) -> date:
    return date(month.year + (month.month == 12), month.month % 12 + 1, 1)


def _carry_forward(
    db: Session, user_id: uuid.UUID, command: MonthSavePayload, finals: dict[str, int]
) -> None:
    """Next month becomes a draft whose bases are this month's finals.

    A next month that is already saved is never rewritten.
    """
    next_date = _next_month(command.month)
    following = db.scalar(select(Month).where(Month.user_id == user_id, Month.month == next_date))
    if following is not None and following.status == "saved":
        return
    if following is None:
        following = Month(user_id=user_id, month=next_date, status="draft", revision=0)
        db.add(following)
        db.flush()
    # A starting balance the user typed on the draft is kept, not replaced by the carried total.
    typed = {
        b.key: b.base_pence
        for b in db.scalars(
            select(MonthBalance).where(
                MonthBalance.month_id == following.id, MonthBalance.base_is_manual.is_(True)
            )
        )
    }
    db.execute(delete(MonthBalance).where(MonthBalance.month_id == following.id))

    for balance in command.balances:
        manual = balance.key in typed
        base = typed[balance.key] if manual else finals[balance.key]
        db.add(
            MonthBalance(
                month_id=following.id,
                key=balance.key,
                label=balance.label,
                base_pence=base,
                base_is_manual=manual,
                delta_pence=0,
                final_pence=base,
            )
        )


def _sync_user_fields(db: Session, user_id: uuid.UUID, command: MonthSavePayload) -> None:
    """Upsert field definitions; archive ones the latest saved month no longer has."""
    existing = {
        (f.kind, f.key): f
        for f in db.scalars(select(UserField).where(UserField.user_id == user_id))
    }
    seen: set[tuple[str, str]] = set()
    for entry in command.entries:
        ident = (entry.kind, entry.key)
        seen.add(ident)
        field = existing.get(ident)
        if field is None:
            field = UserField(user_id=user_id, kind=entry.kind, key=entry.key, label=entry.label)
            db.add(field)
        field.label = entry.label
        field.default_account_id = entry.account_id
        field.position = entry.position
        field.archived = False

    latest_saved = db.scalar(
        select(func.max(Month.month)).where(Month.user_id == user_id, Month.status == "saved")
    )
    if latest_saved is None or command.month >= latest_saved:
        for ident, field in existing.items():
            if ident not in seen:
                field.archived = True
