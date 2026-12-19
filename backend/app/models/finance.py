from __future__ import annotations

import uuid
from datetime import date, datetime
from typing import Any

from sqlalchemy import (
    JSON,
    BigInteger,
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Integer,
    String,
    Text,
    UniqueConstraint,
    Uuid,
    func,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base

# JSONB on Postgres, plain JSON elsewhere (SQLite in unit tests).
JsonType = JSON().with_variant(JSONB(), "postgresql")


def _uuid_pk() -> Mapped[uuid.UUID]:
    return mapped_column(Uuid, primary_key=True, default=uuid.uuid4)


def _now() -> Mapped[datetime]:
    return mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class User(Base):
    __tablename__ = "users"
    __table_args__ = (CheckConstraint("email = lower(email)", name="ck_users_email_lower"),)

    id: Mapped[uuid.UUID] = _uuid_pk()
    # Always stored lower-case so a plain unique index behaves case-insensitively.
    email: Mapped[str] = mapped_column(String(255), unique=True, nullable=False)
    password_hash: Mapped[str] = mapped_column(String(255), nullable=False)
    created_at: Mapped[datetime] = _now()


class Account(Base):
    """A place money goes in or out of (Barclays current account, credit card, ...)."""

    __tablename__ = "accounts"
    __table_args__ = (
        UniqueConstraint("user_id", "name", name="uq_accounts_user_name"),
        CheckConstraint(
            "kind IN ('current','savings','credit','cash','investments','mortgage')",
            name="ck_accounts_kind",
        ),
        CheckConstraint("currency IN ('GBP','EUR','USD')", name="ck_accounts_currency"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True)  # client-generated
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(80), nullable=False)
    kind: Mapped[str] = mapped_column(String(16), nullable=False, default="current")
    # No conversion arithmetic reads this yet (Phase 1) — every amount on the account stays in its
    # own currency until a later phase adds a user-entered rate for a cross-currency transfer.
    currency: Mapped[str] = mapped_column(String(3), nullable=False, default="GBP")
    position: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")


class Month(Base):
    """One saved (or carried-forward draft) month. Totals are frozen at save time."""

    __tablename__ = "months"
    __table_args__ = (
        UniqueConstraint("user_id", "month", name="uq_months_user_month"),
        CheckConstraint("status IN ('draft','saved')", name="ck_months_status"),
    )

    id: Mapped[uuid.UUID] = _uuid_pk()
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), nullable=False, index=True)
    month: Mapped[date] = mapped_column(Date, nullable=False)  # always the 1st
    status: Mapped[str] = mapped_column(String(8), nullable=False, default="draft")
    revision: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    schema_version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    total_income_pence: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    total_outgoing_pence: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    remaining_pence: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    last_idempotency_key: Mapped[uuid.UUID | None] = mapped_column(Uuid, nullable=True)
    saved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class MonthEntry(Base):
    """An income, expense, deposit or transfer line. Custom fields are rows with is_custom = true.

    A *deposit* is a money-in line on an account that holds money put aside (savings or
    investments): it records where money an expense has already moved then went. It takes nothing
    off the month — counting it would take the same money off twice — so it is a separate kind.
    What it does feed is the account's own carried total, `deposits_<account id>`, which builds up
    month by month.

    A *transfer* is a "Deposit" line: how much moves in from the account named in its own
    `source_account_id`, typed directly rather than derived. An account may hold several, each
    with its own source, added with "+ Deposit". It changes no total either, for the same reason a
    deposit does not; the per-account math that adds it to the funding account's own outgoing
    lives in the frontend only (see month-calc.ts), same as every other per-account figure.
    """

    __tablename__ = "month_entries"
    __table_args__ = (
        UniqueConstraint("month_id", "key", name="uq_month_entries_month_key"),
        CheckConstraint(
            "kind IN ('income','expense','deposit','transfer')", name="ck_month_entries_kind"
        ),
        CheckConstraint("amount_pence >= 0", name="ck_month_entries_amount"),
        CheckConstraint(
            "dest_amount_pence IS NULL OR dest_amount_pence >= 0",
            name="ck_month_entries_dest_amount",
        ),
        CheckConstraint(
            "fx_rate_micros IS NULL OR fx_rate_micros >= 1", name="ck_month_entries_fx_rate"
        ),
    )

    id: Mapped[uuid.UUID] = _uuid_pk()
    month_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("months.id", ondelete="CASCADE"), nullable=False, index=True
    )
    kind: Mapped[str] = mapped_column(String(8), nullable=False)
    key: Mapped[str] = mapped_column(String(64), nullable=False)  # stable slug, survives renames
    label: Mapped[str] = mapped_column(String(80), nullable=False)
    is_custom: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    amount_pence: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    account_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("accounts.id"), nullable=False)
    position: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    meta: Mapped[dict[str, Any]] = mapped_column(JsonType, nullable=False, default=dict)
    # A transfer-kind line's own funder: which account its Deposit money comes from. Null on
    # every other kind, and on a transfer line nobody has picked a source for yet.
    source_account_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("accounts.id"), nullable=True
    )
    # Phase 2 of multi-currency accounts: only set on a cross-currency transfer, where the user
    # types both sides directly rather than one being derived from the other (see
    # `EntryIn.dest_amount_pence`). Null on every other line, and on a same-currency transfer.
    dest_amount_pence: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    # Reference-only exchange rate, never read by `calculate_month` or anything else — see
    # `EntryIn.fx_rate_micros` for the scale.
    fx_rate_micros: Mapped[int | None] = mapped_column(BigInteger, nullable=True)


class MonthBalance(Base):
    """Carried-forward pot: savings, tax_saved, credit_card, mortgage, or one account's own total
    (`deposits_<account id>`, built up by the money-in lines paid into that account)."""

    __tablename__ = "month_balances"
    # No sign constraint on delta_pence: a movement is signed, so a line may pay a pot down.

    month_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("months.id", ondelete="CASCADE"), primary_key=True
    )
    key: Mapped[str] = mapped_column(String(64), primary_key=True)
    label: Mapped[str] = mapped_column(String(80), nullable=False)
    base_pence: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    delta_pence: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    final_pence: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    # True when the user typed this starting balance: it is the source of truth, so carrying
    # forward and edits to earlier months never overwrite it.
    base_is_manual: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default="false"
    )
    # Interest the debt charges, in basis points a year (291 = 2.91%), 0 for one charging none.
    # A payment covers the month's interest first; only what is left comes off what is owed.
    annual_rate_bp: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default="0"
    )
    # Account the money moves out of (e.g. the Barclays account paying the card).
    account_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("accounts.id"), nullable=True)


class MonthAccount(Base):
    """One month's own snapshot of the accounts it was saved with.

    `Account` is the live, global catalogue a user picks from when building the *current* or a
    future draft month; once a month is saved, this table is what a GET of it reads from, so a
    later rename, reorder, or removal of the global row — any of which can happen while editing a
    later month — can never change what an already-saved month showed. `name`/`kind`/`currency` are
    copied in rather than read live through `account_id`, the same reason `MonthBalance` keeps its
    own `label` rather than pointing at `UserField`: the identity this row names may not mean the
    same thing, or exist at all, by the time someone looks at this month again.
    """

    __tablename__ = "month_accounts"
    __table_args__ = (
        UniqueConstraint("month_id", "account_id", name="uq_month_accounts_month_account"),
        CheckConstraint(
            "kind IN ('current','savings','credit','cash','investments','mortgage')",
            name="ck_month_accounts_kind",
        ),
        CheckConstraint("currency IN ('GBP','EUR','USD')", name="ck_month_accounts_currency"),
    )

    id: Mapped[uuid.UUID] = _uuid_pk()
    month_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("months.id", ondelete="CASCADE"), nullable=False, index=True
    )
    account_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("accounts.id"), nullable=False)
    name: Mapped[str] = mapped_column(String(80), nullable=False)
    kind: Mapped[str] = mapped_column(String(16), nullable=False, default="current")
    currency: Mapped[str] = mapped_column(String(3), nullable=False, default="GBP")
    position: Mapped[int] = mapped_column(Integer, nullable=False, default=0)


class UserField(Base):
    """The user's own field definitions, used to pre-populate new months."""

    __tablename__ = "user_fields"
    __table_args__ = (UniqueConstraint("user_id", "kind", "key", name="uq_user_fields_key"),)

    id: Mapped[uuid.UUID] = _uuid_pk()
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), nullable=False, index=True)
    kind: Mapped[str] = mapped_column(String(8), nullable=False)
    key: Mapped[str] = mapped_column(String(64), nullable=False)
    label: Mapped[str] = mapped_column(String(80), nullable=False)
    default_account_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("accounts.id"), nullable=True
    )
    position: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    archived: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)


class Command(Base):
    """Status of an asynchronous request. id is the client's Idempotency-Key."""

    __tablename__ = "commands"
    __table_args__ = (
        CheckConstraint(
            "status IN ('pending','succeeded','superseded','failed')", name="ck_commands_status"
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), nullable=False, index=True)
    type: Mapped[str] = mapped_column(String(32), nullable=False)
    status: Mapped[str] = mapped_column(String(12), nullable=False, default="pending")
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = _now()
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class Inbox(Base):
    """Consumer-side idempotency: one row per (message, handler) already processed."""

    __tablename__ = "inbox"

    message_id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True)
    handler: Mapped[str] = mapped_column(String(64), primary_key=True)
    processed_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class Outbox(Base):
    """Producer-side reliability: written with the data, published by the relay."""

    __tablename__ = "outbox"

    id: Mapped[uuid.UUID] = _uuid_pk()
    type: Mapped[str] = mapped_column(String(32), nullable=False)
    payload: Mapped[dict[str, Any]] = mapped_column(JsonType, nullable=False)
    created_at: Mapped[datetime] = _now()
    published_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
