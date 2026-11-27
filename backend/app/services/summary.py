"""Month totals. All amounts are integer pence. Pure functions, no I/O.

The frontend mirrors this logic in `frontend/src/app/month/month-calc.ts`; both are tested
against the same fixture numbers.

Carried balances (savings, tax saved, credit card) are driven by ordinary expense lines with
well-known keys, so there is a single place to enter each amount:

    expense 'savings'     -> balance 'savings'      (final = base + amount)
    expense 'tax'         -> balance 'tax_saved'    (final = base + amount)
    expense 'credit_card' -> balance 'credit_card'  (final = base - payment)
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field
from typing import Protocol
from uuid import UUID

# expense key -> balance key
LINKED_EXPENSES = {"savings": "savings", "tax": "tax_saved", "credit_card": "credit_card"}
BALANCE_KEYS = frozenset(LINKED_EXPENSES.values())
# A balance whose linked expense reduces the pot (paying off a card) instead of growing it.
REDUCING_BALANCES = frozenset({"credit_card"})


class _Entry(Protocol):
    @property
    def kind(self) -> str: ...
    @property
    def key(self) -> str: ...
    @property
    def amount_pence(self) -> int: ...
    @property
    def account_id(self) -> UUID: ...
    @property
    def meta(self) -> Mapping[str, object]: ...


class _Balance(Protocol):
    @property
    def key(self) -> str: ...
    @property
    def base_pence(self) -> int: ...


class _Account(Protocol):
    @property
    def id(self) -> UUID: ...
    @property
    def funded_by_account_id(self) -> UUID | None: ...


@dataclass(frozen=True)
class AccountTotals:
    income_pence: int = 0  # real income paid into the account
    outgoing_pence: int = 0  # real expenses paid from the account
    transfer_in_pence: int = 0  # topped up from a funding account to cover its expenses
    transfer_out_pence: int = 0  # moved to accounts this one funds

    @property
    def available_pence(self) -> int:
        """What is left to move on after this account's own expenses are paid."""
        return self.income_pence + self.transfer_in_pence - self.outgoing_pence

    @property
    def net_pence(self) -> int:
        return (
            self.income_pence
            + self.transfer_in_pence
            - self.outgoing_pence
            - self.transfer_out_pence
        )


@dataclass(frozen=True)
class MonthTotals:
    income_pence: int
    outgoing_pence: int
    remaining_pence: int  # "pocket money": income minus everything that left
    balances_delta: dict[str, int] = field(default_factory=dict)
    balances_final: dict[str, int] = field(default_factory=dict)
    per_account: dict[UUID, AccountTotals] = field(default_factory=dict)


def linked_balance(entry: _Entry) -> str | None:
    """Which total an expense line feeds: its built-in key, or the one the user chose."""
    if entry.kind != "expense":
        return None
    built_in = LINKED_EXPENSES.get(entry.key)
    if built_in is not None:
        return built_in
    chosen = entry.meta.get("countsToward")
    return chosen if isinstance(chosen, str) and chosen in BALANCE_KEYS else None


def balance_final(key: str, base_pence: int, delta_pence: int) -> int:
    sign = -1 if key in REDUCING_BALANCES else 1
    return base_pence + sign * delta_pence


def calculate_month(
    entries: Iterable[_Entry],
    balances: Iterable[_Balance],
    accounts: Iterable[_Account] = (),
) -> MonthTotals:
    """Totals for one month.

    * income = every income entry
    * outgoing = every expense entry (savings, tax and card payment are expenses too)
    * remaining = income - outgoing
    * each balance carries forward as base +/- its linked expense

    Transfers only move money between accounts: an account funded by another is topped up by
    exactly its own expenses, so the funded account nets to zero and the funding account's net
    falls by the same amount. Month totals are unaffected (the expenses already reduced income).
    """
    income = 0
    outgoing = 0
    per_account: dict[UUID, tuple[int, int]] = {}
    deltas = {balance_key: 0 for balance_key in BALANCE_KEYS}

    for entry in entries:
        income_part, outgoing_part = per_account.get(entry.account_id, (0, 0))
        if entry.kind == "income":
            income += entry.amount_pence
            income_part += entry.amount_pence
        else:
            outgoing += entry.amount_pence
            outgoing_part += entry.amount_pence
            linked = linked_balance(entry)
            if linked is not None:
                deltas[linked] += entry.amount_pence
        per_account[entry.account_id] = (income_part, outgoing_part)

    transfers_in: dict[UUID, int] = {}
    transfers_out: dict[UUID, int] = {}
    for account in accounts:
        source = account.funded_by_account_id
        if source is None:
            continue
        needed = per_account.get(account.id, (0, 0))[1]
        transfers_in[account.id] = needed
        transfers_out[source] = transfers_out.get(source, 0) + needed
        per_account.setdefault(source, (0, 0))
        per_account.setdefault(account.id, (0, 0))

    finals = {
        balance.key: balance_final(balance.key, balance.base_pence, deltas.get(balance.key, 0))
        for balance in balances
    }
    return MonthTotals(
        income_pence=income,
        outgoing_pence=outgoing,
        remaining_pence=income - outgoing,
        balances_delta={key: deltas.get(key, 0) for key in finals},
        balances_final=finals,
        per_account={
            account_id: AccountTotals(
                income_pence=i,
                outgoing_pence=o,
                transfer_in_pence=transfers_in.get(account_id, 0),
                transfer_out_pence=transfers_out.get(account_id, 0),
            )
            for account_id, (i, o) in per_account.items()
        },
    )
