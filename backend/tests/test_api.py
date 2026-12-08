import uuid

from app.config import settings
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


def test_save_month_returns_202_and_command_is_pollable(client) -> None:
    headers = auth(client)
    key = str(uuid.uuid4())

    response = client.post(
        "/api/months/2026-11/save",
        json=month_payload(),
        headers={**headers, "Idempotency-Key": key},
    )
    assert response.status_code == 202
    assert response.json() == {"commandId": key, "status": "pending"}

    again = client.post(
        "/api/months/2026-11/save",
        json=month_payload(),
        headers={**headers, "Idempotency-Key": key},
    )
    assert again.status_code == 202

    assert client.get(f"/api/commands/{key}", headers=headers).json()["status"] == "pending"


def test_save_month_eagerly_relays_the_outbox_in_servicebus_mode(
    client, monkeypatch
) -> None:
    """The background task added for latency (FIT-15) must fire relay_outbox itself, not just
    rely on the once-a-minute cron — without touching a real Service Bus connection.
    """
    headers = auth(client)  # registers first, so its own eager relay doesn't count below

    calls = []
    monkeypatch.setattr(settings, "relay_eagerly_enabled", True)
    monkeypatch.setattr("app.main.TopicSender", lambda: object())
    monkeypatch.setattr(
        "app.main.relay_outbox", lambda db, sender: calls.append(sender) or 0
    )

    response = client.post(
        "/api/months/2026-11/save",
        json=month_payload(),
        headers={**headers, "Idempotency-Key": str(uuid.uuid4())},
    )

    assert response.status_code == 202
    assert len(calls) == 1  # one eager relay triggered, for the save's own outbox row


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


def test_refresh_issues_new_tokens(client) -> None:
    tokens = client.post("/api/auth/register", json=CREDS).json()
    ok = client.post("/api/auth/refresh", json={"refresh_token": tokens["refresh_token"]})
    assert ok.status_code == 200
    # An access token is not accepted as a refresh token.
    bad = client.post("/api/auth/refresh", json={"refresh_token": tokens["access_token"]})
    assert bad.status_code == 401
