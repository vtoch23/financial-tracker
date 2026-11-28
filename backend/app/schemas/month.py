"""Typed contract for the month.save command (camelCase on the wire, pence everywhere)."""

from __future__ import annotations

from datetime import date
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator
from pydantic.alias_generators import to_camel

from app.services.summary import (
    BALANCE_KEYS,
    DIRECTIONS,
    custom_pot_key,
    deposit_balance_key,
    is_custom_pot_balance,
    is_deposit_balance,
)

MAX_PENCE = 10**12
KEY_PATTERN = r"^[a-z0-9_]{1,64}$"


class WireModel(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, extra="forbid")


class AccountIn(WireModel):
    id: UUID
    name: str = Field(min_length=1, max_length=80)
    kind: Literal["current", "savings", "credit_card", "cash", "investments"] = "current"
    position: int = Field(default=0, ge=0)
    funded_by_account_id: UUID | None = None


class EntryIn(WireModel):
    # "deposit" is a money-in line on an account that holds money put aside: it says where money
    # an expense has already moved then went. It changes no total of its own.
    # "transfer" is the "Deposit" line a funded account has: how much moves in from the
    # account funding it, typed directly by the user. Like a deposit it changes no total, and the
    # frontend is what adds it to the funding account's own outgoing — the backend only stores it.
    kind: Literal["income", "expense", "deposit", "transfer"]
    key: str = Field(pattern=KEY_PATTERN)
    label: str = Field(min_length=1, max_length=80)
    amount_pence: int = Field(ge=0, le=MAX_PENCE)
    account_id: UUID
    is_custom: bool = False
    position: int = Field(default=0, ge=0)
    # meta.countsToward names a total this line moves; meta.countsTowardDirection ("add" or
    # "subtract") says which way, overriding the total's own direction.
    meta: dict[str, str | int | bool | None] = Field(default_factory=dict)

    @field_validator("meta")
    @classmethod
    def _check_counts_toward(cls, meta: dict[str, str | int | bool | None]):
        target = meta.get("countsToward")
        if target is not None and not (
            isinstance(target, str) and (target in BALANCE_KEYS or is_custom_pot_balance(target))
        ):
            raise ValueError(f"countsToward must be one of {sorted(BALANCE_KEYS)}, or a pot")
        direction = meta.get("countsTowardDirection")
        if direction is not None and direction not in DIRECTIONS:
            raise ValueError("countsTowardDirection must be add or subtract")
        return meta


class BalanceIn(WireModel):
    # One of the built-in totals, or `deposits_<account id>`: one account's own total, which
    # its money-in lines build up and which carries forward like any other pot.
    key: str = Field(pattern=KEY_PATTERN)
    label: str = Field(min_length=1, max_length=80)
    # Signed: an overpaid credit card is a legitimate negative balance.
    base_pence: int = Field(ge=-MAX_PENCE, le=MAX_PENCE)
    # True when the user typed this starting balance (source of truth: never overwritten).
    base_is_manual: bool = False
    # Interest the debt charges, in basis points a year: 291 is 2.91%, 0 charges none.
    annual_rate_bp: int = Field(default=0, ge=0, le=10_000)


class TotalsIn(WireModel):
    income_pence: int
    outgoing_pence: int
    remaining_pence: int


class MonthSavePayload(WireModel):
    month: date
    revision: int = Field(ge=1)
    schema_version: Literal[1] = 1
    accounts: list[AccountIn] = Field(min_length=1, max_length=50)
    entries: list[EntryIn] = Field(max_length=500)
    balances: list[BalanceIn] = Field(max_length=50)
    client_totals: TotalsIn | None = None

    @model_validator(mode="after")
    def _check_integrity(self) -> MonthSavePayload:
        if self.month.day != 1:
            raise ValueError("month must be the first day of the month")

        account_ids = {a.id for a in self.accounts}
        if len(account_ids) != len(self.accounts):
            raise ValueError("duplicate account ids")
        if len({a.name.strip().lower() for a in self.accounts}) != len(self.accounts):
            raise ValueError("account names must be unique")

        # Any account may fund any other, and a chain is fine (the current account tops up the
        # card, which tops up the savings pot): each link's own "Deposit" figure is typed in
        # independently. The one shape that cannot work is a loop, where funding never bottoms out
        # at an account that pays for itself.
        funded = {a.id: a.funded_by_account_id for a in self.accounts if a.funded_by_account_id}
        for account_id, source_id in funded.items():
            if source_id == account_id:
                raise ValueError("an account cannot fund itself")
            if source_id not in account_ids:
                raise ValueError("funding account is not part of this month")
        for start in funded:
            node, seen = start, set()
            while node in funded:
                if node in seen:
                    raise ValueError("accounts cannot fund each other in a loop")
                seen.add(node)
                node = funded[node]

        entry_keys = [(e.kind, e.key) for e in self.entries]
        if len(set(entry_keys)) != len(entry_keys):
            raise ValueError("duplicate entry keys")
        if any(e.account_id not in account_ids for e in self.entries):
            raise ValueError("entry references an unknown account")

        balance_keys = [b.key for b in self.balances]
        if len(set(balance_keys)) != len(balance_keys):
            raise ValueError("duplicate balance keys")
        # A per-account total belongs to one of this month's accounts; a key naming an account
        # that is not here would carry forward for ever with nothing to feed it. The account's kind
        # is not checked: changing a kind must not strand a total the account already holds.
        pot_of = {deposit_balance_key(a): a for a in account_ids}
        for key in balance_keys:
            if is_deposit_balance(key) and key not in pot_of:
                raise ValueError("balance names an unknown account")

        # A pot made with "Accumulate in Month totals" belongs to one of this month's entries, the
        # one whose key it names; a key naming no entry here would carry forward for ever with
        # nothing left that could ever feed it again.
        entry_pot_keys = {custom_pot_key(e.key) for e in self.entries}
        for key in balance_keys:
            if is_custom_pot_balance(key) and key not in entry_pot_keys:
                raise ValueError("balance names an unknown entry")
        return self
