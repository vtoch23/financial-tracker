from __future__ import annotations

import hashlib
import hmac
import os
from datetime import datetime, timedelta, timezone

import jwt

from app.config import settings

_USERS: dict[str, dict[str, str | int]] = {}


def _hash_password(password: str) -> str:
    salt = os.urandom(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, 100_000)
    return f"{salt.hex()}:{digest.hex()}"


def _verify_password(password: str, stored_hash: str) -> bool:
    salt_hex, expected_hex = stored_hash.split(":", 1)
    salt = bytes.fromhex(salt_hex)
    derived = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, 100_000)
    return hmac.compare_digest(derived.hex(), expected_hex)


def _create_token(user_id: int, email: str) -> str:
    payload = {
        "sub": str(user_id),
        "email": email,
        "exp": datetime.now(timezone.utc) + timedelta(hours=24),
        "iat": datetime.now(timezone.utc),
    }
    return jwt.encode(payload, settings.jwt_secret, algorithm="HS256")


def register_user(email: str, password: str) -> dict[str, object]:
    normalized_email = email.strip().lower()
    if normalized_email in _USERS:
        raise ValueError("User already exists")

    user_id = len(_USERS) + 1
    user = {
        "id": user_id,
        "email": normalized_email,
        "password_hash": _hash_password(password),
    }
    _USERS[normalized_email] = user
    return {"user": {"id": user_id, "email": normalized_email}, "token": _create_token(user_id, normalized_email)}


def authenticate_user(email: str, password: str) -> dict[str, object] | None:
    normalized_email = email.strip().lower()
    user = _USERS.get(normalized_email)
    if user is None:
        return None

    if not _verify_password(password, str(user["password_hash"])):
        return None

    return {"user": {"id": user["id"], "email": normalized_email}, "token": _create_token(int(user["id"]), normalized_email)}
