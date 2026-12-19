import asyncio
import uuid

import pytest

from app.config import settings
from app.main import _relay_outbox_periodically
from tests.conftest import month_payload

CREDS = {"email": "api@example.com", "password": "StrongPass123!"}


def auth(client) -> dict:
    token = client.post("/api/auth/register", json=CREDS).json()["access_token"]
    return {"Authorization": f"Bearer {token}"}


def test_health(client) -> None:
    assert client.get("/health").json() == {"status": "ok", "service": "finance-tracker-backend"}


def test_register_login_and_duplicate(client) -> None:
    response = client.post("/api/auth/register", json=CREDS)
    assert response.status_code == 201
    assert "password" not in response.text
    assert client.post("/api/auth/register", json=CREDS).status_code == 400
    assert client.post("/api/auth/login", json=CREDS).status_code == 200
    assert (
        client.post("/api/auth/login", json={**CREDS, "password": "wrong-password"}).status_code
        == 401
    )


def test_save_month_returns_202_and_command_is_already_resolved(client) -> None:
    """Saving is synchronous now (FIT-15): no outbox row, no job, so the command the response
    names is already resolved by the time the first poll of it happens."""
    headers = auth(client)
    key = str(uuid.uuid4())

    response = client.post(
        "/api/months/2026-11/save",
        json=month_payload(),
        headers={**headers, "Idempotency-Key": key},
    )
    assert response.status_code == 202
    assert response.json() == {"commandId": key, "status": "succeeded"}

    # Re-submitting the same Idempotency-Key returns the same, already-resolved command.
    again = client.post(
        "/api/months/2026-11/save",
        json=month_payload(),
        headers={**headers, "Idempotency-Key": key},
    )
    assert again.status_code == 202
    assert again.json() == {"commandId": key, "status": "succeeded"}

    assert client.get(f"/api/commands/{key}", headers=headers).json()["status"] == "succeeded"


def _relay_loop_tasks() -> list[asyncio.Task]:
    """Picks the periodic relay task out of whatever else is running, by coroutine name."""
    return [t for t in asyncio.all_tasks() if getattr(t.get_coro(), "__name__", None) == "_relay_outbox_periodically"]


def test_register_eagerly_relays_the_outbox_in_servicebus_mode(client, monkeypatch) -> None:
    """The background task added for latency (FIT-15) must fire relay_outbox itself, not just
    rely on the in-process periodic sweep (`_relay_outbox_periodically`) — without touching a
    real Service Bus connection. month.save no longer writes to the outbox at all (it's
    synchronous), so this is exercised through registration's own user.registered event instead.
    """
    calls = []
    monkeypatch.setattr(settings, "relay_eagerly_enabled", True)
    monkeypatch.setattr("app.main.TopicSender", lambda: object())
    monkeypatch.setattr(
        "app.main.relay_outbox", lambda db, sender: calls.append(sender) or 0
    )

    response = client.post("/api/auth/register", json=CREDS)

    assert response.status_code == 201
    assert len(calls) == 1  # one eager relay triggered, for registration's own outbox row


async def test_periodic_relay_ticks_on_the_configured_interval(monkeypatch) -> None:
    """The in-process sweep that replaces caj-relay's cron (FIT-15 follow-up) must actually call
    `relay_outbox` once per interval, without touching a real Service Bus connection."""
    calls = []
    monkeypatch.setattr("app.main.TopicSender", lambda: object())
    monkeypatch.setattr("app.main.relay_outbox", lambda db, sender: calls.append(sender) or 0)
    monkeypatch.setattr("app.main._RELAY_SWEEP_INTERVAL_SECONDS", 0)

    task = asyncio.create_task(_relay_outbox_periodically())
    for _ in range(3):  # give the tight loop (interval patched to 0) a few scheduler turns
        await asyncio.sleep(0)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task

    assert len(calls) >= 1


async def test_periodic_relay_survives_a_failed_tick(monkeypatch) -> None:
    """One bad tick (e.g. Service Bus briefly unreachable) must not kill the loop — the whole
    point of a safety net is that the next tick, a minute later, tries again."""
    calls = []

    def _fail_once(db, sender):
        calls.append(sender)
        if len(calls) == 1:
            raise RuntimeError("service bus unavailable")
        return 0

    monkeypatch.setattr("app.main.TopicSender", lambda: object())
    monkeypatch.setattr("app.main.relay_outbox", _fail_once)
    monkeypatch.setattr("app.main._RELAY_SWEEP_INTERVAL_SECONDS", 0)

    task = asyncio.create_task(_relay_outbox_periodically())
    for _ in range(3):
        await asyncio.sleep(0)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task

    assert len(calls) >= 2  # the failing first tick didn't stop a second one from happening


async def test_lifespan_starts_the_relay_loop_only_in_servicebus_mode(monkeypatch) -> None:
    """Local dev ("inprocess") delivers synchronously and has no broker to relay to; the sweep
    must not even start there, mirroring `_deliver_locally`'s own mode-gating."""
    from app.main import app, lifespan

    monkeypatch.setattr(settings, "messaging_mode", "inprocess")
    async with lifespan(app):
        assert _relay_loop_tasks() == []


async def test_lifespan_starts_and_cleanly_cancels_the_relay_loop(monkeypatch) -> None:
    """In "servicebus" mode the sweep must start on startup and be cancelled, not leaked, when
    the app shuts down."""
    from app.main import app, lifespan

    monkeypatch.setattr(settings, "messaging_mode", "servicebus")
    monkeypatch.setattr("app.main.TopicSender", lambda: object())
    monkeypatch.setattr("app.main.relay_outbox", lambda db, sender: 0)
    monkeypatch.setattr("app.main._RELAY_SWEEP_INTERVAL_SECONDS", 0)

    async with lifespan(app):
        tasks = _relay_loop_tasks()
        assert len(tasks) == 1
        relay_task = tasks[0]

    assert relay_task.cancelled() or relay_task.done()


def test_save_month_requires_auth_and_valid_payload(client) -> None:
    key = {"Idempotency-Key": str(uuid.uuid4())}
    assert (
        client.post("/api/months/2026-11/save", json=month_payload(), headers=key).status_code
        == 401
    )

    headers = {**auth(client), **key}
    bad = month_payload()
    bad["entries"][0]["amountPence"] = -1
    assert client.post("/api/months/2026-11/save", json=bad, headers=headers).status_code == 422
    assert (
        client.post("/api/months/2026-12/save", json=month_payload(), headers=headers).status_code
        == 422
    )


def test_commands_are_private_to_their_owner(client) -> None:
    headers = auth(client)
    key = str(uuid.uuid4())
    client.post(
        "/api/months/2026-11/save",
        json=month_payload(),
        headers={**headers, "Idempotency-Key": key},
    )

    other = client.post(
        "/api/auth/register", json={"email": "other@example.com", "password": "StrongPass123!"}
    ).json()
    other_headers = {"Authorization": f"Bearer {other['access_token']}"}
    assert client.get(f"/api/commands/{key}", headers=other_headers).status_code == 404


def test_get_month_returns_404_when_not_saved(client) -> None:
    assert client.get("/api/months/2026-11", headers=auth(client)).status_code == 404


def test_get_month_returns_its_own_frozen_accounts_not_the_live_catalogue(client) -> None:
    """The reported bug (FIT-16): GET used to read the *live* global account list, so removing an
    account from a later month's layout made it vanish from an earlier, already-saved month's
    response too. November's own saved snapshot must still show "Monzo" after December's save
    drops it — and the JSON shape (`id`/`name`/`kind`/`currency`, in array order) is unchanged."""
    headers = auth(client)
    monzo_id = str(uuid.uuid4())
    november = month_payload()
    november["accounts"].append({"id": monzo_id, "name": "Monzo", "kind": "current"})
    client.post(
        "/api/months/2026-11/save",
        json=november,
        headers={**headers, "Idempotency-Key": str(uuid.uuid4())},
    )

    december = month_payload(month="2026-12-01", revision=1)  # Monzo dropped from the layout
    client.post(
        "/api/months/2026-12/save",
        json=december,
        headers={**headers, "Idempotency-Key": str(uuid.uuid4())},
    )

    nov_accounts = client.get("/api/months/2026-11", headers=headers).json()["accounts"]
    assert {a["id"] for a in nov_accounts} == {a["id"] for a in november["accounts"]}
    assert all(set(a) == {"id", "name", "kind", "currency"} for a in nov_accounts)  # shape
    assert any(
        a["id"] == monzo_id
        and a["name"] == "Monzo"
        and a["kind"] == "current"
        and a["currency"] == "GBP"
        for a in nov_accounts
    )

    dec_accounts = client.get("/api/months/2026-12", headers=headers).json()["accounts"]
    assert all(a["id"] != monzo_id for a in dec_accounts)  # December never had it


def test_cross_currency_transfer_fields_round_trip_through_save_and_get(client) -> None:
    """A reopened month must show back the destination amount and reference rate the user typed,
    not lose them — the frontend's whole point in storing them (Phase 2 of multi-currency
    accounts)."""
    headers = auth(client)
    euro_account = str(uuid.uuid4())
    payload = month_payload()
    payload["accounts"].append({"id": euro_account, "name": "N26", "currency": "EUR"})
    payload["entries"].append(
        {
            "kind": "transfer",
            "key": "transfer_eur",
            "label": "Deposit",
            "amountPence": 10000,
            "accountId": euro_account,
            "sourceAccountId": payload["accounts"][0]["id"],
            "destAmountPence": 11667,
            "fxRateMicros": 1166700,
        }
    )
    client.post(
        "/api/months/2026-11/save",
        json=payload,
        headers={**headers, "Idempotency-Key": str(uuid.uuid4())},
    )

    entries = client.get("/api/months/2026-11", headers=headers).json()["entries"]
    transfer = next(e for e in entries if e["key"] == "transfer_eur")
    assert (transfer["destAmountPence"], transfer["fxRateMicros"]) == (11667, 1166700)
    # Every other line never set either, and must read back null, not a missing key.
    other = next(e for e in entries if e["key"] != "transfer_eur")
    assert (other["destAmountPence"], other["fxRateMicros"]) == (None, None)


def test_refresh_issues_new_tokens(client) -> None:
    tokens = client.post("/api/auth/register", json=CREDS).json()
    ok = client.post("/api/auth/refresh", json={"refresh_token": tokens["refresh_token"]})
    assert ok.status_code == 200
    # An access token is not accepted as a refresh token.
    bad = client.post("/api/auth/refresh", json={"refresh_token": tokens["access_token"]})
    assert bad.status_code == 401
