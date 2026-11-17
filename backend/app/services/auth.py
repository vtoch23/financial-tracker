from __future__ import annotations

from datetime import datetime, timedelta, timezone

import jwt
from argon2 import PasswordHasher
from typing_extensions import TypedDict

from app.config import settings


class AuthenticatedUser(TypedDict):
    id: int
    email: str


_USERS: dict[str, dict[str, str | int]] = {}
_PASSWORD_HASHER = PasswordHasher()


def _create_token(user_id: int, email: str, *, token_type: str) -> str:
    now = datetime.now(timezone.utc)
    ttl_minutes = (
        settings.jwt_refresh_token_ttl_minutes
        if token_type == "refresh"
        else settings.jwt_access_token_ttl_minutes
    )
    payload = {
        "sub": str(user_id),
        "email": email,
        "type": token_type,
        "exp": now + timedelta(minutes=ttl_minutes),
        "iat": now,
    }
    return jwt.encode(payload, settings.jwt_secret, algorithm=settings.jwt_algorithm)


def _decode_token(token: str) -> dict | None:
    try:
        return jwt.decode(token, settings.jwt_secret, algorithms=[settings.jwt_algorithm])
    except (jwt.ExpiredSignatureError, jwt.InvalidTokenError):
        return None


def register_user(email: str, password: str) -> dict[str, object]:
    normalized_email = email.strip().lower()
    if normalized_email in _USERS:
        raise ValueError("User already exists")

    user_id = len(_USERS) + 1
    user = {
        "id": user_id,
        "email": normalized_email,
        "password_hash": _PASSWORD_HASHER.hash(password),
    }
    _USERS[normalized_email] = user
    access_token = _create_token(user_id, normalized_email, token_type="access")
    refresh_token = _create_token(user_id, normalized_email, token_type="refresh")
    return {
        "user": {"id": user_id, "email": normalized_email},
        "access_token": access_token,
        "refresh_token": refresh_token,
    }


def authenticate_user(email: str, password: str) -> dict[str, object] | None:
    normalized_email = email.strip().lower()
    user = _USERS.get(normalized_email)
    if user is None:
        return None

    try:
        if not _PASSWORD_HASHER.verify(str(user["password_hash"]), password):
            return None
    except Exception:
        return None

    access_token = _create_token(int(user["id"]), normalized_email, token_type="access")
    refresh_token = _create_token(int(user["id"]), normalized_email, token_type="refresh")
    return {
        "user": {"id": user["id"], "email": normalized_email},
        "access_token": access_token,
        "refresh_token": refresh_token,
    }


def refresh_tokens(refresh_token: str) -> dict[str, str]:
    payload = _decode_token(refresh_token)
    if payload is None or payload.get("type") != "refresh":
        raise ValueError("Invalid refresh token")

    user_id = int(payload["sub"])
    email = str(payload["email"])
    return {
        "access_token": _create_token(user_id, email, token_type="access"),
        "refresh_token": _create_token(user_id, email, token_type="refresh"),
    }


def get_current_user_from_token(token: str) -> AuthenticatedUser | None:
    payload = _decode_token(token)
    if payload is None or payload.get("type") != "access":
        return None

    return {"id": int(payload["sub"]), "email": str(payload["email"])}
