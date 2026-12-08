import uuid

from sqlalchemy import select

from app.models import Outbox
from app.schemas.month import MonthSavePayload
from app.services.auth import register_user
from app.services.month_save import submit_month_save
from app.services.outbox import relay_outbox
from tests.conftest import month_payload


class FakeSender:
    def __init__(self, fail_after: int | None = None) -> None:
        self.sent: list[dict] = []
        self.fail_after = fail_after

    def send(self, *, subject, body, message_id, session_id=None) -> None:
        if self.fail_after is not None and len(self.sent) >= self.fail_after:
            raise RuntimeError("service bus unavailable")
        self.sent.append(
            {"subject": subject, "body": body, "message_id": message_id, "session_id": session_id}
        )


def seed(db, *, month: str = "2026-11-01") -> tuple[uuid.UUID, uuid.UUID]:
    user = register_user(db, "relay@example.com", "StrongPass123!")["user"]
    assert isinstance(user, dict)
    user_id = uuid.UUID(user["id"])
    key = uuid.uuid4()
    submit_month_save(
        db,
        user_id=user_id,
        idempotency_key=key,
        payload=MonthSavePayload.model_validate(month_payload(month=month)),
    )
    db.commit()
    return key, user_id


def test_relay_publishes_once_and_marks_rows_published(db) -> None:
    key, user_id = seed(db)  # user.registered + month.save
    sender = FakeSender()

    assert relay_outbox(db, sender) == 2
    assert relay_outbox(db, sender) == 0  # nothing left: no duplicate publish

    month_save = next(m for m in sender.sent if m["subject"] == "month.save")
    assert month_save["message_id"] == str(key)  # topic duplicate detection keys on this
    assert month_save["session_id"] == str(user_id)  # per-user ordering, not per-month
    assert "password" not in month_save["body"]


def test_relay_uses_same_session_for_different_months_of_one_user(db) -> None:
    """Session id must be user-only: `_upsert_accounts` mutates account rows shared across all
    of a user's months, so two different-month saves for the same user must still serialize.
    """
    key, user_id = seed(db, month="2026-11-01")
    key2 = uuid.uuid4()
    submit_month_save(
        db,
        user_id=user_id,
        idempotency_key=key2,
        payload=MonthSavePayload.model_validate(month_payload(month="2026-12-01")),
    )
    db.commit()

    sender = FakeSender()
    relay_outbox(db, sender, batch_size=10)

    month_saves = [m for m in sender.sent if m["subject"] == "month.save"]
    assert len(month_saves) == 2
    assert {m["message_id"] for m in month_saves} == {str(key), str(key2)}
    assert month_saves[0]["session_id"] == month_saves[1]["session_id"] == str(user_id)


def test_relay_keeps_rows_pending_when_service_bus_is_down(db) -> None:
    seed(db)

    assert relay_outbox(db, FakeSender(fail_after=0)) == 0
    pending = db.scalars(select(Outbox).where(Outbox.published_at.is_(None))).all()
    assert len(pending) == 2  # still there, retried on the next relay run
    assert relay_outbox(db, FakeSender()) == 2
