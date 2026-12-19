"""The month.save command: submit (API side) calls apply (the actual save logic) inline.

Saving a month is fully synchronous — no outbox, no Service Bus, no job. `submit_month_save`
validates the Idempotency-Key, then calls `apply_month_save` in the same transaction the caller
(the API route) already has open, and resolves the `Command` before returning.

`apply_month_save` is the replay-safe handler. Everything happens in the caller's transaction:
inbox claim, stale-revision guard, replace entries/balances, recompute totals server-side,
carry balances into next month's draft, refresh the user's custom-field definitions. The caller
commits.

A month that already exists is never rewritten by saving another one: its own lines stay, and only
its carried-in balances move (see `_shift_later_months`). The next month's draft is built from this
month when there is not one yet, and "Copy previous month" in the app is the explicit way to
bring last month's figures across.
"""

from __future__ import annotations

import enum
import uuid
from dataclasses import dataclass
from datetime import UTC, date, datetime

import structlog
from pydantic import ValidationError
from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError, OperationalError
from sqlalchemy.orm import Session

from app.models import (
    Account,
    Command,
    Inbox,
    Month,
    MonthAccount,
    MonthBalance,
    MonthEntry,
    UserField,
)
from app.schemas.month import EntryIn, MonthSavePayload
from app.services.summary import calculate_month, deposit_balance_key, linked_balance

logger = structlog.get_logger()

HANDLER_NAME = "month.save"


class Outcome(enum.StrEnum):
    APPLIED = "applied"
    DUPLICATE = "duplicate"
    SUPERSEDED = "superseded"


class AccountOwnershipError(Exception):
    """A payload tried to use an account id that belongs to another user."""


class AccountNameConflictError(Exception):
    """A payload wants a name an existing, different account of the same user already holds.

    Only reachable for an account `_delete_unreferenced_accounts` chose to keep around — i.e. one
    still tied to real month history, however long ago, and invisible in every current month's
    layout. Deleting or silently renaming that row to make room would either orphan history or
    quietly steal a name that may still mean something to it, so the command fails outright
    instead of racing Postgres's own unique-constraint violation at flush time.
    """


# --------------------------------------------------------------------------- API side


def submit_month_save(
    db: Session, *, user_id: uuid.UUID, idempotency_key: uuid.UUID, payload: MonthSavePayload
) -> Command:
    """Validate, apply and resolve the save inline, in the caller's own transaction.

    Re-submitting the same Idempotency-Key returns the already-resolved command and does nothing
    else — this early return is the whole idempotency contract now that there is no queue to
    deduplicate through.
    """
    existing = db.get(Command, idempotency_key)
    if existing is not None:
        if existing.user_id != user_id:
            raise PermissionError("idempotency key belongs to another user")
        return existing

    command = Command(id=idempotency_key, user_id=user_id, type="month.save", status="pending")
    db.add(command)
    db.flush()

    try:
        # A savepoint, not the whole transaction: on failure only what `apply_month_save` just
        # touched unwinds, so the `Command` row above survives for `finish_command` to mark failed.
        with db.begin_nested():
            apply_month_save(
                db,
                message_id=idempotency_key,
                user_id=user_id,
                payload=payload.model_dump(mode="json", by_alias=True),
            )
    except OperationalError:
        # Transient: let the request fail (500) rather than resolve the command wrongly. The
        # client retries with the same Idempotency-Key, which is still "pending" at that point.
        raise
    except (AccountOwnershipError, AccountNameConflictError, ValidationError) as exc:
        finish_command(db, idempotency_key, "failed", error=type(exc).__name__)
    except Exception as exc:
        # Anything else is unexpected, but with no queue to dead-letter to it must still resolve
        # the command rather than leave the frontend's poll stuck on "pending" forever — mirrors
        # `process_message`'s final `except` in `jobs/runner.py`, now inline since there's no job.
        logger.exception("unexpected_apply_failure", correlation_id=str(idempotency_key))
        finish_command(db, idempotency_key, "failed", error=type(exc).__name__)

    return command


# --------------------------------------------------------------------------- apply side


def apply_month_save(
    db: Session, *, message_id: uuid.UUID, user_id: uuid.UUID, payload: dict
) -> Outcome:
    """Idempotently persist a month. Called inline by `submit_month_save`; `payload` is the
    dict it dumped out, re-validated here rather than trusted as already-validated.
    """
    command = MonthSavePayload.model_validate(payload)

    if not claim_inbox(db, message_id):
        return Outcome.DUPLICATE

    month = db.scalar(select(Month).where(Month.user_id == user_id, Month.month == command.month))
    if month is not None and month.revision >= command.revision:
        finish_command(db, message_id, "superseded")
        return Outcome.SUPERSEDED

    # This month's own `MonthAccount` rows (see the delete-then-insert below) are about to be
    # replaced regardless of what the rest of this save does, so they must not count as "still
    # used" while `_upsert_accounts` decides what to keep — otherwise an account dropped from this
    # very save (e.g. "Reset month" then "Copy previous month" in the same save flow) is kept alive
    # by its own stale snapshot and its name wrongly collides with the incoming one replacing it.
    _upsert_accounts(db, user_id, command, exclude_month_id=month.id if month is not None else None)

    totals = calculate_month(command.entries, command.balances, command.month, command.accounts)
    if command.client_totals and (
        command.client_totals.remaining_pence != totals.remaining_pence
        or command.client_totals.outgoing_pence != totals.outgoing_pence
    ):
        # Server totals win; a mismatch means the client calculation drifted.
        logger.warning("client_totals_mismatch", message_id=str(message_id))

    previous_finals: dict[str, int] | None = None
    previous_rates: dict[str, int] = {}
    if month is None:
        month = Month(user_id=user_id, month=command.month)
        db.add(month)
        db.flush()
    else:
        if month.status == "saved":
            existing_balances = list(
                db.scalars(select(MonthBalance).where(MonthBalance.month_id == month.id))
            )
            previous_finals = {b.key: b.final_pence for b in existing_balances}
            previous_rates = {b.key: b.annual_rate_bp for b in existing_balances}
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
        db.add(_month_entry(month.id, entry))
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

    # What this month's own layout named before this save, captured before the delete-then-insert
    # below overwrites it — the difference against what the incoming payload names is what just
    # got deleted, and is what `_remove_deleted_accounts_from_later_months` needs to chase forward.
    previous_account_ids = set(
        db.scalars(select(MonthAccount.account_id).where(MonthAccount.month_id == month.id))
    )

    # Unconditional delete-then-insert, same as the entries/balances above: this only ever writes
    # month.id, the month actually being saved, so it is what freezes this month's own layout
    # against a later edit anywhere else (see `MonthAccount`'s docstring).
    db.execute(delete(MonthAccount).where(MonthAccount.month_id == month.id))
    for incoming in command.accounts:
        db.add(
            MonthAccount(
                month_id=month.id,
                account_id=incoming.id,
                name=incoming.name,
                kind=incoming.kind,
                currency=incoming.currency,
                position=incoming.position,
            )
        )
    removed_account_ids = previous_account_ids - {incoming.id for incoming in command.accounts}

    if previous_finals is not None:
        new_rates = {b.key: b.annual_rate_bp for b in command.balances}
        _shift_later_months(
            db, user_id, command.month, previous_finals, totals.balances_final,
            previous_rates, new_rates,
        )
    # Only a pot genuinely new to *this* save of this month -- never one this month already held
    # before -- is a candidate to seed forward: a pot already present in `previous_finals` but
    # missing from some later month got that way because that later month deliberately dropped it
    # (e.g. deleting a duplicate account), and nothing here can tell that apart from an old bug's
    # gap, so it is no longer silently restored just because an unrelated earlier save ran. See
    # `_seed_new_pots_into_later_months`'s own docstring.
    new_pot_finals = (
        totals.balances_final
        if previous_finals is None
        else {k: v for k, v in totals.balances_final.items() if k not in previous_finals}
    )
    _seed_new_pots_into_later_months(db, user_id, command.month, new_pot_finals, command)
    # Forward-only, like the two calls above, and reaching every later month regardless of status
    # for the same reason: an account dropped from this month's own layout must disappear from
    # every month after it, not just whatever draft `_carry_forward` rewrites next. Safe to run
    # right after seeding, not before or merged with it: seeding only ever adds a key that is
    # newly *present* in this save's own `totals.balances_final`, while this only ever removes a
    # key tied to an account this save just dropped from `command.accounts` — by construction a
    # key cannot be both, so the two calls never touch the same later month's same balance row.
    _remove_deleted_accounts_from_later_months(db, user_id, command.month, removed_account_ids)
    _carry_forward(db, user_id, command, totals.balances_final)
    _sync_user_fields(db, user_id, command)

    finish_command(db, message_id, "succeeded")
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


def _month_entry(
    month_id: uuid.UUID,
    entry: EntryIn,
    *,
    amount_pence: int | None = None,
    position: int | None = None,
) -> MonthEntry:
    """Build a `MonthEntry` row from a payload entry, letting the caller override the two fields
    that differ between a straight copy and a carried-forward or seeded line.
    """
    return MonthEntry(
        month_id=month_id,
        kind=entry.kind,
        key=entry.key,
        label=entry.label,
        is_custom=entry.is_custom,
        amount_pence=entry.amount_pence if amount_pence is None else amount_pence,
        account_id=entry.account_id,
        position=entry.position if position is None else position,
        meta=dict(entry.meta),
        source_account_id=entry.source_account_id,
        # An overridden amount only ever happens when this line is being reset to a fresh, unpaid
        # state (seeded into a later month at zero) — the destination figure and its reference
        # rate belong to that reset amount, not to whatever this save's own line happened to hold.
        dest_amount_pence=entry.dest_amount_pence if amount_pence is None else None,
        fx_rate_micros=entry.fx_rate_micros if amount_pence is None else None,
    )


def _placeholder_name(account_id: uuid.UUID) -> str:
    """A name no real account would ever have, used to clear the way for a rename (see below)."""
    return f"__pending_rename__{account_id}"


def _delete_unreferenced_accounts(
    db: Session,
    user_id: uuid.UUID,
    keep_ids: set[uuid.UUID],
    *,
    exclude_month_id: uuid.UUID | None,
) -> None:
    """An account the app's × took out of every month's layout is deleted for good here — unless
    some month, past or present, still has a line or a pot pointing at it, in which case deleting
    it would orphan real history, so it is left in place (it just stops being offered: every
    month's own accounts list only ever shows what that month's layout names).

    Without this, a removed account's row — and its name, unique per user — lived on forever,
    so reusing that same name for a new account later failed the save outright.

    `exclude_month_id` is the month this very save is replacing: its current `MonthAccount` rows
    are guaranteed to be deleted and reinserted later in this same `apply_month_save` call (see
    the delete-then-insert there), so they must not count as "still used" here — otherwise an
    account this save is itself dropping is kept alive by its own stale, about-to-be-overwritten
    snapshot, and its name wrongly blocks the incoming account replacing it.
    """
    stale = db.scalars(
        select(Account).where(Account.user_id == user_id, Account.id.notin_(keep_ids))
    )
    for account in stale:
        month_account_query = select(MonthAccount.id).where(MonthAccount.account_id == account.id)
        if exclude_month_id is not None:
            month_account_query = month_account_query.where(
                MonthAccount.month_id != exclude_month_id
            )
        used = (
            db.scalar(select(MonthEntry.id).where(MonthEntry.account_id == account.id).limit(1))
            or db.scalar(
                select(MonthEntry.id).where(MonthEntry.source_account_id == account.id).limit(1)
            )
            or db.scalar(
                select(MonthBalance.month_id)
                .where(MonthBalance.account_id == account.id)
                .limit(1)
            )
            # A custom field remembers which account it last defaulted to even after that
            # account drops out of every month's layout (see `_sync_user_fields`) — deleting the
            # account out from under it would violate its own foreign key, not just lose history.
            or db.scalar(
                select(UserField.id)
                .where(UserField.default_account_id == account.id)
                .limit(1)
            )
            # A month, however long ago, that was saved with this account in its own frozen
            # layout keeps it alive for good — that row is what a GET of that month now reads.
            or db.scalar(month_account_query.limit(1))
        )
        if used is None:
            if exclude_month_id is not None:
                # The only thing that *looked* like a use was the excluded month's own stale
                # row, still physically in the database at this point (its unconditional
                # delete-then-insert hasn't run yet) — deleting the account underneath it would
                # otherwise violate that row's own foreign key, so it goes first. Harmless: that
                # row was headed for deletion this same call regardless.
                db.execute(
                    delete(MonthAccount).where(
                        MonthAccount.month_id == exclude_month_id,
                        MonthAccount.account_id == account.id,
                    )
                )
            db.delete(account)
    db.flush()


def _upsert_accounts(
    db: Session,
    user_id: uuid.UUID,
    command: MonthSavePayload,
    *,
    exclude_month_id: uuid.UUID | None,
) -> None:
    """Create or update every account the payload names.

    Names are renamed in two passes. Account names are unique per user, so giving each account its
    target name as we go can collide with whatever another account's row still holds — swapping two
    accounts' names (or several, round-robin) is the clearest case, and the schema already allows it
    since it only checks the payload's own names are unique, not the order rows are written in. The
    first pass moves every touched account out of the way with a name nothing real would collide
    with, and flushes so the database has seen it; the second pass then gives every row its real
    name, by which point nothing still holds a name this payload wants to reuse.

    An incoming id matching no existing row is also checked by name, trimmed and case-folded the
    same way the frontend already dedupes on copy/seed (`fillFromMonth`/`seedNewPots` in
    month-calc.ts): `uq_accounts_user_name` only ever catches an exact-string clash, so two
    accounts minted independently — typically two drafts, neither yet saved, each giving the
    "same" account its own client-generated id — that differ only by case or stray whitespace
    would otherwise both reach the database as permanent, separate rows. A match found this way is
    merged onto the existing row rather than ever given one of its own, and the incoming id is
    rewritten in place to the id it was merged onto, so every later use of `command.accounts` in
    this save (this month's own `MonthAccount` rows, carrying into next month's draft, ...) already
    sees the single surviving id.

    `exclude_month_id` (this month's own row, if it already exists) is threaded straight through
    to `_delete_unreferenced_accounts` — see its docstring for why this month's own, soon-to-be-
    replaced `MonthAccount` snapshot must not count toward "still used" here.
    """
    keep_ids = {incoming.id for incoming in command.accounts}
    _delete_unreferenced_accounts(db, user_id, keep_ids, exclude_month_id=exclude_month_id)

    # A name this command wants may already belong to a different account that the deletion above
    # just chose to keep (real history still points at it) — Postgres would catch this too, but
    # only as a bare `uq_accounts_user_name` violation with no indication of which name or why.
    survivor_names = {
        a.name for a in db.scalars(
            select(Account).where(Account.user_id == user_id, Account.id.notin_(keep_ids))
        )
    }
    conflicts = sorted({i.name for i in command.accounts} & survivor_names)
    if conflicts:
        raise AccountNameConflictError(", ".join(conflicts))

    accounts: dict[uuid.UUID, Account] = {}
    # Folded name -> the Account row that already claims it, built up as we go so a second
    # duplicate arriving in this very save (not just an earlier one already in the database) is
    # also caught, not only the first.
    by_folded_name: dict[str, Account] = {}
    for incoming in command.accounts:
        account = db.get(Account, incoming.id)
        if account is None:
            folded = incoming.name.strip().lower()
            match = by_folded_name.get(folded) or db.scalar(
                select(Account).where(
                    Account.user_id == user_id,
                    func.lower(func.trim(Account.name)) == folded,
                )
            )
            if match is not None:
                account = match
                incoming.id = match.id
            else:
                account = Account(
                    id=incoming.id, user_id=user_id, name=_placeholder_name(incoming.id)
                )
                db.add(account)
        elif account.user_id != user_id:
            raise AccountOwnershipError(str(incoming.id))
        else:
            account.name = _placeholder_name(incoming.id)
        by_folded_name[incoming.name.strip().lower()] = account
        accounts[incoming.id] = account
    db.flush()

    for incoming in command.accounts:
        account = accounts[incoming.id]
        account.name = incoming.name
        account.kind = incoming.kind
        account.currency = incoming.currency
        account.position = incoming.position
    db.flush()


def _shift_later_months(
    db: Session,
    user_id: uuid.UUID,
    saved_month: date,
    previous_finals: dict[str, int],
    new_finals: dict[str, int],
    previous_rates: dict[str, int],
    new_rates: dict[str, int],
) -> None:
    """Keep carried-forward balances consistent after an earlier month changes.

    A month's starting balance is last month's total. If an already-saved month's total moves by
    some amount (say Savings +300 because December was edited), every later month's starting
    balance and total moves by the same amount. The shift is additive, so a figure the user set
    by hand with "Edit amount" survives, and entries, income and outgoing are never touched.

    The rate a debt charges belongs to the debt, not to one month (see `applyLayout`'s frontend
    counterpart), so a changed rate is simply written into every later month's own row — it is not
    additive like the balance, and it moves even for a month whose starting balance was typed by
    hand, since the rate was never that figure's to keep.
    """
    deltas = {
        key: final - previous_finals[key]
        for key, final in new_finals.items()
        if key in previous_finals and final != previous_finals[key]
    }
    rate_changes = {
        key: rate for key, rate in new_rates.items() if rate != previous_rates.get(key, rate)
    }
    keys = set(deltas) | set(rate_changes)
    if not keys:
        return
    later_balances = db.scalars(
        select(MonthBalance)
        .join(Month, Month.id == MonthBalance.month_id)
        .where(
            Month.user_id == user_id,
            Month.month > saved_month,
            MonthBalance.key.in_(list(keys)),
        )
        .order_by(Month.month)
    )
    for balance in later_balances:
        if balance.key in rate_changes:
            balance.annual_rate_bp = rate_changes[balance.key]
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


def _seed_new_pots_into_later_months(
    db: Session,
    user_id: uuid.UUID,
    saved_month: date,
    new_finals: dict[str, int],
    command: MonthSavePayload,
) -> None:
    """A pot genuinely new to this save — an account's own, or one made with "Create a pot" —
    reaches every already-saved later month too, the same way it already reaches the very next one
    (`_carry_forward`). `new_finals` is this save's genuinely-new keys only (the caller,
    `apply_month_save`, has already filtered out anything this month held before this very save),
    never the month's whole current set of pots: a later month missing one of those because it
    deliberately dropped the pot itself (deleting an account, say) must not have it silently
    restored just because some earlier month that still has it gets resaved for an unrelated
    reason — there is nothing in a bare "missing" to tell that apart from an old bug's gap, so this
    no longer tries to repair that case at all, only ever to seed a pot forward the first time this
    save gives rise to it. Unlike a plain expense or transfer line, which is each later month's own
    business (see `_shift_later_months`, and the frontend's `carriesToNextMonth`), a genuinely new
    pot is seeded in there, carrying whichever line feeds it along (at a zero amount, the same as
    any other line that carries forward) so it has something to belong to; a month that already has
    it is left exactly as it is. An account's own pot also seeds that month's own `MonthAccount`
    row when it does not already have the owning account in its layout, so the carrier entry never
    ends up naming an account absent from that month's own layout (see `MonthAccount`'s docstring).
    """
    if not new_finals:
        return
    balance_by_key = {b.key: b for b in command.balances}
    # An account's own pot's owning account, so a later month that has never had this account in
    # its layout gets a `MonthAccount` row for it too, below.
    account_by_deposit_key = {deposit_balance_key(a.id): a for a in command.accounts}
    # Whichever line feeds a pot: a money-in "deposit" or "transfer" line always feeds its
    # account's own total; anything else is whatever names the pot via `countsToward`. A transfer
    # wins over another candidate, since it is the one line an account's own pot is normally fed
    # by (see `linked_balance` and `ensureAccountPot`'s frontend counterpart).
    entry_by_key: dict[str, EntryIn] = {}
    for candidate in command.entries:
        key = linked_balance(candidate)
        if key is None:
            continue
        if key not in entry_by_key or candidate.kind == "transfer":
            entry_by_key[key] = candidate
    later_months = list(
        db.scalars(
            select(Month)
            .where(Month.user_id == user_id, Month.month > saved_month, Month.status == "saved")
            .order_by(Month.month)
        )
    )
    if not later_months:
        return
    # Each key's base in the next later month is whatever it finishes this one at — starting from
    # the figure the month just saved finished with, same as any other pot picks up where the one
    # before it left off.
    running_base = dict(new_finals)

    for month in later_months:
        # That later month's own frozen layout, not the live global catalogue: a kind changed
        # since it was saved (or an account renamed/removed from a newer month's layout) must not
        # change whether its pot here is reducing or interest-bearing — see `MonthAccount`.
        month_accounts = list(
            db.scalars(select(MonthAccount).where(MonthAccount.month_id == month.id))
        )
        account_kinds = [_AccountKind(a.account_id, a.kind) for a in month_accounts]
        month_entries = list(
            db.scalars(select(MonthEntry).where(MonthEntry.month_id == month.id))
        )
        month_balances = list(
            db.scalars(select(MonthBalance).where(MonthBalance.month_id == month.id))
        )
        entries_by_key = {e.key: e for e in month_entries}
        present = {b.key for b in month_balances}
        new_here = [key for key in new_finals if key not in present]
        for key in new_here:
            entry = entry_by_key.get(key)
            if entry is None:
                continue  # no line names this pot: nothing to seed it with
            balance = balance_by_key[key]
            existing_line = entries_by_key.get(entry.key)
            if existing_line is not None:
                # The expense was already here, carrying its own amount: only its link to the
                # pot is new, so that is all that changes — the amount stays whatever this month
                # already has it at, and now counts toward the pot like it would anywhere else.
                existing_line.meta = dict(entry.meta)
            else:
                # position 10_000 is cosmetic ordering only: appended after the month's own lines
                existing_line = _month_entry(month.id, entry, amount_pence=0, position=10_000)
                db.add(existing_line)
                month_entries.append(existing_line)
            owning_account = account_by_deposit_key.get(key)
            if owning_account is not None and not any(
                a.account_id == owning_account.id for a in month_accounts
            ):
                # This later month never had the owning account in its own layout either:
                # without this, `existing_line` above would name an account absent from this
                # month's own `MonthAccount` rows, and the account could never render as its own
                # card here. Appended after whatever positions this month's layout already uses.
                next_position = max((a.position for a in month_accounts), default=-1) + 1
                new_month_account = MonthAccount(
                    month_id=month.id,
                    account_id=owning_account.id,
                    name=owning_account.name,
                    kind=owning_account.kind,
                    currency=owning_account.currency,
                    position=next_position,
                )
                db.add(new_month_account)
                month_accounts.append(new_month_account)
                account_kinds.append(
                    _AccountKind(new_month_account.account_id, new_month_account.kind)
                )
            new_balance = MonthBalance(
                month_id=month.id,
                key=key,
                label=balance.label,
                base_pence=running_base[key],
                base_is_manual=False,
                annual_rate_bp=balance.annual_rate_bp,
            )
            db.add(new_balance)
            month_balances.append(new_balance)
        if new_here:
            # The line carried along above may already hold its own amount this month, so the
            # delta and final are worked out properly rather than assumed to be zero movement.
            lines = [
                _Line(
                    e.kind, e.key, e.amount_pence, e.account_id, dict(e.meta), e.dest_amount_pence
                )
                for e in month_entries
            ]
            pots = [_Pot(b.key, b.base_pence, b.annual_rate_bp) for b in month_balances]
            totals = calculate_month(lines, pots, month.month, account_kinds)
            for balance in month_balances:
                if balance.key not in new_here:
                    continue
                balance.delta_pence = totals.balances_delta[balance.key]
                balance.final_pence = totals.balances_final[balance.key]
        by_key = {b.key: b for b in month_balances}
        for key in new_finals:
            if key in by_key:
                running_base[key] = by_key[key].final_pence


def _remove_deleted_accounts_from_later_months(
    db: Session,
    user_id: uuid.UUID,
    saved_month: date,
    removed_account_ids: set[uuid.UUID],
) -> None:
    """An account dropped from this month's own layout must disappear from every month after it
    too — saved or still a draft, same reach as `_shift_later_months`/`_seed_new_pots_into_later_
    months` ("every later saved month, not just the next one"), extended to drafts beyond the very
    next one as well. `_carry_forward` already rewrites the next draft's whole layout from this
    save's own `command.accounts`, so it never carries a removed account into that one either, but
    it stops there (and not at all once that next month is itself already saved) — this is what
    reaches past it.

    This used to skip a later month whose own entries/balances still named the removed account, to
    keep it internally consistent (`MonthSavePayload`'s own `_check_integrity` rejects any entry
    naming an account absent from that same payload's accounts, so a later month left like that
    would 422 the moment anyone tried to resave it). The user has since asked for the opposite:
    removing an account should remove it from every later month, even one that still uses it — the
    same reach the frontend's own "delete account" button (`removeAccount` in
    `month-workspace.component.ts`) already has for the month being directly edited. So instead of
    preserving the account where a later month still needs it, that later month's own usage of it
    is cleaned up too, the same way: a non-income custom entry or any transfer-kind entry on that
    account is deleted outright; any other entry on it (income, or a built-in line) moves to that
    month's own fallback account (its remaining account with the lowest `position`); a transfer
    elsewhere that funded from it has `source_account_id` cleared; and its own `deposits_<account>`
    pot goes too. The invariant above still holds — no entry is ever left naming an account absent
    from that month's own layout — it is just satisfied by cleanup rather than preservation now.

    "Still uses it" is judged from the entries and balances themselves, not only from whether a
    `MonthAccount` row for it exists: seeding a pot forward (`_seed_new_pots_into_later_months`)
    can leave a later month with this account's carrier entry/balance but no `MonthAccount` row for
    it, and a month in that state still needs the same cleanup — skipping it on the `MonthAccount`
    row's absence alone would leave the orphaned entry/balance behind.

    That month's totals are then recomputed from what remains (same pattern
    `_seed_new_pots_into_later_months` uses to recompute a month it just seeded), and if that
    changed any of its balances, the change cascades into every month after THIS one via
    `_shift_later_months`, reused rather than reimplemented — the same cascade an ordinary resave's
    own balance change already gets, just started from this later month instead of the one
    actually being saved.
    """
    if not removed_account_ids:
        return
    for account_id in removed_account_ids:
        removed_key = deposit_balance_key(account_id)
        later_months = list(
            db.scalars(
                select(Month)
                .where(Month.user_id == user_id, Month.month > saved_month)
                .order_by(Month.month)
            )
        )
        for month in later_months:
            month_accounts = list(
                db.scalars(select(MonthAccount).where(MonthAccount.month_id == month.id))
            )
            month_entries = list(
                db.scalars(select(MonthEntry).where(MonthEntry.month_id == month.id))
            )
            month_balances = list(
                db.scalars(select(MonthBalance).where(MonthBalance.month_id == month.id))
            )
            # A missing `MonthAccount` row is not proof this month never had the account: seeding
            # a brand-new pot forward (`_seed_new_pots_into_later_months`) can plant this account's
            # carrier `MonthEntry` and `deposits_<account>` `MonthBalance` into a later month that
            # — through some ordering of edits/resaves — never got the matching `MonthAccount` row
            # written there too, so an entry/balance naming the account can outlive it. Checking
            # `month_accounts` alone would wrongly treat that as "nothing to clean up" and leave the
            # orphan behind, 422ing the next resave of that month (`_check_integrity` rejects any
            # entry naming an account absent from the month's own accounts list).
            still_used = (
                any(a.account_id == account_id for a in month_accounts)
                or any(
                    e.account_id == account_id or e.source_account_id == account_id
                    for e in month_entries
                )
                or any(b.key == removed_key for b in month_balances)
            )
            if not still_used:
                continue  # this later month never had it: nothing of its own to clean up

            remaining_accounts = sorted(
                (a for a in month_accounts if a.account_id != account_id),
                key=lambda a: a.position,
            )
            # A month cannot sensibly lose its only account — the frontend's own guard
            # (`if (this.state.accounts.length < 2) return;`) keeps this unreachable through the
            # UI — so a later month that genuinely only ever had this one account is left with its
            # income/built-in entries still naming it: orphaned, but a smaller problem than
            # crashing the whole save over a case the UI itself cannot produce.
            fallback_id = remaining_accounts[0].account_id if remaining_accounts else None

            to_delete_ids: list[uuid.UUID] = []
            remaining_entries = []
            for entry in month_entries:
                if entry.account_id == account_id:
                    if (entry.is_custom and entry.kind != "income") or entry.kind == "transfer":
                        to_delete_ids.append(entry.id)
                        continue
                    if fallback_id is not None:
                        entry.account_id = fallback_id
                if entry.source_account_id == account_id:
                    entry.source_account_id = None
                remaining_entries.append(entry)
            if to_delete_ids:
                db.execute(delete(MonthEntry).where(MonthEntry.id.in_(to_delete_ids)))

            remaining_balances = [b for b in month_balances if b.key != removed_key]
            if len(remaining_balances) != len(month_balances):
                db.execute(
                    delete(MonthBalance).where(
                        MonthBalance.month_id == month.id, MonthBalance.key == removed_key
                    )
                )

            db.execute(
                delete(MonthAccount).where(
                    MonthAccount.month_id == month.id, MonthAccount.account_id == account_id
                )
            )

            account_kinds = [_AccountKind(a.account_id, a.kind) for a in remaining_accounts]
            lines = [
                _Line(
                    e.kind, e.key, e.amount_pence, e.account_id, dict(e.meta), e.dest_amount_pence
                )
                for e in remaining_entries
            ]
            pots = [_Pot(b.key, b.base_pence, b.annual_rate_bp) for b in remaining_balances]
            previous_finals = {b.key: b.final_pence for b in remaining_balances}
            previous_rates = {b.key: b.annual_rate_bp for b in remaining_balances}
            totals = calculate_month(lines, pots, month.month, account_kinds)
            for balance in remaining_balances:
                balance.delta_pence = totals.balances_delta[balance.key]
                balance.final_pence = totals.balances_final[balance.key]
            month.total_income_pence = totals.income_pence
            month.total_outgoing_pence = totals.outgoing_pence
            month.remaining_pence = totals.remaining_pence

            # Rates never change here (only entries/balances/accounts do), so pass the same rates
            # dict both ways — `_shift_later_months` then only ever sees a balance-final delta,
            # which it carries additively into every month after THIS one, same as it already does
            # for an ordinary resave.
            new_finals = {b.key: b.final_pence for b in remaining_balances}
            _shift_later_months(
                db, user_id, month.month, previous_finals, new_finals,
                previous_rates, previous_rates,
            )
            db.flush()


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
    account goes on building up month after month. The account layout itself carries too — this is
    what makes a removed or renamed account only ever affect the month being edited and whatever
    draft comes after it, never a month that is already saved (see `MonthAccount`'s docstring).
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
    db.execute(delete(MonthAccount).where(MonthAccount.month_id == following.id))

    for incoming in command.accounts:
        db.add(
            MonthAccount(
                month_id=following.id,
                account_id=incoming.id,
                name=incoming.name,
                kind=incoming.kind,
                currency=incoming.currency,
                position=incoming.position,
            )
        )

    lines = []
    for entry in command.entries:
        carries = _carries_over(entry)
        carried = entry.model_copy(
            update={
                "amount_pence": entry.amount_pence if carries else 0,
                # Only plain income carries (see `_carries_over`), which can never hold either of
                # these (`EntryIn` rejects them off a transfer) — so clearing them when it doesn't
                # is the only live branch here, same reasoning as a carried transfer's amount
                # itself starting back at zero.
                "dest_amount_pence": entry.dest_amount_pence if carries else None,
                "fx_rate_micros": entry.fx_rate_micros if carries else None,
            }
        )
        db.add(_month_entry(following.id, carried))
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
    draft_totals = calculate_month(lines, pots, following.month, command.accounts)
    following.total_income_pence = draft_totals.income_pence
    following.total_outgoing_pence = draft_totals.outgoing_pence
    following.remaining_pence = draft_totals.remaining_pence


@dataclass(frozen=True)
class _Pot:
    """A balance reduced to what `calculate_month` reads: the carried base, not the payload's."""

    key: str
    base_pence: int
    annual_rate_bp: int = 0


@dataclass(frozen=True)
class _Line:
    """An entry already saved to the database, reduced to what `calculate_month` reads.

    `calculate_month` is typed against plain values (see `_Entry` in summary.py), which a
    SQLAlchemy model's `Mapped[...]` columns do not structurally satisfy — unlike the payload's
    own pydantic schema objects, which already are plain values. This is the ORM-row equivalent
    of passing `command.entries` straight through.
    """

    kind: str
    key: str
    amount_pence: int
    account_id: object
    meta: dict[str, object]
    dest_amount_pence: int | None = None


@dataclass(frozen=True)
class _AccountKind:
    """An account reduced to what `calculate_month` reads: its id and kind, nothing else."""

    id: object
    kind: str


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
