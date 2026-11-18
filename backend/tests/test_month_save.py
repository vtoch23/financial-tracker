import json
import uuid
from datetime import date

import pytest
from pydantic import ValidationError
from sqlalchemy import func, select

from app.jobs.runner import Disposition, JobSpec, process_message
from app.models import Account, Command, Inbox, Month, MonthBalance, MonthEntry, Outbox, UserField
from app.schemas.month import MonthSavePayload
from app.services.action_catalog import get_action_definition
from app.services.auth import register_user
from app.services.month_save import (
    AccountOwnershipError,
    Outcome,
    apply_month_save,
    submit_month_save,
)
from tests.conftest import CARD, MAIN, month_payload


def make_user(db, email="a@example.com") -> uuid.UUID:
    user = register_user(db, email, "StrongPass123!")["user"]
    assert isinstance(user, dict)
    return uuid.UUID(user["id"])


def count(db, model) -> int:
    return db.scalar(select(func.count()).select_from(model))


def submit_and_apply(db, user_id, payload, key=None) -> uuid.UUID:
    key = key or uuid.uuid4()
    submit_month_save(
        db, user_id=user_id, idempotency_key=key, payload=MonthSavePayload.model_validate(payload)
    )
    db.commit()
    return key


def test_submit_records_command_and_one_outbox_message(db) -> None:
    user_id = make_user(db)
    key = submit_and_apply(db, user_id, month_payload())
    # Re-submitting the same Idempotency-Key must not queue a second message.
    submit_and_apply(db, user_id, month_payload(), key=key)

    assert db.get(Command, key).status == "pending"
    assert count(db, Command) == 1
    assert (
        db.scalar(select(func.count()).select_from(Outbox).where(Outbox.type == "month.save")) == 1
    )


def test_apply_saves_month_entries_custom_field_and_totals(db) -> None:
    user_id = make_user(db)
    key = submit_and_apply(db, user_id, month_payload())

    assert (
        apply_month_save(db, message_id=key, user_id=user_id, payload=month_payload())
        is Outcome.APPLIED
    )
    db.commit()

    month = db.scalar(select(Month).where(Month.user_id == user_id, Month.status == "saved"))
    assert (month.total_income_pence, month.total_outgoing_pence, month.remaining_pence) == (
        300000,
        183000,
        117000,
    )
    custom = db.scalar(select(MonthEntry).where(MonthEntry.key == "c_massage"))
    assert custom.is_custom and custom.account_id == CARD
    assert {f.key for f in db.scalars(select(UserField))} >= {"c_massage", "rent"}
    assert db.get(Command, key).status == "succeeded"
    assert count(db, Account) == 2
    assert (
        db.scalar(select(func.count()).select_from(Outbox).where(Outbox.type == "month.saved")) == 1
    )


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
    assert bases == {"savings": 70000, "tax_saved": 18000, "credit_card": 60000}


def test_same_message_twice_applies_once(db) -> None:
    user_id = make_user(db)
    key = submit_and_apply(db, user_id, month_payload())
    first = apply_month_save(db, message_id=key, user_id=user_id, payload=month_payload())
    db.commit()
    second = apply_month_save(db, message_id=key, user_id=user_id, payload=month_payload())
    db.commit()

    assert (first, second) == (Outcome.APPLIED, Outcome.DUPLICATE)
    assert count(db, MonthEntry) == 7
    assert count(db, Inbox) == 1
    assert (
        db.scalar(select(func.count()).select_from(Outbox).where(Outbox.type == "month.saved")) == 1
    )


def test_stale_revision_does_not_overwrite_newer_save(db) -> None:
    user_id = make_user(db)
    newer = month_payload(revision=3)
    older = month_payload(revision=2)
    older["entries"][1]["amountPence"] = 1  # would clobber rent if applied
    for payload in (newer, older):
        key = submit_and_apply(db, user_id, payload)
        outcome = apply_month_save(db, message_id=key, user_id=user_id, payload=payload)
        db.commit()

    assert outcome is Outcome.SUPERSEDED
    assert db.scalar(select(MonthEntry.amount_pence).where(MonthEntry.key == "rent")) == 100000
    assert db.get(Command, key).status == "superseded"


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

    assert count(db, MonthEntry) == 6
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
            MonthBalance.month_id == dec_row.id, MonthBalance.key == "savings"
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


def test_job_dead_letters_poison_message_without_touching_data(session_factory) -> None:
    with session_factory() as db:
        user_id = make_user(db)
        bad = month_payload()
        bad["entries"][0]["amountPence"] = -5
        key = uuid.uuid4()
        db.add(Command(id=key, user_id=user_id, type="month.save"))
        db.commit()

    spec = JobSpec(
        get_action_definition("month.save"),
        lambda db, mid, uid, p: apply_month_save(db, message_id=mid, user_id=uid, payload=p),
    )
    body = (
        '{"action":"month.save","correlationId":"%s","userId":"%s","payload":%s,'
        '"version":1,"timestamp":"2026-11-01T00:00:00Z"}'
    ) % (key, user_id, json.dumps(bad))

    assert process_message(session_factory, spec, body) is Disposition.DEAD_LETTER
    assert process_message(session_factory, spec, "not json") is Disposition.DEAD_LETTER
    with session_factory() as db:
        assert count(db, MonthEntry) == 0
        assert db.get(Command, key).status == "failed"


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
    card = db.get(MonthBalance, (draft.id, "credit_card"))
    assert card is not None and card.base_pence == -30000
    assert db.get(Account, CARD).position == 0


def test_funding_account_is_persisted_and_totals_unchanged(db) -> None:
    user_id = make_user(db)
    payload = month_payload()
    payload["accounts"][1]["fundedByAccountId"] = str(MAIN)
    key = submit_and_apply(db, user_id, payload)
    apply_month_save(db, message_id=key, user_id=user_id, payload=payload)
    db.commit()

    assert db.get(Account, CARD).funded_by_account_id == MAIN
    month = db.scalar(select(Month).where(Month.status == "saved"))
    assert (month.total_outgoing_pence, month.remaining_pence) == (183000, 117000)


@pytest.mark.parametrize(
    "funding",
    [
        {"fundedByAccountId": str(CARD)},  # funds itself (applied to CARD below)
        {"fundedByAccountId": str(uuid.uuid4())},  # unknown source
    ],
)
def test_invalid_funding_is_rejected(funding) -> None:
    payload = month_payload()
    payload["accounts"][1].update(funding)
    with pytest.raises(ValidationError):
        MonthSavePayload.model_validate(payload)


def test_chained_funding_is_rejected() -> None:
    payload = month_payload()
    payload["accounts"][0]["fundedByAccountId"] = str(CARD)
    payload["accounts"][1]["fundedByAccountId"] = str(MAIN)
    with pytest.raises(ValidationError):
        MonthSavePayload.model_validate(payload)
