"""The month.save command: submit (API side) and apply (job side).

`apply_month_save` is the replay-safe handler. Everything happens in the caller's transaction:
inbox claim, stale-revision guard, replace entries/balances, recompute totals server-side,
carry balances into next month's draft, push this month's layout onto every later month, refresh
the user's custom-field definitions, and write the `month.saved` outbox event. The caller commits.
"""

from __future__ import annotations

import enum
import uuid
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, date, datetime

import structlog
from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models import Account, Command, Inbox, Month, MonthBalance, MonthEntry, UserField
from app.schemas.month import EntryIn, MonthSavePayload
from app.services.outbox import enqueue_event
from app.services.summary import calculate_month, linked_balance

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

    totals = calculate_month(command.entries, command.balances)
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
    _apply_layout_to_later_months(db, user_id, command)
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


def _upsert_accounts(db: Session, user_id: uuid.UUID, command: MonthSavePayload) -> None:
    accounts: dict[uuid.UUID, Account] = {}
    for incoming in command.accounts:
        account = db.get(Account, incoming.id)
        if account is None:
            account = Account(id=incoming.id, user_id=user_id)
            db.add(account)
        elif account.user_id != user_id:
            raise AccountOwnershipError(str(incoming.id))
        account.name = incoming.name
        account.kind = incoming.kind
        account.position = incoming.position
        account.funded_by_account_id = None  # set below: the funding row must exist first
        accounts[incoming.id] = account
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
    the base carried forward. Mirror of `carriesToNextMonth` in the frontend's month-calc.ts.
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
        row = MonthEntry(
            month_id=following.id,
            kind=entry.kind,
            key=entry.key,
            label=entry.label,
            is_custom=entry.is_custom,
            amount_pence=entry.amount_pence if _carries_over(entry) else 0,
            account_id=entry.account_id,
            position=entry.position,
            meta=dict(entry.meta),
        )
        db.add(row)
        lines.append(_as_line(row))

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
    draft_totals = calculate_month(lines, pots)
    following.total_income_pence = draft_totals.income_pence
    following.total_outgoing_pence = draft_totals.outgoing_pence
    following.remaining_pence = draft_totals.remaining_pence


@dataclass(frozen=True)
class _Line:
    """An entry reduced to what `calculate_month` reads. ORM rows do not satisfy its protocol."""

    kind: str
    key: str
    amount_pence: int
    meta: Mapping[str, object]


@dataclass(frozen=True)
class _Pot:
    """A balance reduced to what `calculate_month` reads."""

    key: str
    base_pence: int
    annual_rate_bp: int = 0


def _apply_layout_to_later_months(
    db: Session, user_id: uuid.UUID, command: MonthSavePayload
) -> None:
    """Every later month follows this month's layout: which lines exist and where they sit.

    Layout is a property of the user, not of one month: the lines (and their labels, order, account
    and `countsToward`) are copied onto every later month, while the amounts stay per-month. A line
    the later month already has keeps its amount, one it gains starts at zero, and one this month no
    longer has is dropped along with its amount.

    Only dropping a line moves money, so each later month whose totals change is recomputed and the
    change is carried on to the months after it, exactly as editing a saved month does. A month with
    no lines at all is left alone: it predates `_carry_forward` writing them, and the app builds its
    lines from the field catalogue, which `_sync_user_fields` keeps on this same layout.
    """
    wanted = {entry.key: entry for entry in command.entries}
    later = db.scalars(
        select(Month)
        .where(Month.user_id == user_id, Month.month > command.month)
        .order_by(Month.month)
    )
    for month in list(later):
        rows = {
            row.key: row
            for row in db.scalars(select(MonthEntry).where(MonthEntry.month_id == month.id))
        }
        if not rows:
            continue
        balances = list(db.scalars(select(MonthBalance).where(MonthBalance.month_id == month.id)))
        # The bases are untouched here, so before and after differ only in the lines and the rate.
        pots = [_Pot(b.key, b.base_pence, b.annual_rate_bp) for b in balances]
        before = calculate_month([_as_line(r) for r in rows.values()], pots)

        # The rate a debt charges belongs to the debt, not to one month, so it travels with the
        # layout; the bases do not, as each month carries its own in from the month before it.
        rates = {b.key: b.annual_rate_bp for b in command.balances}
        for balance in balances:
            balance.annual_rate_bp = rates.get(balance.key, balance.annual_rate_bp)
        pots = [_Pot(b.key, b.base_pence, b.annual_rate_bp) for b in balances]

        for key, row in rows.items():
            if key not in wanted:
                db.delete(row)
        kept = []
        for key, entry in wanted.items():
            row = rows.get(key)
            if row is None:
                row = MonthEntry(month_id=month.id, key=key, amount_pence=0)
                db.add(row)
            row.kind = entry.kind
            row.label = entry.label
            row.is_custom = entry.is_custom
            row.account_id = entry.account_id
            row.position = entry.position
            row.meta = dict(entry.meta)
            kept.append(row)

        after = calculate_month([_as_line(r) for r in kept], pots)
        if after == before:
            continue
        month.total_income_pence = after.income_pence
        month.total_outgoing_pence = after.outgoing_pence
        month.remaining_pence = after.remaining_pence
        for balance in balances:
            balance.delta_pence = after.balances_delta[balance.key]
            balance.final_pence = after.balances_final[balance.key]
        _shift_later_months(db, user_id, month.month, before.balances_final, after.balances_final)
    db.flush()


def _as_line(row: MonthEntry) -> _Line:
    return _Line(kind=row.kind, key=row.key, amount_pence=row.amount_pence, meta=row.meta)


def _sync_user_fields(db: Session, user_id: uuid.UUID, command: MonthSavePayload) -> None:
    """Upsert field definitions; archive the ones this month no longer has.

    The catalogue is what a month we hold nothing for is built from, so it has to agree with the
    layout `_apply_layout_to_later_months` just gave every later month: the month being saved
    decides, whether or not it is the latest one.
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
