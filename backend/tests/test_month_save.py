import uuid
from datetime import date

import pytest
from pydantic import ValidationError
from sqlalchemy import delete, func, select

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
from app.schemas.month import MonthSavePayload
from app.services.auth import register_user
from app.services.month_save import (
    AccountNameConflictError,
    AccountOwnershipError,
    Outcome,
    apply_month_save,
    submit_month_save,
)
from app.services.summary import custom_pot_key, deposit_balance_key
from tests.conftest import CREDIT, CREDIT_POT, MAIN, SAVINGS_POT, TAX_POT, _expense, month_payload


def make_user(db, email="a@example.com") -> uuid.UUID:
    user = register_user(db, email, "StrongPass123!")["user"]
    assert isinstance(user, dict)
    return uuid.UUID(user["id"])


def count(db, model) -> int:
    return db.scalar(select(func.count()).select_from(model))


def count_entries(db, month_iso="2026-11-01") -> int:
    """Lines of one month. Saving also gives the next month a draft with lines of its own."""
    row = db.scalar(select(Month).where(Month.month == date.fromisoformat(month_iso)))
    return db.scalar(
        select(func.count()).select_from(MonthEntry).where(MonthEntry.month_id == row.id)
    )


def submit_and_apply(db, user_id, payload, key=None) -> uuid.UUID:
    """Drives a save through `submit_month_save`, now the whole thing (no separate job step).

    Kept under its original name since most tests below only care about the end state a save
    produces, not which call actually did the work.
    """
    key = key or uuid.uuid4()
    submit_month_save(
        db, user_id=user_id, idempotency_key=key, payload=MonthSavePayload.model_validate(payload)
    )
    db.commit()
    return key


def test_submit_resolves_the_command_synchronously(db) -> None:
    """Saving is synchronous (FIT-15): no outbox row, no job — the command is already resolved
    by the time `submit_month_save` returns."""
    user_id = make_user(db)
    key = submit_and_apply(db, user_id, month_payload())
    # Re-submitting the same Idempotency-Key must not re-apply anything.
    submit_and_apply(db, user_id, month_payload(), key=key)

    assert db.get(Command, key).status == "succeeded"
    assert count(db, Command) == 1
    assert count_entries(db) == 7  # not doubled by the repeat submission


def test_apply_saves_month_entries_custom_field_and_totals(db) -> None:
    user_id = make_user(db)
    key = submit_and_apply(db, user_id, month_payload())

    month = db.scalar(select(Month).where(Month.user_id == user_id, Month.status == "saved"))
    assert (month.total_income_pence, month.total_outgoing_pence, month.remaining_pence) == (
        300000,
        183000,
        117000,
    )
    custom = db.scalar(select(MonthEntry).where(MonthEntry.key == "c_massage"))
    assert custom.is_custom and custom.account_id == CREDIT
    assert {f.key for f in db.scalars(select(UserField))} >= {"c_massage", "rent"}
    assert db.get(Command, key).status == "succeeded"
    assert count(db, Account) == 2


def test_carry_forward_creates_next_month_draft_with_final_balances(db) -> None:
    user_id = make_user(db)
    key = submit_and_apply(db, user_id, month_payload())
    apply_month_save(db, message_id=key, user_id=user_id, payload=month_payload())
    db.commit()

    draft = db.scalar(select(Month).where(Month.status == "draft"))
    assert draft.month.isoformat() == "2026-12-01"
    bases = {
        b.key: b.base_pence
        for b in db.scalars(select(MonthBalance).where(MonthBalance.month_id == draft.id))
    }
    assert bases == {SAVINGS_POT: 70000, TAX_POT: 18000, CREDIT_POT: 60000}


def test_same_message_twice_applies_once(db) -> None:
    """Unit-tests `apply_month_save`'s own idempotency guard directly: this is what makes a
    repeat call with the same Idempotency-Key inside `submit_month_save` safe, since the early
    return there only covers a *second request* — a call applying twice within the same request
    never happens in production, but the guard underneath it is still worth its own test."""
    user_id = make_user(db)
    key = uuid.uuid4()
    first = apply_month_save(db, message_id=key, user_id=user_id, payload=month_payload())
    db.commit()
    second = apply_month_save(db, message_id=key, user_id=user_id, payload=month_payload())
    db.commit()

    assert (first, second) == (Outcome.APPLIED, Outcome.DUPLICATE)
    assert count_entries(db) == 7
    assert count(db, Inbox) == 1


def test_stale_revision_does_not_overwrite_newer_save(db) -> None:
    user_id = make_user(db)
    newer = month_payload(revision=3)
    older = month_payload(revision=2)
    older["entries"][1]["amountPence"] = 1  # would clobber rent if applied
    keys = [submit_and_apply(db, user_id, payload) for payload in (newer, older)]

    assert db.get(Command, keys[0]).status == "succeeded"
    assert db.get(Command, keys[1]).status == "superseded"
    assert db.scalar(select(MonthEntry.amount_pence).where(MonthEntry.key == "rent")) == 100000


def test_resave_replaces_entries_and_archives_removed_custom_field(db) -> None:
    user_id = make_user(db)
    key = submit_and_apply(db, user_id, month_payload())
    apply_month_save(db, message_id=key, user_id=user_id, payload=month_payload())
    db.commit()

    second = month_payload(revision=2)
    second["entries"] = [e for e in second["entries"] if e["key"] != "c_massage"]
    key2 = submit_and_apply(db, user_id, second)
    apply_month_save(db, message_id=key2, user_id=user_id, payload=second)
    db.commit()

    assert count_entries(db) == 6
    massage = db.scalar(select(UserField).where(UserField.key == "c_massage"))
    assert massage.archived is True


def test_saved_next_month_is_never_rewritten_by_carry_forward(db) -> None:
    user_id = make_user(db)
    december = month_payload(month="2026-12-01")
    december["balances"][0]["basePence"] = 999
    key = submit_and_apply(db, user_id, december)
    apply_month_save(db, message_id=key, user_id=user_id, payload=december)
    db.commit()

    nov = month_payload()
    key = submit_and_apply(db, user_id, nov)
    apply_month_save(db, message_id=key, user_id=user_id, payload=nov)
    db.commit()

    dec_row = db.scalar(select(Month).where(Month.month == date(2026, 12, 1)))
    assert dec_row is not None
    base = db.scalar(
        select(MonthBalance.base_pence).where(
            MonthBalance.month_id == dec_row.id, MonthBalance.key == SAVINGS_POT
        )
    )
    assert base == 999


def test_other_users_account_id_is_rejected(db) -> None:
    owner = make_user(db, "owner@example.com")
    attacker = make_user(db, "attacker@example.com")
    key = submit_and_apply(db, owner, month_payload())
    apply_month_save(db, message_id=key, user_id=owner, payload=month_payload())
    db.commit()

    key2 = submit_and_apply(db, attacker, month_payload())
    with pytest.raises(AccountOwnershipError):
        apply_month_save(db, message_id=key2, user_id=attacker, payload=month_payload())


@pytest.mark.parametrize(
    "mutate",
    [
        lambda p: p.update(month="2026-11-15"),
        lambda p: p["entries"][0].update(amountPence=-1),
        lambda p: p["entries"][0].update(accountId=str(uuid.uuid4())),
        lambda p: p["entries"].append(dict(p["entries"][0])),
        lambda p: p["entries"][0].update(key="Bad Key"),
        lambda p: p["entries"][0].update(userId="x"),
        lambda p: p["balances"][0].update(deltaPence=5),  # deltas are derived, never sent
    ],
)
def test_invalid_payloads_are_rejected(mutate) -> None:
    payload = month_payload()
    mutate(payload)
    with pytest.raises(ValidationError):
        MonthSavePayload.model_validate(payload)


def test_submit_fails_the_command_without_touching_data_on_an_unexpected_error(db) -> None:
    """With no queue to dead-letter to any more, `submit_month_save` must still resolve the
    command to "failed" synchronously instead of leaving it "pending" forever or letting the
    exception 500 the request — the inline equivalent of what `process_message` used to
    guarantee for a poison message."""
    owner = make_user(db, "owner2@example.com")
    attacker = make_user(db, "attacker2@example.com")
    submit_and_apply(db, owner, month_payload())  # MAIN/CREDIT now belong to owner

    key = uuid.uuid4()
    command = submit_month_save(
        db,
        user_id=attacker,
        idempotency_key=key,
        payload=MonthSavePayload.model_validate(month_payload()),
    )
    db.commit()

    assert command.status == "failed"
    assert command.error == "AccountOwnershipError"
    assert count_entries(db) == 7  # untouched by the attacker's failed attempt


def test_overpaid_card_carries_a_negative_balance_and_keeps_account_order(db) -> None:
    user_id = make_user(db)
    payload = month_payload()
    payload["balances"][2]["basePence"] = 0  # a 30,000 card payment now overpays it
    payload["accounts"][0]["position"] = 1
    payload["accounts"][1]["position"] = 0
    key = submit_and_apply(db, user_id, payload)
    apply_month_save(db, message_id=key, user_id=user_id, payload=payload)
    db.commit()

    draft = db.scalar(select(Month).where(Month.status == "draft"))
    assert draft is not None
    card = db.get(MonthBalance, (draft.id, CREDIT_POT))
    assert card is not None and card.base_pence == -30000
    assert db.get(Account, CREDIT).position == 0


def test_funding_account_is_persisted_and_totals_unchanged(db) -> None:
    user_id = make_user(db)
    payload = month_payload()
    payload["entries"].append(
        {
            "kind": "transfer",
            "key": "transfer_credit",
            "label": "Deposit",
            "amountPence": 0,
            "accountId": str(CREDIT),
            "sourceAccountId": str(MAIN),
        }
    )
    key = submit_and_apply(db, user_id, payload)
    apply_month_save(db, message_id=key, user_id=user_id, payload=payload)
    db.commit()

    saved = db.scalar(select(MonthEntry).where(MonthEntry.key == "transfer_credit"))
    assert saved is not None and saved.source_account_id == MAIN
    month = db.scalar(select(Month).where(Month.status == "saved"))
    assert (month.total_outgoing_pence, month.remaining_pence) == (183000, 117000)


def test_transfer_entry_on_a_credit_card_account_counts_as_spending_but_feeds_no_pot(db) -> None:
    """A "Deposit" line is typed by the user, not derived; the backend just stores it like any
    other entry. CREDIT here is a credit card, so paying it down is this month's spending and
    reduces pocket money, even though this particular transfer names no total of its own to feed
    (no `countsToward`) — and, like an expense, it does not carry its amount into next month's
    draft."""
    user_id = make_user(db)
    payload = month_payload()
    payload["entries"].append(
        {
            "kind": "transfer",
            "key": "transfer_card",
            "label": "Deposit",
            "amountPence": 194900,
            "accountId": str(CREDIT),
            "sourceAccountId": str(MAIN),
        }
    )
    key = submit_and_apply(db, user_id, payload)
    apply_month_save(db, message_id=key, user_id=user_id, payload=payload)
    db.commit()

    saved = db.scalar(select(MonthEntry).where(MonthEntry.key == "transfer_card"))
    assert saved is not None and (saved.kind, saved.amount_pence) == ("transfer", 194900)
    month = db.scalar(select(Month).where(Month.status == "saved"))
    # A credit card is a reducing-kind account, so paying it down leaves pocket money too.
    assert (month.total_outgoing_pence, month.remaining_pence) == (183000 + 194900, 117000 - 194900)

    draft = db.scalar(select(Month).where(Month.status == "draft"))
    carried = db.scalar(
        select(MonthEntry).where(MonthEntry.month_id == draft.id, MonthEntry.key == "transfer_card")
    )
    assert carried is not None and carried.amount_pence == 0


@pytest.mark.parametrize("kind", ["savings", "investments"])
def test_transfer_entry_on_a_savings_or_investments_account_feeds_its_total(db, kind) -> None:
    """A Deposit line is the only money-in a savings or investments account takes now, so the
    server has to feed its total from it directly — a mismatch here would mean the figure the
    frontend showed before saving does not survive the save."""
    user_id = make_user(db)
    pot = uuid.uuid4()
    payload = month_payload()
    payload["accounts"].append({"id": str(pot), "name": "Trading 212", "kind": kind})
    payload["entries"].append(
        {
            "kind": "transfer",
            "key": f"transfer_{pot.hex}",
            "label": "Deposit",
            "amountPence": 30000,
            "accountId": str(pot),
            "sourceAccountId": str(MAIN),
            "meta": {"countsToward": deposit_balance_key(pot)},
        }
    )
    payload["balances"].append(
        {"key": deposit_balance_key(pot), "label": "Trading 212", "basePence": 50000}
    )
    key = submit_and_apply(db, user_id, payload)
    apply_month_save(db, message_id=key, user_id=user_id, payload=payload)
    db.commit()

    month = db.scalar(select(Month).where(Month.status == "saved"))
    total = db.get(MonthBalance, (month.id, deposit_balance_key(pot)))
    assert total is not None
    assert (total.base_pence, total.delta_pence, total.final_pence) == (50000, 30000, 80000)
    # Putting money into savings or investments is this month's spending too, same as paying
    # down a card or a mortgage: it leaves pocket money even though nothing was "spent" outright.
    assert month.total_outgoing_pence == 183000 + 30000


# --- cross-currency transfer (Phase 2 of multi-currency accounts) --------------------------
def test_cross_currency_transfer_round_trips_dest_amount_and_fx_rate(db) -> None:
    """Both figures the user typed are stored verbatim — the backend never derives, checks, or
    recomputes either from the other."""
    user_id = make_user(db)
    euro_account = uuid.uuid4()
    payload = month_payload()
    payload["accounts"].append({"id": str(euro_account), "name": "N26", "currency": "EUR"})
    payload["entries"].append(
        {
            "kind": "transfer",
            "key": "transfer_eur",
            "label": "Deposit",
            "amountPence": 10000,
            "accountId": str(euro_account),
            "sourceAccountId": str(MAIN),
            "destAmountPence": 11667,
            "fxRateMicros": 1166700,
        }
    )
    key = submit_and_apply(db, user_id, payload)
    apply_month_save(db, message_id=key, user_id=user_id, payload=payload)
    db.commit()

    saved = db.scalar(select(MonthEntry).where(MonthEntry.key == "transfer_eur"))
    assert saved is not None
    assert (saved.amount_pence, saved.dest_amount_pence, saved.fx_rate_micros) == (
        10000,
        11667,
        1166700,
    )


def test_dest_amount_pence_is_rejected_on_a_non_transfer_entry() -> None:
    payload = month_payload()
    payload["entries"][0]["destAmountPence"] = 100
    with pytest.raises(ValidationError, match="only valid on a transfer entry"):
        MonthSavePayload.model_validate(payload)


def test_fx_rate_micros_is_rejected_on_a_non_transfer_entry() -> None:
    payload = month_payload()
    payload["entries"][0]["fxRateMicros"] = 1000000
    with pytest.raises(ValidationError, match="only valid on a transfer entry"):
        MonthSavePayload.model_validate(payload)


def test_cross_currency_transfer_missing_a_destination_amount_is_rejected() -> None:
    euro_account = uuid.uuid4()
    payload = month_payload()
    payload["accounts"].append({"id": str(euro_account), "name": "N26", "currency": "EUR"})
    payload["entries"].append(_deposit("transfer_eur", euro_account, MAIN, 10000))
    with pytest.raises(ValidationError, match="cross-currency transfer needs a destination amount"):
        MonthSavePayload.model_validate(payload)


def test_same_currency_transfer_without_a_destination_amount_still_saves_fine(db) -> None:
    """The common case — both accounts share a currency — is unchanged: no destination figure is
    required, and none is stored."""
    user_id = make_user(db)
    payload = month_payload()
    payload["entries"].append(_deposit("transfer_credit", CREDIT, MAIN, 5000))
    key = submit_and_apply(db, user_id, payload)
    apply_month_save(db, message_id=key, user_id=user_id, payload=payload)
    db.commit()

    saved = db.scalar(select(MonthEntry).where(MonthEntry.key == "transfer_credit"))
    assert saved is not None and saved.dest_amount_pence is None and saved.fx_rate_micros is None


def test_swapping_two_accounts_names_does_not_collide_on_the_unique_constraint(db) -> None:
    """Renaming is in two passes precisely so this works: setting each account's new name in turn
    would try to give MAIN the name CREDIT still holds before CREDIT has been renamed away from it."""
    user_id = make_user(db)
    first = month_payload()
    key = submit_and_apply(db, user_id, first)
    apply_month_save(db, message_id=key, user_id=user_id, payload=first)
    db.commit()

    swapped = month_payload(revision=2)
    swapped["accounts"][0]["name"] = "Credit card"  # was "Main account"
    swapped["accounts"][1]["name"] = "Main account"  # was "Credit card"
    key = submit_and_apply(db, user_id, swapped)
    apply_month_save(db, message_id=key, user_id=user_id, payload=swapped)
    db.commit()

    assert db.get(Account, MAIN).name == "Credit card"
    assert db.get(Account, CREDIT).name == "Main account"


def test_removing_an_account_before_any_save_still_frees_its_name_for_reuse(db) -> None:
    """The reported bug this guarded against still matters for an account that was never part of
    any saved month's frozen layout: added and then removed again in the same unsaved draft (e.g.
    added by mistake, or the app's × before the user ever hits Save), its row must not linger
    forever just because it once briefly existed — nothing has `MonthAccount`-pinned it yet. An
    account that *did* make it into a saved month's own layout is a different, permanent case (see
    `test_removing_an_account_still_used_by_an_earlier_month_keeps_its_row`)."""
    user_id = make_user(db)
    first = month_payload()
    first["accounts"].append({"id": str(uuid.uuid4()), "name": "Monzo", "kind": "current"})
    # Never actually saved: only `_upsert_accounts`'s own validation runs, same as a save that
    # fails later for an unrelated reason would still have done.
    MonthSavePayload.model_validate(first)

    # Monzo never made it into a saved layout; the first real save gives a new account the name.
    without_monzo = month_payload(revision=1)
    new_id = uuid.uuid4()
    without_monzo["accounts"].append({"id": str(new_id), "name": "Monzo", "kind": "savings"})
    key = submit_and_apply(db, user_id, without_monzo)
    apply_month_save(db, message_id=key, user_id=user_id, payload=without_monzo)
    db.commit()

    monzo = db.scalar(select(Account).where(Account.name == "Monzo"))
    assert monzo is not None and monzo.id == new_id


def test_removing_an_account_from_a_saved_months_layout_keeps_its_row_and_name(db) -> None:
    """Once `_delete_unreferenced_accounts` also checks `MonthAccount`, an account that was part
    of a saved month's own frozen layout is immortal even with zero entries or balances ever
    pointing at it — the `MonthAccount` row itself is what keeps it alive, replacing the old
    "frees its name for reuse" premise that a zero-entry account could still be deleted."""
    user_id = make_user(db)
    first = month_payload()
    first["accounts"].append({"id": str(uuid.uuid4()), "name": "Monzo", "kind": "current"})
    key = submit_and_apply(db, user_id, first)
    apply_month_save(db, message_id=key, user_id=user_id, payload=first)
    db.commit()
    monzo_id = db.scalar(select(Account.id).where(Account.name == "Monzo"))
    assert monzo_id is not None

    # December is saved without Monzo — a different month's layout, not a resave of November's
    # own — and no entry or balance of Monzo's ever existed either way. Its row and name must
    # still survive, and November's own saved layout must still name it.
    december = month_payload(month="2026-12-01", revision=1)
    key = submit_and_apply(db, user_id, december)
    apply_month_save(db, message_id=key, user_id=user_id, payload=december)
    db.commit()

    assert db.get(Account, monzo_id) is not None
    nov = db.scalar(select(Month).where(Month.month == date(2026, 11, 1)))
    assert db.scalar(
        select(MonthAccount.id).where(
            MonthAccount.month_id == nov.id, MonthAccount.account_id == monzo_id
        )
    )


def test_removing_an_account_still_used_by_an_earlier_month_keeps_its_row(db) -> None:
    """An account with real history is never silently deleted, even once dropped from the
    layout — that would orphan the line or pot an earlier month still has pointing at it."""
    user_id = make_user(db)
    monzo_id = uuid.uuid4()
    first = month_payload()
    first["accounts"].append({"id": str(monzo_id), "name": "Monzo", "kind": "current"})
    first["entries"].append(
        {
            "kind": "expense",
            "key": "c_monzo_spend",
            "label": "Monzo spend",
            "amountPence": 500,
            "accountId": str(monzo_id),
            "isCustom": True,
        }
    )
    key = submit_and_apply(db, user_id, first)
    apply_month_save(db, message_id=key, user_id=user_id, payload=first)
    db.commit()

    # December drops Monzo from its own layout entirely.
    dec = month_payload(month="2026-12-01", revision=1)
    key = submit_and_apply(db, user_id, dec)
    apply_month_save(db, message_id=key, user_id=user_id, payload=dec)
    db.commit()

    assert db.get(Account, monzo_id) is not None  # November's history still needs it


def test_an_account_minted_twice_with_the_same_name_merges_instead_of_duplicating(db) -> None:
    """The reported bug: two accounts, created independently (e.g. two unsaved drafts/tabs) with
    distinct client-generated ids but the same name once trimmed and case-folded, must merge into
    one `Account`/`MonthAccount` row rather than ever reaching the database as two. The exact
    duplicate name case is already caught by `uq_accounts_user_name` (see
    `test_reusing_an_orphaned_accounts_name_for_a_different_account_fails_cleanly`); this is the
    gap it leaves — differing only by case or stray whitespace, which collides for nobody at the
    database level and nothing in the exact-name conflict check either."""
    user_id = make_user(db)
    monzo_id = uuid.uuid4()
    november = month_payload()
    november["accounts"].append({"id": str(monzo_id), "name": "Monzo", "kind": "current"})
    key = submit_and_apply(db, user_id, november)
    apply_month_save(db, message_id=key, user_id=user_id, payload=november)
    db.commit()

    # December, a second draft that never knew about November's Monzo, mints its own id for what
    # is, once folded, the very same account.
    other_monzo_id = uuid.uuid4()
    december = month_payload(month="2026-12-01", revision=1)
    december["accounts"].append({"id": str(other_monzo_id), "name": " monzo ", "kind": "savings"})
    key = submit_and_apply(db, user_id, december)
    apply_month_save(db, message_id=key, user_id=user_id, payload=december)
    db.commit()

    assert count(db, Account) == 3  # MAIN, CREDIT, and one merged Monzo — not four
    assert db.get(Account, other_monzo_id) is None  # no second row was ever created
    monzo = db.get(Account, monzo_id)
    assert monzo is not None
    assert (monzo.name, monzo.kind) == (" monzo ", "savings")  # December's save won the fields

    dec_row = db.scalar(select(Month).where(Month.month == date(2026, 12, 1)))
    dec_account = db.scalar(
        select(MonthAccount).where(
            MonthAccount.month_id == dec_row.id, MonthAccount.account_id == monzo_id
        )
    )
    assert dec_account is not None  # December's own layout points at the merged, surviving id


def _month_account_names(db, month_id) -> set[str]:
    return set(
        db.scalars(select(MonthAccount.name).where(MonthAccount.month_id == month_id))
    )


def test_deleting_an_account_reaches_every_later_month_including_ones_already_saved(db) -> None:
    """FIT-16 originally stopped a deletion at the next already-saved month, treating an account
    removal as `_carry_forward`'s business alone. The user has since confirmed the opposite is
    wanted, mirroring how `_shift_later_months`/`_seed_new_pots_into_later_months` already reach
    every later saved month, not just the next one: removing an account from one month's own
    layout must propagate forward through every month after it — saved or still a draft — and
    never touch an earlier one. November (N) saves with Monzo; December (N+1) carries it forward
    and is itself saved with it; January (N+2) is saved too, still with Monzo. December is then
    resaved without Monzo. November's own frozen layout must still show Monzo (deletion is
    forward-only), December's own save (which just dropped it) must not, and January — already
    saved, so the old `_carry_forward` early-return would have left it alone — must lose it too."""
    user_id = make_user(db)
    monzo_id = uuid.uuid4()
    november = month_payload()
    november["accounts"].append({"id": str(monzo_id), "name": "Monzo", "kind": "current"})
    key = submit_and_apply(db, user_id, november)
    apply_month_save(db, message_id=key, user_id=user_id, payload=november)
    db.commit()

    december = month_payload(month="2026-12-01", revision=1)
    december["accounts"].append({"id": str(monzo_id), "name": "Monzo", "kind": "current"})
    key = submit_and_apply(db, user_id, december)
    apply_month_save(db, message_id=key, user_id=user_id, payload=december)
    db.commit()

    # January exists as a draft (carried forward by December's save, Monzo included) and is here
    # explicitly saved too, so it is no longer just a draft `_carry_forward` could still rewrite.
    january = month_payload(month="2027-01-01", revision=1)
    january["accounts"].append({"id": str(monzo_id), "name": "Monzo", "kind": "current"})
    key = submit_and_apply(db, user_id, january)
    apply_month_save(db, message_id=key, user_id=user_id, payload=january)
    db.commit()

    # December is resaved without Monzo, at a bumped revision.
    december_without_monzo = month_payload(month="2026-12-01", revision=2)
    key = submit_and_apply(db, user_id, december_without_monzo)
    apply_month_save(db, message_id=key, user_id=user_id, payload=december_without_monzo)
    db.commit()

    nov_row = db.scalar(select(Month).where(Month.month == date(2026, 11, 1)))
    dec_row = db.scalar(select(Month).where(Month.month == date(2026, 12, 1)))
    jan_row = db.scalar(select(Month).where(Month.month == date(2027, 1, 1)))

    assert "Monzo" in _month_account_names(db, nov_row.id)  # November is never touched
    assert "Monzo" not in _month_account_names(db, dec_row.id)  # December's own save removed it
    assert jan_row.status == "saved"
    assert "Monzo" not in _month_account_names(db, jan_row.id)  # reaches an already-saved month


def test_removing_an_account_reaches_a_month_two_saves_ahead_but_never_an_earlier_one(db) -> None:
    """The same forward-only reach as `test_a_brand_new_account_pot_also_reaches_an_already_saved_
    later_month`, but for removing an account rather than adding a pot: January, two months ahead
    of the November save that drops Monzo and already saved itself, must lose it too, while
    October — saved before November, and never touched by anything after it — keeps it."""
    user_id = make_user(db)
    monzo_id = uuid.uuid4()

    october = month_payload(month="2026-10-01", revision=1)
    october["accounts"].append({"id": str(monzo_id), "name": "Monzo", "kind": "current"})
    key = submit_and_apply(db, user_id, october)
    apply_month_save(db, message_id=key, user_id=user_id, payload=october)
    db.commit()

    november = month_payload(month="2026-11-01", revision=1)
    november["accounts"].append({"id": str(monzo_id), "name": "Monzo", "kind": "current"})
    key = submit_and_apply(db, user_id, november)
    apply_month_save(db, message_id=key, user_id=user_id, payload=november)
    db.commit()

    december = month_payload(month="2026-12-01", revision=1)
    december["accounts"].append({"id": str(monzo_id), "name": "Monzo", "kind": "current"})
    key = submit_and_apply(db, user_id, december)
    apply_month_save(db, message_id=key, user_id=user_id, payload=december)
    db.commit()

    january = month_payload(month="2027-01-01", revision=1)
    january["accounts"].append({"id": str(monzo_id), "name": "Monzo", "kind": "current"})
    key = submit_and_apply(db, user_id, january)
    apply_month_save(db, message_id=key, user_id=user_id, payload=january)
    db.commit()

    # November is resaved, two months ahead of January, dropping Monzo.
    november_without_monzo = month_payload(month="2026-11-01", revision=2)
    key = submit_and_apply(db, user_id, november_without_monzo)
    apply_month_save(db, message_id=key, user_id=user_id, payload=november_without_monzo)
    db.commit()

    oct_row = db.scalar(select(Month).where(Month.month == date(2026, 10, 1)))
    dec_row = db.scalar(select(Month).where(Month.month == date(2026, 12, 1)))
    jan_row = db.scalar(select(Month).where(Month.month == date(2027, 1, 1)))

    assert "Monzo" in _month_account_names(db, oct_row.id)  # earlier month, never touched
    assert dec_row.status == "saved" and "Monzo" not in _month_account_names(db, dec_row.id)
    assert jan_row.status == "saved" and "Monzo" not in _month_account_names(db, jan_row.id)


def _auth(client) -> dict:
    token = client.post(
        "/api/auth/register", json={"email": "fit18@example.com", "password": "StrongPass123!"}
    ).json()["access_token"]
    return {"Authorization": f"Bearer {token}"}


def test_removing_an_account_cleans_up_a_later_months_own_use_of_it_and_stays_resavable(
    client,
) -> None:
    """FIT-18 reversed: `_remove_deleted_accounts_from_later_months` used to skip a later month
    whose own `MonthEntry`/`MonthBalance` still named the removed account, to avoid leaving it
    internally inconsistent — an entry pointing at an account absent from its own accounts list,
    which `MonthSavePayload`'s own `_check_integrity` rejects outright ("entry references an
    unknown account"), so the very next resave of that month would otherwise 422. The user has
    since asked for the opposite: the account should go from every later month regardless, the
    same reach the frontend's own "delete account" button already has for the month being
    directly edited (`removeAccount` in `month-workspace.component.ts`) — so that later month's
    own usage of the account is cleaned up instead of being spared. The invariant this guarded —
    no month ever left referencing an account missing from its own layout — still holds; it is
    satisfied by cleanup now, not preservation, so the later month stays resavable."""
    headers = _auth(client)
    pot_id = str(uuid.uuid4())

    def pot_expense(key: str, pence: int) -> dict:
        return {
            "kind": "expense",
            "key": key,
            "label": "Pot spend",
            "amountPence": pence,
            "accountId": pot_id,
            "isCustom": True,
        }

    november = month_payload()
    november["accounts"].append({"id": pot_id, "name": "Pot", "kind": "savings"})
    assert (
        client.post(
            "/api/months/2026-11/save",
            json=november,
            headers={**headers, "Idempotency-Key": str(uuid.uuid4())},
        ).status_code
        == 202
    )

    # December: its own save, with its own custom expense on the pot account and its own
    # deposit/balance for it too.
    december = month_payload(month="2026-12-01", revision=1)
    december["accounts"].append({"id": pot_id, "name": "Pot", "kind": "savings"})
    december["entries"].append(pot_expense("pot_spend_dec", 700))
    december["entries"].append(
        {
            "kind": "deposit",
            "key": "pot_deposit_dec",
            "label": "Pot deposit",
            "amountPence": 300,
            "accountId": pot_id,
            "isCustom": True,
        }
    )
    december["balances"].append(
        {"key": deposit_balance_key(pot_id), "label": "Pot total", "basePence": 1000}
    )
    assert (
        client.post(
            "/api/months/2026-12/save",
            json=december,
            headers={**headers, "Idempotency-Key": str(uuid.uuid4())},
        ).status_code
        == 202
    )

    # January: its own save, the pot account still in its layout but no line of its own naming it
    # — the ordinary "cosmetic only" case this forward reach already handled before the fix.
    january = month_payload(month="2027-01-01", revision=1)
    january["accounts"].append({"id": pot_id, "name": "Pot", "kind": "savings"})
    assert (
        client.post(
            "/api/months/2027-01/save",
            json=january,
            headers={**headers, "Idempotency-Key": str(uuid.uuid4())},
        ).status_code
        == 202
    )

    # November is resaved, dropping the pot account from its own layout.
    november_without_pot = month_payload(revision=2)
    assert (
        client.post(
            "/api/months/2026-11/save",
            json=november_without_pot,
            headers={**headers, "Idempotency-Key": str(uuid.uuid4())},
        ).status_code
        == 202
    )

    december_now = client.get("/api/months/2026-12", headers=headers).json()
    dec_ids = {a["id"] for a in december_now["accounts"]}
    dec_entry_keys = {e["key"] for e in december_now["entries"]}
    dec_balance_keys = {b["key"] for b in december_now["balances"]}
    jan_ids = {a["id"] for a in client.get("/api/months/2027-01", headers=headers).json()["accounts"]}

    assert pot_id not in dec_ids  # cleaned up now, not spared
    assert "pot_spend_dec" not in dec_entry_keys  # the custom expense on it is gone
    assert "pot_deposit_dec" not in dec_entry_keys  # so is the deposit line on it
    assert deposit_balance_key(pot_id) not in dec_balance_keys  # and its own pot
    assert pot_id not in jan_ids  # unchanged either way: January never referenced it

    # December's totals are recomputed from what remains, not just zeroed: back to the shared
    # fixture's own baseline now that the 700-pence pot expense is gone.
    assert december_now["totals"]["outgoingPence"] == 183000
    assert december_now["totals"]["remainingPence"] == 117000

    # The actual regression: December must still be resavable, unchanged, without a 422. Only
    # `basePence`/`baseIsManual`/`annualRateBp` are a balance's own input; `deltaPence`/
    # `finalPence` are server-computed and not accepted back on the wire (see `BalanceIn`).
    resave = client.post(
        "/api/months/2026-12/save",
        json={
            "month": "2026-12-01",
            "revision": december_now["revision"] + 1,
            "schemaVersion": 1,
            "accounts": december_now["accounts"],
            "entries": december_now["entries"],
            "balances": [
                {
                    "key": b["key"],
                    "label": b["label"],
                    "basePence": b["basePence"],
                    "baseIsManual": b["baseIsManual"],
                    "annualRateBp": b["annualRateBp"],
                }
                for b in december_now["balances"]
            ],
        },
        headers={**headers, "Idempotency-Key": str(uuid.uuid4())},
    )
    assert resave.status_code == 202, resave.text
    command_id = resave.json()["commandId"]
    assert client.get(f"/api/commands/{command_id}", headers=headers).json()["status"] == "succeeded"


def test_removing_an_account_reassigns_a_built_in_entry_in_a_later_month_to_its_fallback(
    db,
) -> None:
    """A non-custom (built-in) or income line on the removed account is not deleted like a custom
    expense or a transfer — it moves to that later month's own fallback account, the remaining
    account with the lowest `position`, mirroring exactly what the frontend's own `removeAccount`
    already does for the month being directly edited."""
    user_id = make_user(db)
    monzo_id = uuid.uuid4()

    november = month_payload()
    november["accounts"].append({"id": str(monzo_id), "name": "Monzo", "kind": "current"})
    key = submit_and_apply(db, user_id, november)
    apply_month_save(db, message_id=key, user_id=user_id, payload=november)
    db.commit()

    december = month_payload(month="2026-12-01", revision=1)
    december["accounts"][0]["position"] = 0  # MAIN
    december["accounts"][1]["position"] = 1  # CREDIT
    december["accounts"].append(
        {"id": str(monzo_id), "name": "Monzo", "kind": "current", "position": 2}
    )
    december["entries"].append(
        {
            "kind": "income",
            "key": "monzo_income",
            "label": "Side income",
            "amountPence": 4000,
            "accountId": str(monzo_id),
        }
    )
    key = submit_and_apply(db, user_id, december)
    apply_month_save(db, message_id=key, user_id=user_id, payload=december)
    db.commit()

    # November is resaved, dropping Monzo from its own layout.
    november_without_monzo = month_payload(revision=2)
    key = submit_and_apply(db, user_id, november_without_monzo)
    apply_month_save(db, message_id=key, user_id=user_id, payload=november_without_monzo)
    db.commit()

    dec_row = db.scalar(select(Month).where(Month.month == date(2026, 12, 1)))
    moved = db.scalar(
        select(MonthEntry).where(
            MonthEntry.month_id == dec_row.id, MonthEntry.key == "monzo_income"
        )
    )
    assert moved is not None  # the line survives...
    assert moved.account_id == MAIN  # ...moved to December's own lowest-position account
    assert "Monzo" not in _month_account_names(db, dec_row.id)


def test_removing_an_account_cascades_a_changed_balance_past_the_month_it_cleaned_up(db) -> None:
    """December's own custom expense on Monzo also paid the credit card down; once November drops
    Monzo and December's own copy of that expense goes with it, December's own CREDIT_POT pays
    down less than before — and that change must reach January too, exactly the way an ordinary
    resave's own balance change already does via `_shift_later_months`, not stop at December."""
    user_id = make_user(db)
    monzo_id = uuid.uuid4()

    november = month_payload()
    november["accounts"].append({"id": str(monzo_id), "name": "Monzo", "kind": "current"})
    key = submit_and_apply(db, user_id, november)
    apply_month_save(db, message_id=key, user_id=user_id, payload=november)
    db.commit()

    december = month_payload(month="2026-12-01", revision=1)
    december["accounts"].append({"id": str(monzo_id), "name": "Monzo", "kind": "current"})
    december["entries"].append(
        _expense(
            "pot_pay_from_monzo", "Extra card payment", 400, monzo_id,
            meta={"countsToward": CREDIT_POT},
        )
    )
    key = submit_and_apply(db, user_id, december)
    apply_month_save(db, message_id=key, user_id=user_id, payload=december)
    db.commit()

    dec_row = db.scalar(select(Month).where(Month.month == date(2026, 12, 1)))
    dec_credit_before = db.get(MonthBalance, (dec_row.id, CREDIT_POT))
    assert dec_credit_before.final_pence == 59600  # 90,000 base less 30,400 paid off this month

    january = month_payload(month="2027-01-01", revision=1)
    # Saved with the starting balance December actually left it at, the same way the app sends
    # whatever a draft carried rather than the fixture's own unrelated default.
    january["balances"][2]["basePence"] = 59600
    key = submit_and_apply(db, user_id, january)
    apply_month_save(db, message_id=key, user_id=user_id, payload=january)
    db.commit()
    jan_row = db.scalar(select(Month).where(Month.month == date(2027, 1, 1)))
    jan_credit_before = db.get(MonthBalance, (jan_row.id, CREDIT_POT))
    assert jan_credit_before.base_pence == 59600  # carried from December's own total

    # November is resaved, dropping Monzo; December's own copy of the Monzo expense goes with it.
    november_without_monzo = month_payload(revision=2)
    key = submit_and_apply(db, user_id, november_without_monzo)
    apply_month_save(db, message_id=key, user_id=user_id, payload=november_without_monzo)
    db.commit()

    dec_credit = db.get(MonthBalance, (dec_row.id, CREDIT_POT))
    assert dec_credit.final_pence == 60000  # 400 less paid off, now that the line is gone

    jan_credit = db.get(MonthBalance, (jan_row.id, CREDIT_POT))
    assert (jan_credit.base_pence, jan_credit.final_pence) == (60000, 30000)  # shifted by +400


def test_removing_an_account_nulls_a_transfer_entrys_funding_source_in_a_later_month(db) -> None:
    """A transfer line elsewhere that named the removed account as its funding source has nothing
    left to point at — the same thing `removeAccount` already does on the frontend
    (`e.sourceAccountId = null`) for the month being directly edited, done here for a later
    month's own copy of such a line."""
    user_id = make_user(db)
    monzo_id = uuid.uuid4()

    november = month_payload()
    november["accounts"].append({"id": str(monzo_id), "name": "Monzo", "kind": "current"})
    key = submit_and_apply(db, user_id, november)
    apply_month_save(db, message_id=key, user_id=user_id, payload=november)
    db.commit()

    december = month_payload(month="2026-12-01", revision=1)
    december["accounts"].append({"id": str(monzo_id), "name": "Monzo", "kind": "current"})
    december["entries"].append(_deposit("funded_from_monzo", CREDIT, monzo_id, 500))
    key = submit_and_apply(db, user_id, december)
    apply_month_save(db, message_id=key, user_id=user_id, payload=december)
    db.commit()

    # November is resaved, dropping Monzo from its own layout.
    november_without_monzo = month_payload(revision=2)
    key = submit_and_apply(db, user_id, november_without_monzo)
    apply_month_save(db, message_id=key, user_id=user_id, payload=november_without_monzo)
    db.commit()

    dec_row = db.scalar(select(Month).where(Month.month == date(2026, 12, 1)))
    entry = db.scalar(
        select(MonthEntry).where(
            MonthEntry.month_id == dec_row.id, MonthEntry.key == "funded_from_monzo"
        )
    )
    assert entry is not None  # the line itself survives...
    assert entry.source_account_id is None  # ...but its funding source is gone


def test_removing_an_account_cleans_up_a_later_months_orphan_even_without_its_own_month_account_row(
    db,
) -> None:
    """Regression: `_remove_deleted_accounts_from_later_months` used to decide a later month had
    "nothing of its own to clean up" purely from the absence of a `MonthAccount` row for the
    removed account there — but `_seed_new_pots_into_later_months` can leave a later month with
    this account's carrier `MonthEntry`/`deposits_<account>` `MonthBalance` without ever adding the
    matching `MonthAccount` row for it (observed live: `position: 10000`, `amount_pence: 0` carrier
    entries for accounts missing their own `MonthAccount` row). That left the orphan behind, and
    the next resave of that month 422'd ("entry references an unknown account") since
    `MonthSavePayload._check_integrity` rejects any entry naming an account absent from the same
    payload's own accounts list. This builds that exact inconsistent shape directly against the
    test DB (bypassing the normal save flow, since the save flow itself no longer produces it) and
    asserts a later removal cleans it up and leaves the month resavable."""
    user_id = make_user(db)
    pot_id = uuid.uuid4()
    pot_key = deposit_balance_key(pot_id)

    # November: the pot account funded from MAIN, same shape `_seed_new_pots_into_later_months`
    # seeds forward.
    november = month_payload()
    november["accounts"].append({"id": str(pot_id), "name": "Pot", "kind": "savings"})
    november["entries"].append(
        {
            "kind": "transfer",
            "key": "transfer_" + pot_id.hex,
            "label": "Deposit",
            "amountPence": 30000,
            "accountId": str(pot_id),
            "isCustom": False,
            "meta": {"countsToward": pot_key},
        }
    )
    november["balances"].append({"key": pot_key, "label": "Pot", "basePence": 0})
    key = submit_and_apply(db, user_id, november)
    apply_month_save(db, message_id=key, user_id=user_id, payload=november)
    db.commit()

    # December: saved with no knowledge of the pot account at all.
    december = month_payload(month="2026-12-01", revision=1)
    key = submit_and_apply(db, user_id, december)
    apply_month_save(db, message_id=key, user_id=user_id, payload=december)
    db.commit()

    # Directly build the inconsistent state the diagnostic found live: December gets the pot's
    # carrier entry and its own balance, but no `MonthAccount` row for it.
    dec_row = db.scalar(select(Month).where(Month.month == date(2026, 12, 1)))
    orphan_entry = MonthEntry(
        month_id=dec_row.id,
        kind="transfer",
        key="transfer_" + pot_id.hex,
        label="Deposit",
        is_custom=False,
        amount_pence=0,
        account_id=pot_id,
        position=10_000,
        meta={"countsToward": pot_key},
        source_account_id=MAIN,
    )
    orphan_balance = MonthBalance(
        month_id=dec_row.id, key=pot_key, label="Pot", base_pence=30000, final_pence=30000
    )
    db.add_all([orphan_entry, orphan_balance])
    db.commit()

    assert db.scalar(
        select(MonthEntry).where(
            MonthEntry.month_id == dec_row.id, MonthEntry.key == "transfer_" + pot_id.hex
        )
    )
    assert db.get(MonthBalance, (dec_row.id, pot_key)) is not None
    assert not any(
        a.account_id == pot_id
        for a in db.scalars(select(MonthAccount).where(MonthAccount.month_id == dec_row.id))
    )  # the exact inconsistent shape: entry + balance, but no MonthAccount row

    # November is resaved, dropping the pot account from its own layout.
    november_without_pot = month_payload(revision=2)
    key = submit_and_apply(db, user_id, november_without_pot)
    apply_month_save(db, message_id=key, user_id=user_id, payload=november_without_pot)
    db.commit()

    assert (
        db.scalar(
            select(MonthEntry).where(
                MonthEntry.month_id == dec_row.id, MonthEntry.key == "transfer_" + pot_id.hex
            )
        )
        is None
    )
    assert db.get(MonthBalance, (dec_row.id, pot_key)) is None

    # December must now be resavable without the 422 `_check_integrity` used to raise.
    december_entries = list(db.scalars(select(MonthEntry).where(MonthEntry.month_id == dec_row.id)))
    december_accounts = list(
        db.scalars(select(MonthAccount).where(MonthAccount.month_id == dec_row.id))
    )
    december_balances = list(
        db.scalars(select(MonthBalance).where(MonthBalance.month_id == dec_row.id))
    )
    resave_payload = {
        "month": "2026-12-01",
        "revision": dec_row.revision + 1,
        "schemaVersion": 1,
        "accounts": [
            {"id": str(a.account_id), "name": a.name, "kind": a.kind, "position": a.position}
            for a in december_accounts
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
                "sourceAccountId": str(e.source_account_id) if e.source_account_id else None,
            }
            for e in december_entries
        ],
        "balances": [
            {
                "key": b.key,
                "label": b.label,
                "basePence": b.base_pence,
                "baseIsManual": b.base_is_manual,
                "annualRateBp": b.annual_rate_bp,
            }
            for b in december_balances
        ],
    }
    resave_key = submit_and_apply(db, user_id, resave_payload)
    assert db.get(Command, resave_key).status == "succeeded"


def test_reusing_an_orphaned_accounts_name_for_a_different_account_fails_cleanly(db) -> None:
    """The production bug: an account kept alive by an earlier month's history (see the test
    above) is invisible in every current layout, but its name is still permanently taken — nothing
    is allowed to delete or rename that row out from under real history. A later save that hands a
    *different* account that same name must fail with a clear domain error instead of crashing on
    Postgres's own `uq_accounts_user_name` violation mid-flush, which left the job's whole Service
    Bus session stuck replaying the same crash forever."""
    user_id = make_user(db)
    monzo_id = uuid.uuid4()
    first = month_payload()
    first["accounts"].append({"id": str(monzo_id), "name": "Monzo", "kind": "current"})
    first["entries"].append(
        {
            "kind": "expense",
            "key": "c_monzo_spend",
            "label": "Monzo spend",
            "amountPence": 500,
            "accountId": str(monzo_id),
            "isCustom": True,
        }
    )
    key = submit_and_apply(db, user_id, first)
    apply_month_save(db, message_id=key, user_id=user_id, payload=first)
    db.commit()

    # December drops Monzo from its own layout; November's history keeps its row (and name) alive.
    dec = month_payload(month="2026-12-01", revision=1)
    key = submit_and_apply(db, user_id, dec)
    apply_month_save(db, message_id=key, user_id=user_id, payload=dec)
    db.commit()
    assert db.get(Account, monzo_id) is not None

    # January opens a brand new, unrelated account that happens to reuse the same name.
    new_monzo_id = uuid.uuid4()
    jan = month_payload(month="2027-01-01", revision=1)
    jan["accounts"].append({"id": str(new_monzo_id), "name": "Monzo", "kind": "savings"})
    key = submit_and_apply(db, user_id, jan)
    with pytest.raises(AccountNameConflictError):
        apply_month_save(db, message_id=key, user_id=user_id, payload=jan)


def test_submit_fails_the_command_on_an_account_name_conflict_without_leaving_it_pending(
    db,
) -> None:
    """The other half of the same bug: `IntegrityError` (or, before this fix, the
    `AccountNameConflictError` that now replaces it) was not among the exceptions
    `submit_month_save` caught, so it could propagate past the request entirely and the
    `Command` row would never be marked failed — the frontend's poll would never resolve. Any
    exception apart from a transient `OperationalError` must now resolve the command "failed"
    within the same request, synchronous now that there is no job to dead-letter to."""
    user_id = make_user(db)
    monzo_id = uuid.uuid4()
    first = month_payload()
    first["accounts"].append({"id": str(monzo_id), "name": "Monzo", "kind": "current"})
    first["entries"].append(
        {
            "kind": "expense",
            "key": "c_monzo_spend",
            "label": "Monzo spend",
            "amountPence": 500,
            "accountId": str(monzo_id),
            "isCustom": True,
        }
    )
    submit_and_apply(db, user_id, first)

    dec = month_payload(month="2026-12-01", revision=1)
    submit_and_apply(db, user_id, dec)

    new_monzo_id = uuid.uuid4()
    jan = month_payload(month="2027-01-01", revision=1)
    jan["accounts"].append({"id": str(new_monzo_id), "name": "Monzo", "kind": "savings"})
    conflict_key = uuid.uuid4()

    command = submit_month_save(
        db, user_id=user_id, idempotency_key=conflict_key, payload=MonthSavePayload.model_validate(jan)
    )
    db.commit()

    assert command.status == "failed"
    assert command.error == "AccountNameConflictError"
    assert db.scalar(select(Account).where(Account.id == new_monzo_id)) is None


def test_resaving_the_same_month_with_a_different_account_sharing_the_old_name_does_not_conflict(
    db,
) -> None:
    """The reported bug: re-saving the *same* month after its own account layout changed entirely
    (e.g. the app's "Reset month" wipes it down to one fresh default account, then "Copy previous
    month" swaps in a different, real account that happens to share that default name) wrongly
    raised `AccountNameConflictError`. The old account's own `MonthAccount` row for this very
    month was still in the database at the point `_upsert_accounts` ran — it is only deleted
    later in this same `apply_month_save` call — so it looked like "real history" keeping that
    name alive, when it was really just the stale snapshot this save is itself replacing.
    """
    user_id = make_user(db)
    account_a = uuid.uuid4()
    first = {
        "month": "2026-11-01",
        "revision": 1,
        "schemaVersion": 1,
        "accounts": [{"id": str(account_a), "name": "Main account", "kind": "current"}],
        "entries": [],
        "balances": [],
    }
    key = submit_and_apply(db, user_id, first)
    assert db.get(Command, key).status == "succeeded"
    assert db.get(Account, account_a) is not None

    # December is saved for real, with an unrelated account of its own, so `_carry_forward`'s
    # "a next month already saved is never rewritten" guard leaves it untouched by November's own
    # layout — otherwise December's own *draft* would still be carrying account A forward (an
    # unrelated, pre-existing behaviour this test is not about), and its `MonthAccount` row there
    # would keep account A "used" regardless of the fix below.
    other_account = uuid.uuid4()
    december = {
        "month": "2026-12-01",
        "revision": 1,
        "schemaVersion": 1,
        "accounts": [{"id": str(other_account), "name": "Other account", "kind": "current"}],
        "entries": [],
        "balances": [],
    }
    submit_and_apply(db, user_id, december)

    account_b = uuid.uuid4()
    second = {
        "month": "2026-11-01",
        "revision": 2,
        "schemaVersion": 1,
        "accounts": [{"id": str(account_b), "name": "Main account", "kind": "current"}],
        "entries": [],
        "balances": [],
    }
    key2 = submit_and_apply(db, user_id, second)

    assert db.get(Command, key2).status == "succeeded"
    # Account A is genuinely unreferenced now — nothing else in the database points at it any
    # more — so it is deleted for good, and its name is free for account B to hold.
    assert db.get(Account, account_a) is None
    assert db.get(Account, account_b) is not None
    assert db.get(Account, account_b).name == "Main account"


def test_removing_an_account_a_custom_field_still_defaults_to_does_not_crash_a_later_save(
    db,
) -> None:
    """The reported bug: once every month's own entry for an account is gone, a later, unrelated
    month's save deleted that account outright — even though its archived custom field still
    named it as `default_account_id`, a real foreign key. That raised an IntegrityError that
    permanently jammed the outbox (see `_delete_unreferenced_accounts`), not just this one save."""
    user_id = make_user(db)
    monzo_id = uuid.uuid4()
    first = month_payload()
    first["accounts"].append({"id": str(monzo_id), "name": "Monzo", "kind": "current"})
    first["entries"].append(
        {
            "kind": "expense",
            "key": "c_monzo_spend",
            "label": "Monzo spend",
            "amountPence": 500,
            "accountId": str(monzo_id),
            "isCustom": True,
        }
    )
    key = submit_and_apply(db, user_id, first)
    apply_month_save(db, message_id=key, user_id=user_id, payload=first)
    db.commit()

    # November itself drops Monzo and its entry. The field survives, archived, still naming
    # Monzo as its default account — Monzo's row survives too, since this same save's own
    # about-to-be-replaced November entry still counts as "used" at the point it is checked.
    without_monzo = month_payload(revision=2)
    key = submit_and_apply(db, user_id, without_monzo)
    apply_month_save(db, message_id=key, user_id=user_id, payload=without_monzo)
    db.commit()

    # December is a different, unrelated month: nothing left anywhere references Monzo except
    # the archived field's default_account_id. Saving it must not crash.
    dec = month_payload(month="2026-12-01", revision=1)
    key = submit_and_apply(db, user_id, dec)
    apply_month_save(db, message_id=key, user_id=user_id, payload=dec)
    db.commit()

    assert db.get(Account, monzo_id) is not None
    field = db.scalar(select(UserField).where(UserField.key == "c_monzo_spend"))
    assert field is not None and field.archived and field.default_account_id == monzo_id


def _deposit(key: str, account: uuid.UUID, source: uuid.UUID, pence: int = 0) -> dict:
    return {
        "kind": "transfer",
        "key": key,
        "label": "Deposit",
        "amountPence": pence,
        "accountId": str(account),
        "sourceAccountId": str(source),
    }


@pytest.mark.parametrize(
    "source",
    [
        CREDIT,  # funds itself
        uuid.uuid4(),  # unknown source
    ],
)
def test_invalid_funding_is_rejected(source) -> None:
    payload = month_payload()
    payload["entries"].append(_deposit("transfer_credit", CREDIT, source))
    with pytest.raises(ValidationError):
        MonthSavePayload.model_validate(payload)


def test_funding_in_a_loop_is_rejected() -> None:
    """Two accounts funding each other: neither transfer can be worked out without the other."""
    payload = month_payload()
    payload["entries"].append(_deposit("transfer_main", MAIN, CREDIT))
    payload["entries"].append(_deposit("transfer_credit", CREDIT, MAIN))
    with pytest.raises(ValidationError):
        MonthSavePayload.model_validate(payload)


def test_chained_funding_is_accepted(db) -> None:
    """A current account tops the card up, and the card tops a savings pot up: a chain is fine."""
    user_id = make_user(db)
    pot = uuid.uuid4()
    payload = month_payload()
    payload["accounts"].append({"id": str(pot), "name": "Trading 212", "kind": "savings"})
    payload["entries"].append(_deposit("transfer_credit", CREDIT, MAIN))
    payload["entries"].append(_deposit("transfer_pot", pot, CREDIT))

    key = submit_and_apply(db, user_id, payload)
    apply_month_save(db, message_id=key, user_id=user_id, payload=payload)
    db.commit()

    assert db.scalar(select(MonthEntry).where(MonthEntry.key == "transfer_credit")).source_account_id == MAIN
    assert db.scalar(select(MonthEntry).where(MonthEntry.key == "transfer_pot")).source_account_id == CREDIT


def _with_money_in(
    payload: dict,
    pot: uuid.UUID,
    pence: int = 20000,
    *,
    base: int = 0,
    kind: str = "savings",
) -> dict:
    """Add an account that splits the month's 20,000 Savings expense into a named pot.

    The account's own total comes with it, as the app sends it: the figure it carried in, which
    the money-in line then builds on. `kind` is the account's type — savings and investments both
    take money-in lines, and nothing here reads the kind, which is what the tests below pin down.
    """
    payload["accounts"].append({"id": str(pot), "name": "Trading 212", "kind": kind})
    payload["entries"].append(
        {
            "kind": "deposit",
            "key": "c_house",
            "label": "House",
            "amountPence": pence,
            "accountId": str(pot),
            "isCustom": True,
        }
    )
    payload["balances"].append(
        {
            "key": deposit_balance_key(pot),
            "label": "Trading 212",
            "basePence": base,
        }
    )
    return payload


def test_money_in_is_saved_and_changes_no_month_total(db) -> None:
    """A deposit is stored as its own kind. It splits what the Savings expense already moved, so
    the month's figures are the ones the fixture has without it."""
    user_id = make_user(db)
    pot = uuid.uuid4()
    payload = _with_money_in(month_payload(), pot)

    key = submit_and_apply(db, user_id, payload)
    apply_month_save(db, message_id=key, user_id=user_id, payload=payload)
    db.commit()

    line = db.scalar(select(MonthEntry).where(MonthEntry.key == "c_house"))
    assert line is not None and (line.kind, line.amount_pence) == ("deposit", 20000)
    month = db.scalar(select(Month).where(Month.status == "saved"))
    assert (month.total_outgoing_pence, month.remaining_pence) == (183000, 117000)
    # Savings is 50,000 carried in plus the 20,000 expense, and not the split on top of it.
    savings = db.get(MonthBalance, (month.id, SAVINGS_POT))
    assert savings is not None and savings.final_pence == 70000


def test_money_in_builds_up_the_accounts_own_total(db) -> None:
    """The account's total takes the split and nothing else: 30,000 carried in plus 20,000 in."""
    user_id = make_user(db)
    pot = uuid.uuid4()
    payload = _with_money_in(month_payload(), pot, base=30000)
    key = submit_and_apply(db, user_id, payload)
    apply_month_save(db, message_id=key, user_id=user_id, payload=payload)
    db.commit()

    month = db.scalar(select(Month).where(Month.status == "saved"))
    total = db.get(MonthBalance, (month.id, deposit_balance_key(pot)))
    assert total is not None
    assert (total.base_pence, total.delta_pence, total.final_pence) == (30000, 20000, 50000)


def test_the_account_total_carries_into_next_month_but_the_amount_does_not(db) -> None:
    """The total carries, so the saving accumulates; the amount does not, or it would be counted
    into next month's total as well as this one's."""
    user_id = make_user(db)
    pot = uuid.uuid4()
    payload = _with_money_in(month_payload(), pot, base=30000)
    key = submit_and_apply(db, user_id, payload)
    apply_month_save(db, message_id=key, user_id=user_id, payload=payload)
    db.commit()

    draft = db.scalar(select(Month).where(Month.status == "draft"))
    carried = db.scalar(
        select(MonthEntry).where(MonthEntry.month_id == draft.id, MonthEntry.key == "c_house")
    )
    # The line comes across so next month can be split the same way, with the amount cleared.
    assert carried is not None and carried.amount_pence == 0
    assert db.get(MonthBalance, (draft.id, SAVINGS_POT)).base_pence == 70000
    total = db.get(MonthBalance, (draft.id, deposit_balance_key(pot)))
    assert total is not None and (total.base_pence, total.final_pence) == (50000, 50000)


def test_a_second_month_adds_to_the_total_the_first_one_left(db) -> None:
    """November leaves 50,000 in the account; December's own 5,000 takes it to 55,000."""
    user_id = make_user(db)
    pot = uuid.uuid4()
    november = _with_money_in(month_payload(), pot, base=30000)
    key = submit_and_apply(db, user_id, november)
    apply_month_save(db, message_id=key, user_id=user_id, payload=november)
    db.commit()

    december = _with_money_in(month_payload(month="2026-12-01"), pot, 5000, base=50000)
    key = submit_and_apply(db, user_id, december)
    apply_month_save(db, message_id=key, user_id=user_id, payload=december)
    db.commit()

    saved = db.scalar(select(Month).where(Month.month == date(2026, 12, 1)))
    total = db.get(MonthBalance, (saved.id, deposit_balance_key(pot)))
    assert total is not None and total.final_pence == 55000


def test_money_in_on_an_investments_account_is_saved_and_carries_forward(db) -> None:
    """An investments account takes money-in lines and carries its own total, exactly as a savings
    account does: nothing on this side reads the account's kind."""
    user_id = make_user(db)
    pot = uuid.uuid4()
    payload = _with_money_in(month_payload(), pot, base=30000, kind="investments")
    key = submit_and_apply(db, user_id, payload)
    apply_month_save(db, message_id=key, user_id=user_id, payload=payload)
    db.commit()

    assert db.get(Account, pot).kind == "investments"
    month = db.scalar(select(Month).where(Month.status == "saved"))
    # The month's own figures are untouched: the Investing money was already counted on its way out.
    assert (month.total_outgoing_pence, month.remaining_pence) == (183000, 117000)
    total = db.get(MonthBalance, (month.id, deposit_balance_key(pot)))
    assert total is not None
    assert (total.base_pence, total.delta_pence, total.final_pence) == (30000, 20000, 50000)
    # And it propagates: next month's draft starts where this one finished.
    draft = db.scalar(select(Month).where(Month.status == "draft"))
    carried = db.get(MonthBalance, (draft.id, deposit_balance_key(pot)))
    assert carried is not None and carried.base_pence == 50000


def test_changing_an_account_to_investments_keeps_the_total_it_already_holds(db) -> None:
    """A kind is just a label on the account. The total is keyed by account id, so switching a
    savings account to investments goes on from the figure it already holds."""
    user_id = make_user(db)
    pot = uuid.uuid4()
    november = _with_money_in(month_payload(), pot, base=30000)
    key = submit_and_apply(db, user_id, november)
    apply_month_save(db, message_id=key, user_id=user_id, payload=november)
    db.commit()

    december = _with_money_in(
        month_payload(month="2026-12-01"), pot, 5000, base=50000, kind="investments"
    )
    key = submit_and_apply(db, user_id, december)
    apply_month_save(db, message_id=key, user_id=user_id, payload=december)
    db.commit()

    assert db.get(Account, pot).kind == "investments"
    saved = db.scalar(select(Month).where(Month.month == date(2026, 12, 1)))
    total = db.get(MonthBalance, (saved.id, deposit_balance_key(pot)))
    assert total is not None and total.final_pence == 55000


def test_an_account_total_naming_no_account_of_this_month_is_rejected(db) -> None:
    payload = month_payload()
    payload["balances"].append(
        {"key": deposit_balance_key(uuid.uuid4()), "label": "Gone", "basePence": 1000}
    )
    with pytest.raises(ValidationError, match="unknown account"):
        MonthSavePayload.model_validate(payload)


def _save(
    db,
    user_id,
    month,
    revision,
    *,
    savings,
    base,
    tax=8000,
    tax_base=10000,
    card=30000,
    card_base=90000,
):
    """Save one month with explicit starting balances (as the app does when carrying forward)."""
    payload = month_payload(month=month, revision=revision)
    for entry in payload["entries"]:
        if entry["key"] == "savings":
            entry["amountPence"] = savings
        elif entry["key"] == "tax":
            entry["amountPence"] = tax
        elif entry["key"] == "credit_card":
            entry["amountPence"] = card
    payload["balances"][0]["basePence"] = base
    payload["balances"][1]["basePence"] = tax_base
    payload["balances"][2]["basePence"] = card_base
    key = submit_and_apply(db, user_id, payload)
    apply_month_save(db, message_id=key, user_id=user_id, payload=payload)
    db.commit()


def _balance(db, month_iso, key):
    row = db.scalar(select(Month).where(Month.month == date.fromisoformat(month_iso)))
    return db.get(MonthBalance, (row.id, key))


def test_editing_an_earlier_saved_month_shifts_later_saved_months_and_the_draft(db) -> None:
    user_id = make_user(db)
    _save(db, user_id, "2026-11-01", 1, savings=20000, base=50000)  # final 70,000
    _save(db, user_id, "2026-12-01", 1, savings=17000, base=70000)  # final 87,000
    _save(db, user_id, "2027-01-01", 1, savings=10000, base=87000)  # final 97,000

    assert _balance(db, "2027-01-01", SAVINGS_POT).base_pence == 87000

    # December is edited afterwards: savings 17,000 -> 20,000, so its total goes 87,000 -> 90,000
    _save(db, user_id, "2026-12-01", 2, savings=20000, base=70000)

    jan = _balance(db, "2027-01-01", SAVINGS_POT)
    assert (jan.base_pence, jan.delta_pence, jan.final_pence) == (90000, 10000, 100000)
    feb = _balance(db, "2027-02-01", SAVINGS_POT)  # the draft after January
    assert (feb.base_pence, feb.final_pence) == (100000, 100000)
    # nothing else about January was rewritten
    jan_month = db.scalar(select(Month).where(Month.month == date(2027, 1, 1)))
    assert jan_month.revision == 1
    assert (
        db.scalar(
            select(MonthEntry.amount_pence).where(
                MonthEntry.month_id == jan_month.id, MonthEntry.key == "savings"
            )
        )
        == 10000
    )


def test_shift_keeps_a_hand_edited_starting_balance_and_handles_the_card(db) -> None:
    user_id = make_user(db)
    _save(db, user_id, "2026-11-01", 1, savings=20000, base=50000, card=30000, card_base=90000)
    # January's savings start was set by hand to 123,456 (not simply December's total)
    _save(db, user_id, "2026-12-01", 1, savings=20000, base=70000, card=30000, card_base=60000)
    _save(db, user_id, "2027-01-01", 1, savings=0, base=123456, card=0, card_base=30000)

    # Nov changes: savings +5,000 and the card payment +10,000 (so the card total is 10,000 lower)
    _save(db, user_id, "2026-11-01", 2, savings=25000, base=50000, card=40000, card_base=90000)

    jan_savings = _balance(db, "2027-01-01", SAVINGS_POT)
    assert jan_savings.base_pence == 123456 + 5000  # hand-set figure kept, shifted by the change
    jan_card = _balance(db, "2027-01-01", CREDIT_POT)
    assert jan_card.base_pence == 30000 - 10000  # a reducing balance shifts the other way


def test_first_save_of_a_month_does_not_shift_anything(db) -> None:
    user_id = make_user(db)
    _save(db, user_id, "2026-11-01", 1, savings=20000, base=50000)
    draft_before = _balance(db, "2026-12-01", SAVINGS_POT).base_pence
    assert draft_before == 70000
    _save(db, user_id, "2026-12-01", 1, savings=20000, base=70000)  # first time December is saved
    assert _balance(db, "2027-01-01", SAVINGS_POT).base_pence == 90000  # plain carry-forward only


def test_resaving_without_a_change_shifts_nothing(db) -> None:
    user_id = make_user(db)
    _save(db, user_id, "2026-11-01", 1, savings=20000, base=50000)
    _save(db, user_id, "2026-12-01", 1, savings=20000, base=70000)
    _save(db, user_id, "2026-11-01", 2, savings=20000, base=50000)
    assert _balance(db, "2026-12-01", SAVINGS_POT).base_pence == 70000


def test_counts_toward_is_validated() -> None:
    payload = month_payload()
    payload["entries"][3]["meta"] = {"countsToward": "holiday_fund"}
    with pytest.raises(ValidationError):
        MonthSavePayload.model_validate(payload)


def test_custom_expense_counting_toward_the_card_reduces_it_and_is_saved(db) -> None:
    user_id = make_user(db)
    payload = month_payload()
    payload["entries"][3]["meta"] = {"countsToward": CREDIT_POT}  # the 5,000 Massage line
    payload["balances"][2]["basePence"] = 52700
    payload["entries"] = [e for e in payload["entries"] if e["key"] != "credit_card"]  # no clash
    key = submit_and_apply(db, user_id, payload)
    apply_month_save(db, message_id=key, user_id=user_id, payload=payload)
    db.commit()

    nov = db.scalar(select(Month).where(Month.month == date(2026, 11, 1)))
    card = db.get(MonthBalance, (nov.id, CREDIT_POT))
    # The movement is stored signed: the payment takes 5,000 off the card.
    assert (card.base_pence, card.delta_pence, card.final_pence) == (52700, -5000, 47700)
    custom = db.scalar(select(MonthEntry).where(MonthEntry.key == "c_massage"))
    assert custom.meta == {"countsToward": CREDIT_POT}


def test_counts_toward_accepts_a_pot_made_for_the_entry_itself() -> None:
    payload = month_payload()
    pot = custom_pot_key("c_massage")  # entries[3]: "Massage", the one custom expense here
    payload["entries"][3]["meta"] = {"countsToward": pot}
    payload["balances"].append({"key": pot, "label": "Massage", "basePence": 0})
    MonthSavePayload.model_validate(payload)  # does not raise


def test_a_pot_naming_no_entry_here_is_rejected() -> None:
    payload = month_payload()
    payload["balances"].append(
        {"key": custom_pot_key("c_unknown"), "label": "Ghost pot", "basePence": 0}
    )
    with pytest.raises(ValidationError):
        MonthSavePayload.model_validate(payload)


def test_accumulating_expense_builds_its_own_pot_and_it_carries_forward(db) -> None:
    user_id = make_user(db)
    payload = month_payload()
    pot = custom_pot_key("c_massage")
    payload["entries"][3]["meta"] = {"countsToward": pot}  # the 5,000 Massage line
    payload["balances"].append({"key": pot, "label": "Massage", "basePence": 10000})
    key = submit_and_apply(db, user_id, payload)
    apply_month_save(db, message_id=key, user_id=user_id, payload=payload)
    db.commit()

    nov = db.scalar(select(Month).where(Month.month == date(2026, 11, 1)))
    massage_pot = db.get(MonthBalance, (nov.id, pot))
    assert (massage_pot.base_pence, massage_pot.delta_pence, massage_pot.final_pence) == (
        10000,
        5000,
        15000,
    )
    dec = db.scalar(select(Month).where(Month.month == date(2026, 12, 1)))
    draft_pot = db.get(MonthBalance, (dec.id, pot))
    assert draft_pot.base_pence == 15000  # carries forward like any other pot


def test_a_pot_made_in_an_earlier_month_reaches_an_already_saved_later_month(db) -> None:
    """The reported bug: a pot created after December was already saved never reached it."""
    user_id = make_user(db)
    nov = month_payload(revision=1)  # November, no pot yet
    key = submit_and_apply(db, user_id, nov)
    apply_month_save(db, message_id=key, user_id=user_id, payload=nov)
    db.commit()

    dec = month_payload(month="2026-12-01", revision=1)  # December, saved for real
    key = submit_and_apply(db, user_id, dec)
    apply_month_save(db, message_id=key, user_id=user_id, payload=dec)
    db.commit()

    # Back in November: the Massage line becomes its own pot, and November is saved again.
    pot = custom_pot_key("c_massage")
    edited = month_payload(revision=2)
    edited["entries"][3]["meta"] = {"countsToward": pot}  # the 5,000 Massage line
    edited["balances"].append({"key": pot, "label": "Massage", "basePence": 0})
    key = submit_and_apply(db, user_id, edited)
    apply_month_save(db, message_id=key, user_id=user_id, payload=edited)
    db.commit()

    dec = db.scalar(select(Month).where(Month.month == date(2026, 12, 1)))
    dec_pot = db.get(MonthBalance, (dec.id, pot))
    assert dec_pot is not None
    # December already had its own 5,000 Massage line; now it also counts toward the pot, on top
    # of the 5,000 November finished with.
    assert (dec_pot.base_pence, dec_pot.delta_pence, dec_pot.final_pence) == (5000, 5000, 10000)
    dec_line = db.scalar(
        select(MonthEntry).where(MonthEntry.month_id == dec.id, MonthEntry.key == "c_massage")
    )
    assert dec_line is not None
    assert dec_line.amount_pence == 5000  # December's own amount is left exactly as it was
    assert dec_line.meta == {"countsToward": pot}

    # December's revision and its own lines are untouched otherwise.
    assert dec.revision == 1


def test_a_brand_new_account_pot_also_reaches_an_already_saved_later_month(db) -> None:
    """The same gap, but for an account's own pot rather than a custom one."""
    user_id = make_user(db)
    nov = month_payload(revision=1)  # no ISA account yet
    key = submit_and_apply(db, user_id, nov)
    apply_month_save(db, message_id=key, user_id=user_id, payload=nov)
    db.commit()

    dec = month_payload(month="2026-12-01", revision=1)  # December, saved before ISA existed
    key = submit_and_apply(db, user_id, dec)
    apply_month_save(db, message_id=key, user_id=user_id, payload=dec)
    db.commit()

    # Back in November: a new savings account is funded from MAIN, giving it its own pot.
    isa = uuid.UUID("00000000-0000-0000-0000-0000000000a9")
    isa_pot = deposit_balance_key(isa)
    edited = month_payload(revision=2)
    edited["accounts"].append({"id": str(isa), "name": "ISA", "kind": "savings"})
    edited["entries"].append(
        {
            "kind": "transfer",
            "key": "transfer_" + isa.hex,
            "label": "Deposit",
            "amountPence": 30000,
            "accountId": str(isa),
            "isCustom": False,
            "meta": {"countsToward": isa_pot},
        }
    )
    edited["balances"].append({"key": isa_pot, "label": "ISA", "basePence": 0})
    key = submit_and_apply(db, user_id, edited)
    apply_month_save(db, message_id=key, user_id=user_id, payload=edited)
    db.commit()

    dec_month = db.scalar(select(Month).where(Month.month == date(2026, 12, 1)))
    dec_pot = db.get(MonthBalance, (dec_month.id, isa_pot))
    assert dec_pot is not None
    assert (dec_pot.base_pence, dec_pot.delta_pence, dec_pot.final_pence) == (30000, 0, 30000)
    dec_transfer = db.scalar(
        select(MonthEntry).where(
            MonthEntry.month_id == dec_month.id, MonthEntry.key == "transfer_" + isa.hex
        )
    )
    assert dec_transfer is not None
    assert dec_transfer.amount_pence == 0  # a carried transfer starts fresh, like any other month

    # FIT-19/the ISA pot's owning account must reach December's own layout too, not just its
    # balance and carrier entry (see test_a_brand_new_accounts_pot_also_seeds_its_own_month_
    # account_row_in_a_later_month below for the dedicated regression).
    dec_account = db.scalar(
        select(MonthAccount).where(MonthAccount.month_id == dec_month.id, MonthAccount.account_id == isa)
    )
    assert dec_account is not None
    assert (dec_account.name, dec_account.kind) == ("ISA", "savings")


def test_a_brand_new_accounts_pot_also_seeds_its_own_month_account_row_in_a_later_month(db) -> None:
    """Bug 2: seeding a brand new account's pot into an already-saved later month used to insert
    the `MonthBalance` and the zero-amount carrier `MonthEntry`, but never a `MonthAccount` row for
    the account that owns it -- so the account could never render as its own card in that later
    month, and the carrier entry ended up naming an account absent from that month's own layout,
    violating the invariant `_remove_deleted_accounts_from_later_months` documents.

    Reported symptom: a new "BG Mortgage" account added to January never appeared in an
    already-saved February.
    """
    user_id = make_user(db)
    jan = month_payload(month="2026-01-01", revision=1)  # no mortgage account yet
    key = submit_and_apply(db, user_id, jan)
    apply_month_save(db, message_id=key, user_id=user_id, payload=jan)
    db.commit()

    feb = month_payload(month="2026-02-01", revision=1)  # February, saved before the mortgage
    key = submit_and_apply(db, user_id, feb)
    apply_month_save(db, message_id=key, user_id=user_id, payload=feb)
    db.commit()

    # Back in January: a new mortgage account is added, funded from MAIN, giving it its own pot.
    mortgage = uuid.UUID("00000000-0000-0000-0000-0000000000a7")
    mortgage_pot = deposit_balance_key(mortgage)
    edited = month_payload(month="2026-01-01", revision=2)
    edited["accounts"].append({"id": str(mortgage), "name": "BG Mortgage", "kind": "mortgage"})
    edited["entries"].append(
        {
            "kind": "transfer",
            "key": "transfer_" + mortgage.hex,
            "label": "Deposit",
            "amountPence": 50000,
            "accountId": str(mortgage),
            "isCustom": False,
            "meta": {"countsToward": mortgage_pot},
        }
    )
    edited["balances"].append({"key": mortgage_pot, "label": "BG Mortgage", "basePence": 0})
    key = submit_and_apply(db, user_id, edited)
    apply_month_save(db, message_id=key, user_id=user_id, payload=edited)
    db.commit()

    feb_month = db.scalar(select(Month).where(Month.month == date(2026, 2, 1)))
    assert db.get(MonthBalance, (feb_month.id, mortgage_pot)) is not None

    feb_accounts = list(
        db.scalars(select(MonthAccount).where(MonthAccount.month_id == feb_month.id))
    )
    mortgage_row = next((a for a in feb_accounts if a.account_id == mortgage), None)
    assert mortgage_row is not None
    assert (mortgage_row.name, mortgage_row.kind) == ("BG Mortgage", "mortgage")
    # Appended after February's own existing accounts, not colliding with their positions.
    other_positions = {a.position for a in feb_accounts if a.account_id != mortgage}
    assert mortgage_row.position == max(other_positions) + 1

    feb_entry = db.scalar(
        select(MonthEntry).where(
            MonthEntry.month_id == feb_month.id, MonthEntry.key == "transfer_" + mortgage.hex
        )
    )
    assert feb_entry is not None
    assert feb_entry.account_id == mortgage  # no longer an orphaned reference


def test_deleting_an_account_from_a_later_month_is_not_undone_by_resaving_an_unrelated_earlier_month(
    db,
) -> None:
    """Bug 1: `_seed_new_pots_into_later_months` used to treat *every* pot the saved month ends
    with as a candidate to reseed into later months, not just one genuinely new to this save -- so
    a later month's own, deliberate deletion of an account (and its pot) got silently reverted the
    next time any earlier month still holding that account got resaved for an unrelated reason.

    Reported symptom: a user deleted a duplicate "Looyds credit card" account from a later month,
    and it came back after an unrelated save elsewhere.
    """
    user_id = make_user(db)
    isa = uuid.UUID("00000000-0000-0000-0000-0000000000a9")
    isa_pot = deposit_balance_key(isa)

    def _with_isa(**overrides) -> dict:
        payload = month_payload(**overrides)
        payload["accounts"].append({"id": str(isa), "name": "ISA", "kind": "savings"})
        payload["entries"].append(
            {
                "kind": "transfer",
                "key": "transfer_" + isa.hex,
                "label": "Deposit",
                "amountPence": 30000,
                "accountId": str(isa),
                "isCustom": False,
                "meta": {"countsToward": isa_pot},
            }
        )
        payload["balances"].append({"key": isa_pot, "label": "ISA", "basePence": 0})
        return payload

    nov = _with_isa(revision=1)
    key = submit_and_apply(db, user_id, nov)
    apply_month_save(db, message_id=key, user_id=user_id, payload=nov)
    db.commit()

    dec = _with_isa(month="2026-12-01", revision=1)
    key = submit_and_apply(db, user_id, dec)
    apply_month_save(db, message_id=key, user_id=user_id, payload=dec)
    db.commit()

    # The user deletes the (duplicate) ISA account directly from December.
    dec_without_isa = month_payload(month="2026-12-01", revision=2)
    key = submit_and_apply(db, user_id, dec_without_isa)
    apply_month_save(db, message_id=key, user_id=user_id, payload=dec_without_isa)
    db.commit()

    dec_month = db.scalar(select(Month).where(Month.month == date(2026, 12, 1)))
    assert db.get(MonthBalance, (dec_month.id, isa_pot)) is None
    assert not any(
        a.account_id == isa
        for a in db.scalars(select(MonthAccount).where(MonthAccount.month_id == dec_month.id))
    )

    # November is resaved, unchanged apart from its revision -- an edit unrelated to December.
    nov["revision"] = 2
    key = submit_and_apply(db, user_id, nov)
    apply_month_save(db, message_id=key, user_id=user_id, payload=nov)
    db.commit()

    # December's deliberate deletion stands: the pot, its carrier entry and its account layout
    # row all stay gone.
    assert db.get(MonthBalance, (dec_month.id, isa_pot)) is None
    assert not any(
        a.account_id == isa
        for a in db.scalars(select(MonthAccount).where(MonthAccount.month_id == dec_month.id))
    )
    assert (
        db.scalar(
            select(MonthEntry).where(
                MonthEntry.month_id == dec_month.id, MonthEntry.key == "transfer_" + isa.hex
            )
        )
        is None
    )


def test_resaving_an_earlier_month_no_longer_repairs_a_later_months_missing_pot(db) -> None:
    """FIT-19: `_seed_new_pots_into_later_months` used to reseed *any* pot the month being saved
    ends with that is missing from a later saved month, on the theory that the gap could only be
    an old bug or an out-of-order save. That same code path was what silently resurrected a pot
    (and its account) a later month had deliberately dropped — the two cases look identical from
    here, there being nothing to tell a deliberate deletion apart from a genuine gap — so the
    repair behaviour is gone along with the resurrection bug it enabled: a plain resave of an
    earlier month, with nothing new, no longer touches a later month's own missing pot at all,
    whatever caused it to go missing."""
    user_id = make_user(db)
    pot = custom_pot_key("c_massage")
    nov = month_payload(revision=1)
    nov["entries"][3]["meta"] = {"countsToward": pot}
    nov["balances"].append({"key": pot, "label": "Massage", "basePence": 0})
    key = submit_and_apply(db, user_id, nov)
    apply_month_save(db, message_id=key, user_id=user_id, payload=nov)
    db.commit()

    # December exists (carried forward with the pot), but something -- a bug, a hiccup, or the
    # user themselves -- left it without one, simulated here by deleting the row directly.
    dec_month = db.scalar(select(Month).where(Month.month == date(2026, 12, 1)))
    db.execute(delete(MonthBalance).where(MonthBalance.month_id == dec_month.id, MonthBalance.key == pot))
    dec_month.status = "saved"  # make December a real saved month, not just the carried draft
    db.commit()
    assert db.get(MonthBalance, (dec_month.id, pot)) is None

    # November is resaved with nothing new — the pot already existed before this very save.
    nov["revision"] = 2
    key = submit_and_apply(db, user_id, nov)
    apply_month_save(db, message_id=key, user_id=user_id, payload=nov)
    db.commit()

    assert db.get(MonthBalance, (dec_month.id, pot)) is None


def _save_card(db, user_id, month, revision, *, base, manual=False, card=0, rate=0):
    payload = month_payload(month=month, revision=revision)
    payload["entries"] = [
        e for e in payload["entries"] if e["key"] not in ("savings", "tax", "credit_card")
    ]
    payload["entries"].append(
        {
            "kind": "expense",
            "key": "credit_card",
            "label": "Credit card",
            "amountPence": card,
            "accountId": str(MAIN),
            "isCustom": True,
            "meta": {"countsToward": CREDIT_POT},
        }
    )
    payload["balances"] = [
        {
            "key": CREDIT_POT,
            "label": "Credit card remaining",
            "basePence": base,
            "baseIsManual": manual,
            "annualRateBp": rate,
        }
    ]
    key = submit_and_apply(db, user_id, payload)
    apply_month_save(db, message_id=key, user_id=user_id, payload=payload)
    db.commit()


def _card(db, month_iso):
    row = db.scalar(select(Month).where(Month.month == date.fromisoformat(month_iso)))
    return db.get(MonthBalance, (row.id, CREDIT_POT))


def test_a_typed_starting_balance_is_saved_and_flagged(db) -> None:
    user_id = make_user(db)
    _save_card(db, user_id, "2026-11-01", 1, base=52700, manual=True, card=20200)
    nov = _card(db, "2026-11-01")
    assert (nov.base_pence, nov.base_is_manual, nov.final_pence) == (52700, True, 32500)
    dec_draft = _card(db, "2026-12-01")
    assert (dec_draft.base_pence, dec_draft.base_is_manual) == (32500, False)  # carried, not typed


def test_a_typed_balance_on_a_draft_survives_carry_forward(db) -> None:
    user_id = make_user(db)
    _save_card(db, user_id, "2026-11-01", 1, base=52700, card=20000)  # Dec draft starts at 32,700
    # the user opens December and types its starting balance, then saves it ... then edits November
    _save_card(db, user_id, "2026-12-01", 1, base=40000, manual=True, card=0)
    _save_card(
        db, user_id, "2026-11-01", 2, base=52700, card=30000
    )  # Nov total moves 32,700 -> 22,700
    assert _card(db, "2026-12-01").base_pence == 40000  # December still starts from what was typed


def test_shift_stops_at_a_month_whose_start_was_typed(db) -> None:
    user_id = make_user(db)
    _save_card(db, user_id, "2026-11-01", 1, base=50000, card=10000)  # final 40,000
    _save_card(db, user_id, "2026-12-01", 1, base=40000, card=0)  # final 40,000 (follows Nov)
    _save_card(db, user_id, "2027-01-01", 1, base=70000, manual=True, card=0)  # typed: 70,000
    _save_card(db, user_id, "2027-02-01", 1, base=70000, card=0)  # follows Jan
    _save_card(db, user_id, "2026-11-01", 2, base=50000, card=30000)  # Nov final 40,000 -> 20,000

    assert _card(db, "2026-12-01").base_pence == 20000  # follows November
    assert _card(db, "2027-01-01").base_pence == 70000  # typed: source of truth, untouched
    assert _card(db, "2027-02-01").base_pence == 70000  # starts from January, so unchanged


def test_a_changed_rate_reaches_every_already_saved_later_month(db) -> None:
    """The reported bug: a debt's new rate never reached a month already saved further ahead."""
    user_id = make_user(db)
    _save_card(db, user_id, "2026-11-01", 1, base=50000, card=0, rate=291)
    _save_card(db, user_id, "2026-12-01", 1, base=50000, card=0, rate=291)
    # January's rate was typed differently by hand — a base can be typed and stay untouched by a
    # shift, but the rate is the debt's own property, so the change reaches it regardless.
    _save_card(db, user_id, "2027-01-01", 1, base=50000, manual=True, card=0, rate=350)

    # November is resaved with a new rate, nothing else about it changes.
    _save_card(db, user_id, "2026-11-01", 2, base=50000, card=0, rate=450)

    assert _card(db, "2026-11-01").annual_rate_bp == 450
    assert _card(db, "2026-12-01").annual_rate_bp == 450  # follows November
    assert _card(db, "2027-01-01").annual_rate_bp == 450  # the rate moves even where the base did not


# --- layout follows the user into every later month --------------------------------------------
SAVINGS_ACCOUNT = uuid.UUID("00000000-0000-0000-0000-0000000000a3")


def _entries(db, month_iso) -> dict[str, MonthEntry]:
    row = db.scalar(select(Month).where(Month.month == date.fromisoformat(month_iso)))
    return {e.key: e for e in db.scalars(select(MonthEntry).where(MonthEntry.month_id == row.id))}


def _save_payload(db, user_id, payload) -> None:
    key = submit_and_apply(db, user_id, payload)
    apply_month_save(db, message_id=key, user_id=user_id, payload=payload)
    db.commit()


def _three_saved_months(db, user_id) -> None:
    """November, December and January all saved with the default layout (everything on MAIN)."""
    for month, revision in (("2026-11-01", 1), ("2026-12-01", 1), ("2027-01-01", 1)):
        _save_payload(db, user_id, month_payload(month=month, revision=revision))


def test_moving_a_line_leaves_the_months_after_it_alone(db) -> None:
    user_id = make_user(db)
    _three_saved_months(db, user_id)

    # November is edited: Savings moves to its own account and the card payment onto the card.
    moved = month_payload(revision=2)
    moved["accounts"].append({"id": str(SAVINGS_ACCOUNT), "name": "Savings pot", "kind": "savings"})
    for entry in moved["entries"]:
        if entry["key"] == "savings":
            entry["accountId"] = str(SAVINGS_ACCOUNT)
        elif entry["key"] == "credit_card":
            entry["accountId"] = str(CREDIT)
    _save_payload(db, user_id, moved)

    # November moved its own lines, and nothing else did.
    assert _entries(db, "2026-11-01")["savings"].account_id == SAVINGS_ACCOUNT
    for month in ("2026-12-01", "2027-01-01", "2027-02-01"):
        rows = _entries(db, month)
        assert rows["savings"].account_id == MAIN, month
        assert rows["savings"].amount_pence == (20000 if month != "2027-02-01" else 0), month


def test_the_catalogue_follows_the_saved_month_but_the_months_do_not(db) -> None:
    user_id = make_user(db)
    _three_saved_months(db, user_id)

    moved = month_payload(revision=2)
    moved["accounts"].append({"id": str(SAVINGS_ACCOUNT), "name": "Savings pot", "kind": "savings"})
    for entry in moved["entries"]:
        if entry["key"] == "savings":
            entry["accountId"] = str(SAVINGS_ACCOUNT)
    _save_payload(db, user_id, moved)

    # A month that exists keeps its own line; only what a brand new month is built from moves.
    assert _entries(db, "2027-02-01")["savings"].account_id == MAIN
    savings = db.scalar(select(UserField).where(UserField.key == "savings"))
    assert savings.default_account_id == SAVINGS_ACCOUNT


def test_a_line_added_to_an_earlier_month_is_not_forced_on_later_months(db) -> None:
    user_id = make_user(db)
    _three_saved_months(db, user_id)

    added = month_payload(revision=2)
    added["entries"].append(
        {
            "kind": "expense",
            "key": "c_dentist",
            "label": "Dentist",
            "amountPence": 9000,
            "accountId": str(CREDIT),
            "isCustom": True,
        }
    )
    _save_payload(db, user_id, added)

    # November has it; the months that already exist are left as their owner arranged them.
    assert _entries(db, "2026-11-01")["c_dentist"].amount_pence == 9000
    for month in ("2026-12-01", "2027-01-01"):
        assert "c_dentist" not in _entries(db, month), month
    # It does reach a month built from scratch later, through the field catalogue.
    assert db.scalar(select(UserField).where(UserField.key == "c_dentist")).archived is False


def test_deleting_a_line_leaves_the_later_months_and_their_totals_alone(db) -> None:
    user_id = make_user(db)
    # A real carry-forward chain: each month pays 20,000 into savings and starts where the last ended.
    _save(db, user_id, "2026-11-01", 1, savings=20000, base=50000)  # final 70,000
    _save(db, user_id, "2026-12-01", 1, savings=20000, base=70000)  # final 90,000
    _save(db, user_id, "2027-01-01", 1, savings=20000, base=90000)  # final 110,000
    assert _balance(db, "2027-02-01", SAVINGS_POT).base_pence == 110000

    # November drops the Savings line, and its pot along with it — a custom pot always goes with
    # the expense that made it, so there is nothing left of November's to shift forward.
    dropped = month_payload(revision=2)
    dropped["entries"] = [e for e in dropped["entries"] if e["key"] != "savings"]
    dropped["balances"] = [b for b in dropped["balances"] if b["key"] != SAVINGS_POT]
    _save_payload(db, user_id, dropped)

    december = db.scalar(select(Month).where(Month.month == date(2026, 12, 1)))
    # December still pays into savings: dropping the line in November is November's business.
    assert "savings" in _entries(db, "2026-12-01")
    assert december.total_outgoing_pence == 183000
    assert december.remaining_pence == 300000 - 183000

    # The pot is gone from November entirely now, not merely fed nothing, so there is no figure
    # of November's left to shift forward: every later month stands exactly as it already saved.
    dec_savings = _balance(db, "2026-12-01", SAVINGS_POT)
    assert (dec_savings.base_pence, dec_savings.delta_pence, dec_savings.final_pence) == (
        70000,
        20000,
        90000,
    )
    assert _balance(db, "2027-01-01", SAVINGS_POT).base_pence == 90000
    assert _balance(db, "2027-02-01", SAVINGS_POT).base_pence == 110000


def test_a_box_added_to_december_survives_saving_november(db) -> None:
    """The reported bug: November kept being copied over December, taking its own boxes with it."""
    user_id = make_user(db)
    _save_payload(db, user_id, month_payload())

    december = month_payload(month="2026-12-01", revision=1)
    december["entries"].append(
        {
            "kind": "expense",
            "key": "c_christmas",
            "label": "Christmas",
            "amountPence": 30000,
            "accountId": str(MAIN),
            "isCustom": True,
        }
    )
    december["entries"].append(
        {
            "kind": "income",
            "key": "c_bonus",
            "label": "Bonus",
            "amountPence": 50000,
            "accountId": str(MAIN),
            "isCustom": True,
        }
    )
    _save_payload(db, user_id, december)

    # November is saved again, as it is whenever a figure in it is corrected.
    _save_payload(db, user_id, month_payload(revision=2))

    rows = _entries(db, "2026-12-01")
    assert rows["c_christmas"].amount_pence == 30000
    assert rows["c_bonus"].amount_pence == 50000
    # And November did not pick December's boxes up either.
    assert "c_christmas" not in _entries(db, "2026-11-01")


def test_layout_never_reaches_backwards(db) -> None:
    user_id = make_user(db)
    _three_saved_months(db, user_id)

    dropped = month_payload(month="2027-01-01", revision=2)
    dropped["entries"] = [e for e in dropped["entries"] if e["key"] != "savings"]
    dropped["balances"] = [b for b in dropped["balances"] if b["key"] != SAVINGS_POT]
    _save_payload(db, user_id, dropped)

    assert "savings" in _entries(db, "2026-11-01")
    assert "savings" in _entries(db, "2026-12-01")
    assert "savings" not in _entries(db, "2027-01-01")


def test_dropping_a_line_drops_it_from_the_catalogue_but_not_from_saved_months(db) -> None:
    """A later month is already saved, so the edit is not of the latest month."""
    user_id = make_user(db)
    _three_saved_months(db, user_id)

    dropped = month_payload(revision=2)
    dropped["entries"] = [e for e in dropped["entries"] if e["key"] != "c_massage"]
    _save_payload(db, user_id, dropped)

    # Gone from what a brand new month is built from, but the months that have it keep it.
    assert "c_massage" in _entries(db, "2026-12-01")
    assert "c_massage" in _entries(db, "2027-01-01")
    massage = db.scalar(select(UserField).where(UserField.key == "c_massage"))
    assert massage.archived is True


def test_the_next_month_draft_carries_income_but_no_expense_amounts(db) -> None:
    user_id = make_user(db)
    _save_payload(db, user_id, month_payload())

    draft = _entries(db, "2026-12-01")
    assert draft["main_income"].amount_pence == 300000  # a salary rarely changes
    # Every expense starts at zero: December's spending is entered fresh, or copied in on request.
    assert {key: e.amount_pence for key, e in draft.items() if e.kind == "expense"} == {
        "rent": 0,
        "groceries": 0,
        "c_massage": 0,
        "savings": 0,
        "tax": 0,
        "credit_card": 0,
    }
    # The lines still sit where November put them, and the draft's own totals agree with them.
    assert draft["c_massage"].account_id == CREDIT
    row = db.scalar(select(Month).where(Month.month == date(2026, 12, 1)))
    assert (row.total_income_pence, row.total_outgoing_pence, row.remaining_pence) == (
        300000,
        0,
        300000,
    )
    # Nothing is paid into the pots yet, so each one still stands at what it carried in.
    savings = _balance(db, "2026-12-01", SAVINGS_POT)
    assert (savings.base_pence, savings.delta_pence, savings.final_pence) == (70000, 0, 70000)


def test_resaving_a_month_refreshes_its_draft_but_not_a_saved_next_month(db) -> None:
    user_id = make_user(db)
    _save_payload(db, user_id, month_payload())
    # The draft picks up a line added to November, still with no amount of its own.
    second = month_payload(revision=2)
    second["entries"].append(
        {
            "kind": "expense",
            "key": "c_dentist",
            "label": "Dentist",
            "amountPence": 9000,
            "accountId": str(CREDIT),
            "isCustom": True,
        }
    )
    _save_payload(db, user_id, second)

    draft = _entries(db, "2026-12-01")
    assert draft["c_dentist"].amount_pence == 0
    assert count_entries(db, "2026-12-01") == 8

    # Once December is saved with figures of its own, re-saving November leaves those alone.
    _save_payload(db, user_id, month_payload(month="2026-12-01", revision=1))
    _save_payload(db, user_id, month_payload(revision=3))
    assert _entries(db, "2026-12-01")["rent"].amount_pence == 100000


def test_an_income_box_paying_the_card_down_is_saved_with_its_direction(db) -> None:
    user_id = make_user(db)
    payload = month_payload()
    payload["entries"] = [e for e in payload["entries"] if e["key"] != "credit_card"]
    payload["entries"].append(
        {
            "kind": "income",
            "key": "c_refunds",
            "label": "Refunds",
            "amountPence": 19500,
            "accountId": str(MAIN),
            "isCustom": True,
            "meta": {"countsToward": CREDIT_POT, "countsTowardDirection": "subtract"},
        }
    )
    payload["balances"][2]["basePence"] = 67600
    _save_payload(db, user_id, payload)

    nov = db.scalar(select(Month).where(Month.month == date(2026, 11, 1)))
    card = db.get(MonthBalance, (nov.id, CREDIT_POT))
    assert (card.base_pence, card.delta_pence, card.final_pence) == (67600, -19500, 48100)
    # Earmarked for the card: counted as income, and out again, so it leaves pocket money alone.
    assert nov.total_income_pence == 300000 + 19500
    assert nov.total_outgoing_pence == (183000 - 30000) + 19500
    assert nov.remaining_pence == 300000 - (183000 - 30000)
    refunds = db.scalar(select(MonthEntry).where(MonthEntry.key == "c_refunds"))
    assert refunds.meta == {"countsToward": CREDIT_POT, "countsTowardDirection": "subtract"}


def test_income_that_paid_the_card_down_does_not_pay_it_down_again_next_month(db) -> None:
    """The refund moved November's card, and December starts from that figure.

    The box itself carries over, so the layout is where the user left it, but empty: carrying the
    amount as well would take the same refund off the card a second month running.
    """
    user_id = make_user(db)
    payload = month_payload()
    payload["entries"].append(
        {
            "kind": "income",
            "key": "c_refunds",
            "label": "Refunds",
            "amountPence": 19500,
            "accountId": str(MAIN),
            "isCustom": True,
            "meta": {"countsToward": CREDIT_POT, "countsTowardDirection": "subtract"},
        }
    )
    _save_payload(db, user_id, payload)

    # November: 90,000 carried in, 30,000 paid and 19,500 refunded.
    assert _balance(db, "2026-11-01", CREDIT_POT).final_pence == 40500

    december = _entries(db, "2026-12-01")
    assert december["c_refunds"].amount_pence == 0
    assert december["c_refunds"].meta == {
        "countsToward": CREDIT_POT,
        "countsTowardDirection": "subtract",
    }
    assert december["main_income"].amount_pence == 300000  # a salary turns up again
    card = _balance(db, "2026-12-01", CREDIT_POT)
    assert (card.base_pence, card.delta_pence, card.final_pence) == (40500, 0, 40500)


def test_a_mortgage_account_pot_is_carried_forward_and_paid_down(db) -> None:
    """A mortgage-kind account's Deposit is the monthly payment, paying down its own pot — same
    mechanism as a credit card, just the new account kind."""
    user_id = make_user(db)
    mortgage_account = uuid.uuid4()
    mortgage_pot = deposit_balance_key(mortgage_account)
    payload = month_payload()
    payload["accounts"].append(
        {"id": str(mortgage_account), "name": "Mortgage", "kind": "mortgage"}
    )
    payload["entries"].append(
        {
            "kind": "transfer",
            "key": f"transfer_{mortgage_account.hex}",
            "label": "Deposit",
            "amountPence": 90000,
            "accountId": str(mortgage_account),
            "sourceAccountId": str(MAIN),
            "meta": {"countsToward": mortgage_pot},
        }
    )
    payload["balances"].append(
        {"key": mortgage_pot, "label": "Mortgage", "basePence": 25000000}
    )
    _save_payload(db, user_id, payload)

    nov = db.scalar(select(Month).where(Month.month == date(2026, 11, 1)))
    mortgage = db.get(MonthBalance, (nov.id, mortgage_pot))
    assert (mortgage.delta_pence, mortgage.final_pence) == (-90000, 24910000)
    # December starts where November left off, as every other total does.
    assert _balance(db, "2026-12-01", mortgage_pot).base_pence == 24910000


def test_a_genuinely_new_pot_still_uses_a_later_months_own_frozen_account_kind(db) -> None:
    """The reported bug's other half (FIT-16, item 4d): `_seed_new_pots_into_later_months` used to
    read the account's *live, current* kind when seeding a pot into a later saved month, rather
    than that later month's own frozen layout. This still matters now that the only pots this
    function ever seeds are genuinely new to the saving month (FIT-19 removed the "repair a stale
    gap" path — see `test_resaving_an_earlier_month_no_longer_repairs_a_later_months_missing_pot`):
    December already has the mortgage account in its own frozen layout (kind "mortgage") from its
    own earlier save, with a real payment feeding a pot that does not exist as a balance there yet;
    November then introduces that pot for the very first time, declaring the very same account
    "current" in its own payload. December's seeded pot must still reduce and charge interest from
    its own frozen "mortgage" layout, never mind what November calls the account."""
    from typing import NamedTuple

    from app.services.summary import monthly_interest

    class _Acct(NamedTuple):
        id: object
        kind: str

    user_id = make_user(db)
    mortgage_account = uuid.uuid4()
    mortgage_pot = deposit_balance_key(mortgage_account)

    # December is saved first: its own account layout is mortgage-kind, and a real payment already
    # counts toward the pot, but nothing in its own balances names that pot yet.
    december = month_payload(month="2026-12-01", revision=1)
    december["accounts"].append({"id": str(mortgage_account), "name": "Mortgage", "kind": "mortgage"})
    december["entries"].append(
        {
            "kind": "transfer",
            "key": f"transfer_{mortgage_account.hex}",
            "label": "Deposit",
            "amountPence": 20000,
            "accountId": str(mortgage_account),
            "sourceAccountId": str(MAIN),
            "meta": {"countsToward": mortgage_pot},
        }
    )
    key = submit_and_apply(db, user_id, december)
    apply_month_save(db, message_id=key, user_id=user_id, payload=december)
    db.commit()
    dec_row = db.scalar(select(Month).where(Month.month == date(2026, 12, 1)))
    assert db.get(MonthBalance, (dec_row.id, mortgage_pot)) is None  # not a pot there yet

    # November is saved for the very first time, introducing the pot for real — genuinely new to
    # this save — and declares the same account "current" in its own payload.
    november = month_payload(month="2026-11-01", revision=1)
    november["accounts"].append({"id": str(mortgage_account), "name": "Mortgage", "kind": "current"})
    november["entries"].append(
        {
            "kind": "transfer",
            "key": f"transfer_{mortgage_account.hex}",
            "label": "Deposit",
            "amountPence": 5000,
            "accountId": str(mortgage_account),
            "sourceAccountId": str(MAIN),
            "meta": {"countsToward": mortgage_pot},
        }
    )
    november["balances"].append(
        {"key": mortgage_pot, "label": "Mortgage", "basePence": 1000000, "annualRateBp": 1200}
    )
    key = submit_and_apply(db, user_id, november)
    apply_month_save(db, message_id=key, user_id=user_id, payload=november)
    db.commit()

    assert db.get(Account, mortgage_account).kind == "current"  # the live catalogue says so now
    dec_month_account = db.scalar(
        select(MonthAccount).where(
            MonthAccount.month_id == dec_row.id, MonthAccount.account_id == mortgage_account
        )
    )
    assert dec_month_account.kind == "mortgage"  # December's own frozen layout never changed

    seeded = db.get(MonthBalance, (dec_row.id, mortgage_pot))
    assert seeded is not None
    assert seeded.base_pence == 1005000  # November's final: 1,000,000 base + its own 5,000 payment

    expected_interest = monthly_interest(
        mortgage_pot, seeded.base_pence, 1200, date(2026, 12, 1),
        [_Acct(mortgage_account, "mortgage")],
    )
    assert expected_interest > 0
    # December's own frozen "mortgage" layout reduces the pot by the payment, net of interest —
    # never mind that November's own payload calls the same account "current".
    assert seeded.delta_pence == -20000 + expected_interest
    assert seeded.final_pence == seeded.base_pence + seeded.delta_pence


# --- account currency (Phase 1: a label only, no conversion math anywhere) ------------------


def test_account_currency_round_trips_through_a_save_and_defaults_to_gbp(db) -> None:
    """`currency` mirrors `kind`: a new account's currency reaches both the live catalogue and
    this month's own frozen snapshot, and an account that never names one defaults to GBP."""
    user_id = make_user(db)
    euro_account = uuid.uuid4()
    payload = month_payload()
    payload["accounts"].append({"id": str(euro_account), "name": "N26", "currency": "EUR"})
    _save_payload(db, user_id, payload)

    assert db.get(Account, euro_account).currency == "EUR"
    nov = db.scalar(select(Month).where(Month.month == date(2026, 11, 1)))
    month_account = db.scalar(
        select(MonthAccount).where(
            MonthAccount.month_id == nov.id, MonthAccount.account_id == euro_account
        )
    )
    assert month_account is not None and month_account.currency == "EUR"
    # MAIN and CREDIT never name a currency in `month_payload()`: both default to GBP.
    assert db.get(Account, MAIN).currency == "GBP"
    assert db.get(Account, CREDIT).currency == "GBP"


def test_an_accounts_currency_is_frozen_per_month_like_kind(db) -> None:
    """Changing an account's currency in a later save must not rewrite an earlier, already-saved
    month's own frozen `MonthAccount.currency` — the same per-month freezing `kind` already has
    (see `MonthAccount`'s docstring)."""
    user_id = make_user(db)
    multi_currency_account = uuid.uuid4()
    november = month_payload(month="2026-11-01", revision=1)
    november["accounts"].append(
        {"id": str(multi_currency_account), "name": "N26", "currency": "EUR"}
    )
    _save_payload(db, user_id, november)

    # December resaves the very same account naming USD instead.
    december = month_payload(month="2026-12-01", revision=1)
    december["accounts"].append(
        {"id": str(multi_currency_account), "name": "N26", "currency": "USD"}
    )
    _save_payload(db, user_id, december)

    assert db.get(Account, multi_currency_account).currency == "USD"  # live catalogue now says so
    nov = db.scalar(select(Month).where(Month.month == date(2026, 11, 1)))
    nov_account = db.scalar(
        select(MonthAccount).where(
            MonthAccount.month_id == nov.id, MonthAccount.account_id == multi_currency_account
        )
    )
    assert nov_account.currency == "EUR"  # November's own frozen layout never changed


def test_an_accounts_currency_carries_forward_into_the_next_draft_month(db) -> None:
    """The account layout carries into the next month's draft the same way `kind` does (see
    `_carry_forward`'s docstring), currency included."""
    user_id = make_user(db)
    euro_account = uuid.uuid4()
    payload = month_payload()
    payload["accounts"].append({"id": str(euro_account), "name": "N26", "currency": "EUR"})
    _save_payload(db, user_id, payload)

    december = db.scalar(select(Month).where(Month.month == date(2026, 12, 1)))
    dec_account = db.scalar(
        select(MonthAccount).where(
            MonthAccount.month_id == december.id, MonthAccount.account_id == euro_account
        )
    )
    assert dec_account is not None and dec_account.currency == "EUR"


def test_seeding_a_new_accounts_pot_into_a_later_month_also_seeds_its_currency(db) -> None:
    """Same fix as `test_a_brand_new_accounts_pot_also_seeds_its_own_month_account_row_in_a_later_
    month`, extended to currency: the `MonthAccount` row `_seed_new_pots_into_later_months` plants
    into an already-saved later month must carry the owning account's own currency too, not just
    its name/kind/position."""
    user_id = make_user(db)
    jan = month_payload(month="2026-01-01", revision=1)  # no euro account yet
    _save_payload(db, user_id, jan)

    feb = month_payload(month="2026-02-01", revision=1)  # saved before the euro account exists
    _save_payload(db, user_id, feb)

    # Back in January: a new euro account is added, funded from MAIN, giving it its own pot.
    euro_account = uuid.UUID("00000000-0000-0000-0000-0000000000a8")
    euro_pot = deposit_balance_key(euro_account)
    edited = month_payload(month="2026-01-01", revision=2)
    edited["accounts"].append({"id": str(euro_account), "name": "N26", "currency": "EUR"})
    edited["entries"].append(
        {
            "kind": "transfer",
            "key": "transfer_" + euro_account.hex,
            "label": "Deposit",
            "amountPence": 5000,
            "accountId": str(euro_account),
            "isCustom": False,
            "meta": {"countsToward": euro_pot},
        }
    )
    edited["balances"].append({"key": euro_pot, "label": "N26", "basePence": 0})
    _save_payload(db, user_id, edited)

    feb_month = db.scalar(select(Month).where(Month.month == date(2026, 2, 1)))
    feb_account = db.scalar(
        select(MonthAccount).where(
            MonthAccount.month_id == feb_month.id, MonthAccount.account_id == euro_account
        )
    )
    assert feb_account is not None
    assert feb_account.currency == "EUR"
