import uuid

from sqlalchemy import select

from app.models import Outbox
from app.services.auth import register_user
from app.services.outbox import relay_outbox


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
    """One outbox row: a fresh user's own `user.registered` event. month.save is synchronous now
    and never writes to the outbox at all (see `services/month_save.py`), so there is nothing
    left here to seed on its behalf.
    """
    user = register_user(db, "relay@example.com", "StrongPass123!")["user"]
    assert isinstance(user, dict)
    return uuid.UUID(user["id"])


def test_relay_publishes_once_and_marks_rows_published(db) -> None:
    seed(db)
    sender = FakeSender()

    assert relay_outbox(db, sender) == 1
    assert relay_outbox(db, sender) == 0  # nothing left: no duplicate publish

    [sent] = sender.sent
    assert sent["subject"] == "user.registered"
    assert sent["session_id"] is None  # per-user sessions were a month.save-only concern
    assert "password" not in sent["body"]


def test_relay_keeps_rows_pending_when_service_bus_is_down(db) -> None:
    seed(db)

    assert relay_outbox(db, FakeSender(fail_after=0)) == 0
    pending = db.scalars(select(Outbox).where(Outbox.published_at.is_(None))).all()
    assert len(pending) == 1  # still there, retried on the next relay run
    assert relay_outbox(db, FakeSender()) == 1
