from fastapi.testclient import TestClient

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
    assert "token" in body

    login_response = client.post(
        "/api/auth/login",
        json={"email": "user@example.com", "password": "StrongPass123!"},
    )

    assert login_response.status_code == 200
    login_body = login_response.json()
    assert login_body["user"]["email"] == "user@example.com"
    assert "token" in login_body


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
