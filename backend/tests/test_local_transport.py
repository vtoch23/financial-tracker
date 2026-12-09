import uuid

from sqlalchemy import func, select

from app.config import settings
from app.models import Command, MonthEntry, Outbox
from app.schemas.month import MonthSavePayload
from app.services.auth import register_user
from app.services.local_transport import deliver_pending
from app.services.month_save import submit_month_save
from tests.conftest import month_payload


def test_deliver_pending_processes_the_remaining_user_registered_event(session_factory) -> None:
    """month.save no longer writes to the outbox at all — `submit_month_save` resolves it
    synchronously, inline. `deliver_pending` is only left to pick up whatever a save's own user
    registration queued asynchronously (`user.registered`)."""
    with session_factory() as db:
        user = register_user(db, "local@example.com", "StrongPass123!")["user"]
        assert isinstance(user, dict)
        key = uuid.uuid4()
        submit_month_save(
            db,
            user_id=uuid.UUID(user["id"]),
            idempotency_key=key,
            payload=MonthSavePayload.model_validate(month_payload()),
        )
        db.commit()

        # Already resolved and persisted before `deliver_pending` is ever called.
        assert db.get(Command, key).status == "succeeded"
        # November's 7 lines, plus the 7 December's carried-forward draft starts with.
        assert db.scalar(select(func.count()).select_from(MonthEntry)) == 14

    assert deliver_pending(session_factory) == 1  # user.registered, the only outbox row left
    assert deliver_pending(session_factory) == 0  # nothing left: no duplicate delivery

    with session_factory() as db:
        assert (
            db.scalar(select(func.count()).select_from(Outbox).where(Outbox.published_at.is_(None)))
            == 0
        )


def test_inprocess_mode_makes_a_signed_in_save_persist(
    client, session_factory, monkeypatch
) -> None:
    monkeypatch.setattr(settings, "messaging_mode", "inprocess")
    monkeypatch.setattr("app.main.SessionLocal", session_factory)

    token = client.post(
        "/api/auth/register", json={"email": "inproc@example.com", "password": "StrongPass123!"}
    ).json()["access_token"]
    headers = {"Authorization": f"Bearer {token}"}
    key = str(uuid.uuid4())

    assert (
        client.post(
            "/api/months/2026-11/save",
            json=month_payload(),
            headers={**headers, "Idempotency-Key": key},
        ).status_code
        == 202
    )

    # Saving is synchronous now, so this doesn't depend on any background task having run — only
    # the registration's own user.registered event does (delivered via the patch above).
    assert client.get(f"/api/commands/{key}", headers=headers).json()["status"] == "succeeded"
    month = client.get("/api/months/2026-11", headers=headers).json()
    assert month["status"] == "saved"
    assert month["totals"]["remainingPence"] == 117000
    assert {e["key"] for e in month["entries"]} >= {"rent", "tax", "c_massage"}
    # next month is a carried-forward draft
    assert client.get("/api/months/2026-12", headers=headers).json()["status"] == "draft"
