from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import VerificationError
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from typing_extensions import TypedDict

from app.config import settings
from app.models import Outbox, User
from app.services.month_save import build_envelope


class AuthenticatedUser(TypedDict):
    id: str
    email: str


_PASSWORD_HASHER = PasswordHasher()


def _create_token(user_id: uuid.UUID | str, email: str, *, token_type: str) -> str:
    now = datetime.now(UTC)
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


def _session_result(user: User) -> dict[str, object]:
    return {
        "user": {"id": str(user.id), "email": user.email},
        "access_token": _create_token(user.id, user.email, token_type="access"),
        "refresh_token": _create_token(user.id, user.email, token_type="refresh"),
    }


def register_user(db: Session, email: str, password: str) -> dict[str, object]:
    """Create the user and the `user.registered` outbox event in one transaction."""
    normalized_email = email.strip().lower()
    user = User(email=normalized_email, password_hash=_PASSWORD_HASHER.hash(password))
    db.add(user)
    try:
        db.flush()
    except IntegrityError as exc:
        db.rollback()
        raise ValueError("User already exists") from exc

    # No password, hash or token ever goes into an event.
    db.add(
        Outbox(
            type="user.registered",
            payload=build_envelope(
                "user.registered",
                correlation_id=uuid.uuid4(),
                user_id=user.id,
                payload={"email": user.email, "createdAt": datetime.now(UTC).isoformat()},
            ),
        )
    )
    db.commit()
    return _session_result(user)


def authenticate_user(db: Session, email: str, password: str) -> dict[str, object] | None:
    user = db.scalar(select(User).where(User.email == email.strip().lower()))
    if user is None:
        return None
    try:
        _PASSWORD_HASHER.verify(user.password_hash, password)
    except VerificationError:
        return None

    db.add(
        Outbox(
            type="user.logged_in",
            payload=build_envelope(
                "user.logged_in",
                correlation_id=uuid.uuid4(),
                user_id=user.id,
                payload={"at": datetime.now(UTC).isoformat()},
            ),
        )
    )
    db.commit()
    return _session_result(user)


def refresh_tokens(refresh_token: str) -> dict[str, str]:
    payload = _decode_token(refresh_token)
    if payload is None or payload.get("type") != "refresh":
        raise ValueError("Invalid refresh token")

    user_id = str(payload["sub"])
    email = str(payload["email"])
    return {
        "access_token": _create_token(user_id, email, token_type="access"),
        "refresh_token": _create_token(user_id, email, token_type="refresh"),
    }


def get_current_user_from_token(token: str) -> AuthenticatedUser | None:
    payload = _decode_token(token)
    if payload is None or payload.get("type") != "access":
        return None
    return {"id": str(payload["sub"]), "email": str(payload["email"])}
