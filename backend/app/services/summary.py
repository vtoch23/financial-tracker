"""Month totals. All amounts are integer pence. Pure functions, no I/O.

The frontend mirrors this logic in `frontend/src/app/month/month-calc.ts`; both are tested
against the same fixture numbers. Per-account figures (and transfers between accounts) are only
shown in the UI and never change these totals, so they live in the frontend only.

Carried balances (savings, tax saved, credit card) are driven by expense lines: the built-in
lines below, or any custom line whose `meta.countsToward` names a balance.

    expense 'savings'     -> balance 'savings'      (final = base + amount)
    expense 'tax'         -> balance 'tax_saved'    (final = base + amount)
    expense 'credit_card' -> balance 'credit_card'  (final = base - payment)
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from typing import Protocol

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
    def meta(self) -> Mapping[str, object]: ...


class _Balance(Protocol):
    @property
    def key(self) -> str: ...
    @property
    def base_pence(self) -> int: ...


@dataclass(frozen=True)
class MonthTotals:
    income_pence: int
    outgoing_pence: int
    remaining_pence: int  # "pocket money": income minus everything that left
    balances_delta: dict[str, int]
    balances_final: dict[str, int]


def linked_balance(entry: _Entry) -> str | None:
    """Which total an expense line feeds: its built-in key, or the one the user chose."""
    if entry.kind != "expense":
        return None
    chosen = LINKED_EXPENSES.get(entry.key) or entry.meta.get("countsToward")
    return chosen if isinstance(chosen, str) and chosen in BALANCE_KEYS else None


def balance_final(key: str, base_pence: int, delta_pence: int) -> int:
    return base_pence - delta_pence if key in REDUCING_BALANCES else base_pence + delta_pence


def calculate_month(entries: Iterable[_Entry], balances: Iterable[_Balance]) -> MonthTotals:
    """income = income lines; outgoing = expense lines (savings, tax and card payments included);
    remaining = income - outgoing; each balance carries forward as base +/- its linked expenses.
    """
    income = outgoing = 0
    deltas = dict.fromkeys(BALANCE_KEYS, 0)
    for entry in entries:
        if entry.kind == "income":
            income += entry.amount_pence
            continue
        outgoing += entry.amount_pence
        if linked := linked_balance(entry):
            deltas[linked] += entry.amount_pence

    finals = {b.key: balance_final(b.key, b.base_pence, deltas.get(b.key, 0)) for b in balances}
    return MonthTotals(
        income_pence=income,
        outgoing_pence=outgoing,
        remaining_pence=income - outgoing,
        balances_delta={key: deltas.get(key, 0) for key in finals},
        balances_final=finals,
    )
