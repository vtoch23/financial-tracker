from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import VerificationError
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.config import settings
from app.models import User
from app.services.outbox import enqueue_event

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


def _token_pair(user_id: uuid.UUID | str, email: str) -> dict[str, str]:
    return {
        "access_token": _create_token(user_id, email, token_type="access"),
        "refresh_token": _create_token(user_id, email, token_type="refresh"),
    }


def _decode_token(token: str, *, token_type: str) -> dict | None:
    try:
        payload = jwt.decode(token, settings.jwt_secret, algorithms=[settings.jwt_algorithm])
    except jwt.InvalidTokenError:  # also covers expired tokens
        return None
    return payload if payload.get("type") == token_type else None


def _session(user: User) -> dict[str, object]:
    return {"user": {"id": str(user.id), "email": user.email}, **_token_pair(user.id, user.email)}


def register_user(db: Session, email: str, password: str) -> dict[str, object]:
    """Create the user and the `user.registered` outbox event in one transaction."""
    user = User(email=email.strip().lower(), password_hash=_PASSWORD_HASHER.hash(password))
    db.add(user)
    try:
        db.flush()
    except IntegrityError as exc:
        db.rollback()
        raise ValueError("User already exists") from exc

    # No password, hash or token ever goes into an event.
    enqueue_event(
        db,
        "user.registered",
        user_id=user.id,
        payload={"email": user.email, "createdAt": datetime.now(UTC).isoformat()},
    )
    db.commit()
    return _session(user)


def authenticate_user(db: Session, email: str, password: str) -> dict[str, object] | None:
    user = db.scalar(select(User).where(User.email == email.strip().lower()))
    if user is None:
        return None
    try:
        _PASSWORD_HASHER.verify(user.password_hash, password)
    except VerificationError:
        return None

    enqueue_event(
        db, "user.logged_in", user_id=user.id, payload={"at": datetime.now(UTC).isoformat()}
    )
    db.commit()
    return _session(user)


def refresh_tokens(refresh_token: str) -> dict[str, str]:
    payload = _decode_token(refresh_token, token_type="refresh")
    if payload is None:
        raise ValueError("Invalid refresh token")
    return _token_pair(payload["sub"], payload["email"])


def user_id_from_access_token(token: str) -> uuid.UUID | None:
    payload = _decode_token(token, token_type="access")
    return uuid.UUID(payload["sub"]) if payload else None
