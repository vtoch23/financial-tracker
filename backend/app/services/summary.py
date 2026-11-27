"""Month totals. All amounts are integer pence. Pure functions, no I/O.

The frontend mirrors this logic in `frontend/src/app/month/month-calc.ts`; both are tested
against the same fixture numbers. Per-account figures (and transfers between accounts) are only
shown in the UI and never change these totals, so they live in the frontend only.

Carried balances (savings, tax saved, credit card, mortgage) are driven by the lines that name
them: the built-in expenses below, or any line whose `meta.countsToward` names a balance.

    expense 'savings'     -> balance 'savings'      (final = base + amount)
    expense 'tax'         -> balance 'tax_saved'    (final = base + amount)
    expense 'credit_card' -> balance 'credit_card'  (final = base - payment)

Each contribution is signed, and `final = base + delta`. Which way a line goes is the total's own
direction — a card or a mortgage is paid off, the rest grow — unless the line says otherwise with
`meta.countsTowardDirection`, which is how an income box chooses (a refund paying off the card).

Income that names a total is earmarked: it arrives and goes straight back out to that total, so it
counts once as income and once as outgoing and nets to nothing in what is left over. A refund that
pays a card down is real income and real money leaving, but it was never pocket money.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from typing import Protocol

LINKED_EXPENSES = {"savings": "savings", "tax": "tax_saved", "credit_card": "credit_card"}
BALANCE_KEYS = frozenset({"savings", "tax_saved", "credit_card", "mortgage"})
# A balance its lines pay off (a card, a mortgage) instead of growing.
REDUCING_BALANCES = frozenset({"credit_card", "mortgage"})
DIRECTIONS = {"add": 1, "subtract": -1}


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
    """Which total a line feeds: a built-in expense key, or the total the user chose."""
    built_in = LINKED_EXPENSES.get(entry.key) if entry.kind == "expense" else None
    chosen = built_in or entry.meta.get("countsToward")
    return chosen if isinstance(chosen, str) and chosen in BALANCE_KEYS else None


def balance_direction(entry: _Entry, key: str) -> int:
    """+1 when the line grows the total, -1 when it pays it off.

    The line may say which way it goes, which is how an income box chooses; otherwise the total
    decides, as it always has.
    """
    chosen = DIRECTIONS.get(str(entry.meta.get("countsTowardDirection")))
    if chosen is not None:
        return chosen
    return -1 if key in REDUCING_BALANCES else 1


def balance_final(key: str, base_pence: int, delta_pence: int) -> int:
    """`delta_pence` is signed, so the total's own direction is already in it."""
    return base_pence + delta_pence


def calculate_month(entries: Iterable[_Entry], balances: Iterable[_Balance]) -> MonthTotals:
    """income = income lines; outgoing = expense lines (savings, tax and card payments included)
    plus earmarked income; remaining = income - outgoing; each balance carries forward as base plus
    its signed movements.

    Income that names a total is counted twice over, once in and once out, so it shows up in the
    month's income without ever reaching what is left to spend.
    """
    income = outgoing = 0
    deltas = dict.fromkeys(BALANCE_KEYS, 0)
    for entry in entries:
        linked = linked_balance(entry)
        if entry.kind == "expense":
            outgoing += entry.amount_pence
        else:
            income += entry.amount_pence
            if linked is not None:
                outgoing += entry.amount_pence
        if linked:
            deltas[linked] += balance_direction(entry, linked) * entry.amount_pence

    finals = {b.key: balance_final(b.key, b.base_pence, deltas.get(b.key, 0)) for b in balances}
    return MonthTotals(
        income_pence=income,
        outgoing_pence=outgoing,
        remaining_pence=income - outgoing,
        balances_delta={key: deltas.get(key, 0) for key in finals},
        balances_final=finals,
    )
