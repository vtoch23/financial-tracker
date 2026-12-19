"""Typed contract for the month.save command (camelCase on the wire, pence everywhere)."""

from __future__ import annotations

from datetime import date
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator
from pydantic.alias_generators import to_camel

from app.services.summary import (
    DIRECTIONS,
    custom_pot_key,
    deposit_balance_key,
    is_custom_pot_balance,
    is_deposit_balance,
    is_known_balance,
)

MAX_PENCE = 10**12
KEY_PATTERN = r"^[a-z0-9_]{1,64}$"


class WireModel(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, extra="forbid")


class AccountIn(WireModel):
    id: UUID
    name: str = Field(min_length=1, max_length=80)
    kind: Literal["current", "savings", "credit", "cash", "investments", "mortgage"] = (
        "current"
    )
    # Phase 1 of multi-currency accounts: no conversion math anywhere yet, just the label.
    currency: Literal["GBP", "EUR", "USD"] = "GBP"
    position: int = Field(default=0, ge=0)


class EntryIn(WireModel):
    # "deposit" is a money-in line on an account that holds money put aside: it says where money
    # an expense has already moved then went. It changes no total of its own.
    # "transfer" is a "Deposit" line: how much moves in from the account named in its own
    # `source_account_id`, typed directly by the user. An account may have several, each with its
    # own source. Like a deposit it changes no total, and the frontend is what adds it to the
    # funding account's own outgoing — the backend only stores it.
    kind: Literal["income", "expense", "deposit", "transfer"]
    key: str = Field(pattern=KEY_PATTERN)
    label: str = Field(min_length=1, max_length=80)
    amount_pence: int = Field(ge=0, le=MAX_PENCE)
    account_id: UUID
    is_custom: bool = False
    position: int = Field(default=0, ge=0)
    # Only meaningful on a transfer line: which account its Deposit money comes from. Null until
    # the user has picked one.
    source_account_id: UUID | None = None
    # Only meaningful on a cross-currency transfer: what the destination account/pot is credited,
    # in its own currency's minor units, typed directly by the user — never derived from
    # `amount_pence` (the source-currency figure). Phase 2 of multi-currency accounts.
    dest_amount_pence: int | None = Field(default=None, ge=0, le=MAX_PENCE)
    # Purely informational, like `annual_rate_bp`: destination-currency units per 1 source-
    # currency unit, x1,000,000 (1 GBP ~= 1.1667 EUR -> 1166700). Never read by any calculation —
    # both amounts above are independently authoritative — only ever shown back to the user.
    fx_rate_micros: int | None = Field(default=None, ge=1)
    # meta.countsToward names a total this line moves; meta.countsTowardDirection ("add" or
    # "subtract") says which way, overriding the total's own direction.
    meta: dict[str, str | int | bool | None] = Field(default_factory=dict)

    @field_validator("meta")
    @classmethod
    def _check_counts_toward(cls, meta: dict[str, str | int | bool | None]):
        target = meta.get("countsToward")
        if target is not None and not (isinstance(target, str) and is_known_balance(target)):
            raise ValueError("countsToward must name a pot this month knows about")
        direction = meta.get("countsTowardDirection")
        if direction is not None and direction not in DIRECTIONS:
            raise ValueError("countsTowardDirection must be add or subtract")
        return meta

    @model_validator(mode="after")
    def _check_dest_fields_need_a_transfer(self) -> EntryIn:
        if self.kind != "transfer" and (
            self.dest_amount_pence is not None or self.fx_rate_micros is not None
        ):
            raise ValueError("destAmountPence/fxRateMicros are only valid on a transfer entry")
        return self


class BalanceIn(WireModel):
    # Either `deposits_<account id>` (one account's own total, fed by its Deposit) or
    # `pot_<entry key>` (one custom expense's own total, made with "Create a pot") — both carry
    # forward like any other pot, and both can be deleted.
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

        entry_keys = [(e.kind, e.key) for e in self.entries]
        if len(set(entry_keys)) != len(entry_keys):
            raise ValueError("duplicate entry keys")
        if any(e.account_id not in account_ids for e in self.entries):
            raise ValueError("entry references an unknown account")

        # Any account may fund any other, through as many Deposit lines as it likes, and a chain is
        # fine (the current account tops up the card, which tops up the savings pot): each line's
        # own figure is typed in independently. The one shape that cannot work is a loop, where
        # funding never bottoms out at an account that pays for itself.
        account_by_id = {a.id: a for a in self.accounts}
        sources: dict[UUID, set[UUID]] = {}
        for e in self.entries:
            if e.kind != "transfer" or e.source_account_id is None:
                continue
            if e.source_account_id == e.account_id:
                raise ValueError("an account cannot fund itself")
            if e.source_account_id not in account_ids:
                raise ValueError("funding account is not part of this month")
            sources.setdefault(e.account_id, set()).add(e.source_account_id)
            # Phase 2 of multi-currency accounts: the two currencies are never converted for the
            # user, so a cross-currency transfer only works once they have typed what the
            # destination side actually received.
            source_currency = account_by_id[e.source_account_id].currency
            dest_currency = account_by_id[e.account_id].currency
            if source_currency != dest_currency and e.dest_amount_pence is None:
                raise ValueError("cross-currency transfer needs a destination amount")
        in_progress: set[UUID] = set()
        done: set[UUID] = set()

        def visit(node: UUID) -> None:
            if node in done:
                return
            in_progress.add(node)
            for parent in sources.get(node, ()):
                if parent in in_progress:
                    raise ValueError("accounts cannot fund each other in a loop")
                visit(parent)
            in_progress.discard(node)
            done.add(node)

        for node in sources:
            visit(node)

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
