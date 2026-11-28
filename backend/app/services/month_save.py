"""The month.save command: submit (API side) and apply (job side).

`apply_month_save` is the replay-safe handler. Everything happens in the caller's transaction:
inbox claim, stale-revision guard, replace entries/balances, recompute totals server-side,
carry balances into next month's draft, refresh the user's custom-field definitions, and write the
`month.saved` outbox event. The caller commits.

A month that already exists is never rewritten by saving another one: its own lines stay, and only
its carried-in balances move (see `_shift_later_months`). The next month's draft is built from this
month when there is not one yet, and "Copy from previous month" in the app is the explicit way to
bring last month's figures across.
"""

from __future__ import annotations

import enum
import uuid
from dataclasses import dataclass
from datetime import UTC, date, datetime

import structlog
from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models import Account, Command, Inbox, Month, MonthBalance, MonthEntry, UserField
from app.schemas.month import EntryIn, MonthSavePayload
from app.services.outbox import enqueue_event
from app.services.summary import DEPOSIT_ACCOUNT_KINDS, calculate_month, linked_balance

logger = structlog.get_logger()

HANDLER_NAME = "month.save"


class Outcome(enum.StrEnum):
    APPLIED = "applied"
    DUPLICATE = "duplicate"
    SUPERSEDED = "superseded"


class AccountOwnershipError(Exception):
    """A payload tried to use an account id that belongs to another user."""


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
    enqueue_event(
        db,
        "month.save",
        user_id=user_id,
        correlation_id=idempotency_key,
        payload=payload.model_dump(mode="json", by_alias=True),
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
        finish_command(db, message_id, "superseded")
        return Outcome.SUPERSEDED

    totals = calculate_month(command.entries, command.balances, _deposit_account_ids(command))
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
                annual_rate_bp=balance.annual_rate_bp,
                delta_pence=totals.balances_delta[balance.key],
                final_pence=totals.balances_final[balance.key],
            )
        )

    if previous_finals is not None:
        _shift_later_months(db, user_id, command.month, previous_finals, totals.balances_final)
    _carry_forward(db, user_id, command, totals.balances_final)
    _sync_user_fields(db, user_id, command)

    finish_command(db, message_id, "succeeded")
    enqueue_event(
        db,
        "month.saved",
        user_id=user_id,
        correlation_id=message_id,
        payload={"month": command.month.isoformat(), "revision": command.revision},
    )
    db.flush()
    return Outcome.APPLIED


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


def finish_command(
    db: Session, command_id: uuid.UUID, status: str, error: str | None = None
) -> None:
    """Record the outcome the UI polls for. Events have no command row, so this may no-op."""
    command = db.get(Command, command_id)
    if command is None:
        return
    command.status = status
    command.error = error[:500] if error else None
    command.completed_at = datetime.now(UTC)


def _placeholder_name(account_id: uuid.UUID) -> str:
    """A name no real account would ever have, used to clear the way for a rename (see below)."""
    return f"__pending_rename__{account_id}"


def _deposit_account_ids(command: MonthSavePayload) -> frozenset[uuid.UUID]:
    """Ids of accounts in this payload whose Deposit line feeds a total (see `calculate_month`)."""
    return frozenset(a.id for a in command.accounts if a.kind in DEPOSIT_ACCOUNT_KINDS)


def _upsert_accounts(db: Session, user_id: uuid.UUID, command: MonthSavePayload) -> None:
    """Create or update every account the payload names, then link its funding.

    Names are renamed in two passes. Account names are unique per user, so giving each account its
    target name as we go can collide with whatever another account's row still holds — swapping two
    accounts' names (or several, round-robin) is the clearest case, and the schema already allows it
    since it only checks the payload's own names are unique, not the order rows are written in. The
    first pass moves every touched account out of the way with a name nothing real would collide
    with, and flushes so the database has seen it; the second pass then gives every row its real
    name, by which point nothing still holds a name this payload wants to reuse.
    """
    accounts: dict[uuid.UUID, Account] = {}
    for incoming in command.accounts:
        account = db.get(Account, incoming.id)
        if account is None:
            account = Account(id=incoming.id, user_id=user_id, name=_placeholder_name(incoming.id))
            db.add(account)
        elif account.user_id != user_id:
            raise AccountOwnershipError(str(incoming.id))
        else:
            account.name = _placeholder_name(incoming.id)
        accounts[incoming.id] = account
    db.flush()

    for incoming in command.accounts:
        account = accounts[incoming.id]
        account.name = incoming.name
        account.kind = incoming.kind
        account.position = incoming.position
        account.funded_by_account_id = None  # set below: the funding row must exist first
    db.flush()
    for incoming in command.accounts:
        accounts[incoming.id].funded_by_account_id = incoming.funded_by_account_id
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
    if not deltas:
        return
    later_balances = db.scalars(
        select(MonthBalance)
        .join(Month, Month.id == MonthBalance.month_id)
        .where(
            Month.user_id == user_id,
            Month.month > saved_month,
            MonthBalance.key.in_(list(deltas)),
        )
        .order_by(Month.month)
    )
    for balance in later_balances:
        delta = deltas.get(balance.key)
        if delta is None:
            continue
        if balance.base_is_manual:
            # This month starts from a figure the user typed. It does not follow the months
            # before it, so nothing after it moves either.
            del deltas[balance.key]
            continue
        balance.base_pence += delta
        balance.final_pence += delta


def _next_month(month: date) -> date:
    return date(month.year + (month.month == 12), month.month % 12 + 1, 1)


def _carries_over(entry: EntryIn) -> bool:
    """Does this line's amount belong to next month too, or only to the month it was entered in?

    Only plain income carries. An expense does not, and neither does income that names a total: a
    refund that paid the credit card down is a one-off, and the total it moved is already inside
    the base carried forward. A deposit does not either, for the same reason — what the account
    holds is carried forward as that account's own total, so repeating the amount would add this
    month's split to next month's on top of it. A transfer does not either: how much moves between
    two of the user's own accounts is a fresh decision each month, same as an expense. Mirror of
    `carriesToNextMonth` in the frontend's month-calc.ts.
    """
    return entry.kind == "income" and linked_balance(entry) is None


def _carry_forward(
    db: Session, user_id: uuid.UUID, command: MonthSavePayload, finals: dict[str, int]
) -> None:
    """Next month becomes a draft: this month's lines, its plain income, and bases from its finals.

    Only income that moves nothing but the month's own totals carries over, since a salary rarely
    changes. Every other amount starts at zero: an expense, because each month's spending is
    entered fresh, and income that names a total, because that movement is already inside the base
    carried across and applying the amount again would move the total twice. "Copy from previous
    month" in the app is the explicit way to bring last month's figures over. A next month that is
    already saved is never rewritten.

    Every pot in the payload carries, an account's own total among them, so money paid into that
    account goes on building up month after month.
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
    # Direct DML, so the rows are gone before the replacements below are inserted.
    db.execute(delete(MonthBalance).where(MonthBalance.month_id == following.id))
    db.execute(delete(MonthEntry).where(MonthEntry.month_id == following.id))

    lines = []
    for entry in command.entries:
        carried = entry.model_copy(
            update={"amount_pence": entry.amount_pence if _carries_over(entry) else 0}
        )
        db.add(
            MonthEntry(
                month_id=following.id,
                kind=carried.kind,
                key=carried.key,
                label=carried.label,
                is_custom=carried.is_custom,
                amount_pence=carried.amount_pence,
                account_id=carried.account_id,
                position=carried.position,
                meta=dict(carried.meta),
            )
        )
        lines.append(carried)

    pots = []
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
                # The rate belongs to the debt, not to one month, so it comes along.
                annual_rate_bp=balance.annual_rate_bp,
                delta_pence=0,
                final_pence=base,
            )
        )
        pots.append(_Pot(balance.key, base, balance.annual_rate_bp))

    # Nothing that moves a pot carries an amount, so the deltas above stay zero.
    draft_totals = calculate_month(lines, pots, _deposit_account_ids(command))
    following.total_income_pence = draft_totals.income_pence
    following.total_outgoing_pence = draft_totals.outgoing_pence
    following.remaining_pence = draft_totals.remaining_pence


@dataclass(frozen=True)
class _Pot:
    """A balance reduced to what `calculate_month` reads: the carried base, not the payload's."""

    key: str
    base_pence: int
    annual_rate_bp: int = 0


def _sync_user_fields(db: Session, user_id: uuid.UUID, command: MonthSavePayload) -> None:
    """Upsert field definitions; archive the ones this month no longer has.

    The catalogue is what a month we hold nothing for is built from, so the month being saved
    decides what a brand new month starts with. Months that already exist are left alone: each
    keeps the lines it holds, including ones added to that month and no other.
    """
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

    for ident, field in existing.items():
        if ident not in seen:
            field.archived = True
