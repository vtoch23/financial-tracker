import jwt
from fastapi.testclient import TestClient

from app.config import settings
from app.main import app

client = TestClient(app)


def test_register_and_login_user() -> None:
    register_response = client.post(
        "/api/auth/register",
        json={"email": "user@example.com", "password": "StrongPass123!"},
    )

    assert register_response.status_code == 201
    body = register_response.json()
    assert body["user"]["email"] == "user@example.com"
    assert "access_token" in body
    assert "refresh_token" in body

    login_response = client.post(
        "/api/auth/login",
        json={"email": "user@example.com", "password": "StrongPass123!"},
    )

    assert login_response.status_code == 200
    login_body = login_response.json()
    assert login_body["user"]["email"] == "user@example.com"
    assert "access_token" in login_body
    assert "refresh_token" in login_body


def test_login_rejects_invalid_password() -> None:
    client.post(
        "/api/auth/register",
        json={"email": "invalid@example.com", "password": "StrongPass123!"},
    )

    response = client.post(
        "/api/auth/login",
        json={"email": "invalid@example.com", "password": "wrong-password"},
    )

    assert response.status_code == 401
    assert response.json()["detail"]["message"] == "Invalid email or password"


def test_refresh_token_and_protected_action() -> None:
    register_response = client.post(
        "/api/auth/register",
        json={"email": "refresh@example.com", "password": "StrongPass123!"},
    )
    assert register_response.status_code == 201

    tokens = register_response.json()
    access_token = tokens["access_token"]
    refresh_token = tokens["refresh_token"]

    refresh_response = client.post(
        "/api/auth/refresh",
        json={"refresh_token": refresh_token},
    )
    assert refresh_response.status_code == 200
    refreshed = refresh_response.json()
    assert refreshed["access_token"]
    assert refreshed["refresh_token"]

    action_response = client.post(
        "/api/actions/bill.add",
        headers={"Authorization": f"Bearer {access_token}"},
        json={"amount": 99.99, "category": "utilities"},
    )

    assert action_response.status_code == 200
    body = action_response.json()
    decoded = jwt.decode(access_token, settings.jwt_secret, algorithms=[settings.jwt_algorithm])
    assert body["user_id"] == int(decoded["sub"])
    assert body["result"]["action"] == "bill.add"

    no_token_response = client.post(
        "/api/actions/bill.add",
        json={"amount": 5, "category": "test"},
    )
    assert no_token_response.status_code == 401
