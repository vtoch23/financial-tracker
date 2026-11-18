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


def seed(db) -> uuid.UUID:
    user = register_user(db, "relay@example.com", "StrongPass123!")["user"]
    assert isinstance(user, dict)
    user_id = uuid.UUID(user["id"])
    key = uuid.uuid4()
    submit_month_save(
        db,
        user_id=user_id,
        idempotency_key=key,
        payload=MonthSavePayload.model_validate(month_payload()),
    )
    db.commit()
    return key


def test_relay_publishes_once_and_marks_rows_published(db) -> None:
    key = seed(db)  # user.registered + month.save
    sender = FakeSender()

    assert relay_outbox(db, sender) == 2
    assert relay_outbox(db, sender) == 0  # nothing left: no duplicate publish

    month_save = next(m for m in sender.sent if m["subject"] == "month.save")
    assert month_save["message_id"] == str(key)  # topic duplicate detection keys on this
    assert month_save["session_id"].endswith(":2026-11-01")  # per user+month ordering
    assert "password" not in month_save["body"]


def test_relay_keeps_rows_pending_when_service_bus_is_down(db) -> None:
    seed(db)

    assert relay_outbox(db, FakeSender(fail_after=0)) == 0
    pending = db.scalars(select(Outbox).where(Outbox.published_at.is_(None))).all()
    assert len(pending) == 2  # still there, retried on the next relay run
    assert relay_outbox(db, FakeSender()) == 2
