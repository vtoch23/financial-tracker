"""Month totals. All amounts are integer pence. Pure functions, no I/O.

The frontend mirrors this logic in `frontend/src/app/month/month-calc.ts`; both are tested
against the same fixture numbers. Per-account figures (and transfers between accounts) are only
shown in the UI and never change these totals, so they live in the frontend only.

Carried balances (savings, tax saved, holidays, credit card, mortgage) are driven by the lines
that name them: the built-in expenses below, or any line whose `meta.countsToward` names a
balance — which is the only way anything feeds Holidays, since it has no built-in expense of its
own; a custom field pointed at it from the "Counts toward" dropdown does the same job.

    expense 'savings'     -> balance 'savings'      (final = base + amount)
    expense 'tax'         -> balance 'tax_saved'    (final = base + amount)
    expense 'credit_card' -> balance 'credit_card'  (final = base - payment)

A *deposit* is a money-in line on an account that holds money put aside — a savings or an
investments account: it says where money an expense has already moved then went, into as many
named pots as the user wants. The expense leaving the account that paid it is what the month
counts; a deposit takes nothing off the month, so counting it as an outgoing would take the same
money off twice. (For a savings account that expense is the built-in Savings line, which is also
the only thing feeding the Savings total.)

What a deposit does feed is a carried-forward total of its own, one per account, keyed
`deposits_<account id>`:

    deposit on account A -> balance 'deposits_<A>'  (final = base + what A's lines come to)

That total behaves like any other pot — it starts at what the month before it finished at, and
the user may type a starting figure instead — so the money paid into the account builds up month
on month instead of reading as this month's split alone.

A *transfer* is the "Deposit" line an account funded from another has (see `MonthEntry.kind`): how
much moves in from the account funding it, typed directly rather than derived. On a savings or
investments account it feeds the same total a deposit does — it has replaced money-in lines as the
only way such an account grows one — so `calculate_month` needs to know which accounts those are;
everywhere else, an account's kind plays no part.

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

LINKED_EXPENSES = {
    "savings": "savings",
    "tax": "tax_saved",
    "credit_card": "credit_card",
    "mortgage": "mortgage",
}
# Totals whose payments are partly interest: only what a payment leaves over comes off the debt.
INTEREST_BEARING = frozenset({"mortgage"})
BALANCE_KEYS = frozenset({"savings", "tax_saved", "holidays", "credit_card", "mortgage"})
# A balance its lines pay off (a card, a mortgage) instead of growing.
REDUCING_BALANCES = frozenset({"credit_card", "mortgage"})
DIRECTIONS = {"add": 1, "subtract": -1}
# A savings account's own carried total, fed by its money-in lines. The account id is in the key
# so the total survives a rename, and `^[a-z0-9_]{1,64}$` (the wire format) allows no dashes.
DEPOSIT_BALANCE_PREFIX = "deposits_"
# A pot a user built for one particular custom expense, via "Accumulate in Month totals" on that
# expense. The expense's own key is in the key, so the pot is tied to that expense for good and
# survives a rename, same reasoning as DEPOSIT_BALANCE_PREFIX. Mirror of `customPotKey` in the
# frontend's month.model.ts.
CUSTOM_POT_PREFIX = "pot_"
# Account kinds that take money in and keep it, rather than spend it — the ones a transfer feeds
# a deposit total for. Mirror of DEPOSIT_ACCOUNT_KINDS in the frontend's month.model.ts.
DEPOSIT_ACCOUNT_KINDS = frozenset({"savings", "investments"})


def deposit_balance_key(account_id: object) -> str:
    """The key of the carried total belonging to one account that holds money put aside."""
    return DEPOSIT_BALANCE_PREFIX + str(account_id).replace("-", "")


def is_deposit_balance(key: str) -> bool:
    """A total one account's money-in lines feed, rather than one of the built-ins."""
    return key.startswith(DEPOSIT_BALANCE_PREFIX)


def custom_pot_key(entry_key: str) -> str:
    """The key of the pot belonging to one custom expense that accumulates in Month totals."""
    return CUSTOM_POT_PREFIX + entry_key


def is_custom_pot_balance(key: str) -> bool:
    """A total one expense built for itself, rather than one of the built-ins."""
    return key.startswith(CUSTOM_POT_PREFIX)


class _Entry(Protocol):
    @property
    def kind(self) -> str: ...
    @property
    def key(self) -> str: ...
    @property
    def amount_pence(self) -> int: ...
    @property
    def account_id(self) -> object: ...
    @property
    def meta(self) -> Mapping[str, object]: ...


class _Balance(Protocol):
    @property
    def key(self) -> str: ...
    @property
    def base_pence(self) -> int: ...
    @property
    def annual_rate_bp(self) -> int: ...


@dataclass(frozen=True)
class MonthTotals:
    income_pence: int
    outgoing_pence: int
    remaining_pence: int  # "pocket money": income minus everything that left
    balances_delta: dict[str, int]  # what the month's lines moved, interest included
    balances_interest: dict[str, int]  # the interest part of that
    balances_final: dict[str, int]


def linked_balance(
    entry: _Entry, deposit_account_ids: frozenset[object] = frozenset()
) -> str | None:
    """Which total a line feeds: a built-in expense key, or the total the user chose.

    A money-in line always feeds the total belonging to the account it was paid into, whatever an
    older line of its own may still name: it is a split of money an expense has already moved, so
    letting it choose a built-in total as well would count the same money twice.

    A transfer feeds the same total, but only on an account in `deposit_account_ids` — a savings
    or investments account, which has no money-in lines of its own left to add (see
    DEPOSIT_ACCOUNT_KINDS and the frontend's month-calc.ts, which mirrors this exactly). The caller
    passes the ids, since nothing else this function sees says what kind an account currently is.
    """
    if entry.kind == "deposit":
        return deposit_balance_key(entry.account_id)
    if entry.kind == "transfer":
        return (
            deposit_balance_key(entry.account_id)
            if entry.account_id in deposit_account_ids
            else None
        )
    built_in = LINKED_EXPENSES.get(entry.key) if entry.kind == "expense" else None
    chosen = built_in or entry.meta.get("countsToward")
    if not isinstance(chosen, str):
        return None
    return chosen if chosen in BALANCE_KEYS or is_custom_pot_balance(chosen) else None


def balance_direction(entry: _Entry, key: str) -> int:
    """+1 when the line grows the total, -1 when it pays it off.

    The line may say which way it goes, which is how an income box chooses; otherwise the total
    decides, as it always has.
    """
    chosen = DIRECTIONS.get(str(entry.meta.get("countsTowardDirection")))
    if chosen is not None:
        return chosen
    return -1 if key in REDUCING_BALANCES else 1


def monthly_interest(key: str, base_pence: int, annual_rate_bp: int) -> int:
    """One month's interest on what is owed: the opening balance times a twelfth of the rate.

    The rate is in basis points a year (291 = 2.91%), so 2.91% on 20,573,300p is 49,890p. Interest
    is charged on what the month opens with, before anything is paid off it, which is how a lender
    bills it. A total with no rate, or one not in debt, is charged nothing. Mirror of
    `monthlyInterestPence` in the frontend's month-calc.ts.
    """
    if key not in INTEREST_BEARING or annual_rate_bp <= 0:
        return 0
    return round(max(0, base_pence) * annual_rate_bp / 120_000)


def calculate_month(
    entries: Iterable[_Entry],
    balances: Iterable[_Balance],
    deposit_account_ids: frozenset[object] = frozenset(),
) -> MonthTotals:
    """income = income lines; outgoing = expense lines (savings, tax and card payments included)
    plus earmarked income; remaining = income - outgoing; each balance carries forward as base
    plus its signed movements. A deposit is a breakdown of money already counted, so it adds
    nothing to income or outgoing; it only builds up its own account's total. A transfer does the
    same, on a savings or investments account (`deposit_account_ids`) — see `linked_balance`.

    Income that names a total is counted twice over, once in and once out, so it shows up in the
    month's income without ever reaching what is left to spend.
    """
    pots = list(balances)
    income = outgoing = 0
    deltas = dict.fromkeys(BALANCE_KEYS, 0) | {b.key: 0 for b in pots}
    # Totals this month put something against: only those are charged their month of interest, so
    # a month left empty does not quietly grow the mortgage before its payment has been entered.
    paid: set[str] = set()
    for entry in entries:
        linked = linked_balance(entry, deposit_account_ids)
        if entry.kind == "income":
            income += entry.amount_pence
            if linked is not None:
                outgoing += entry.amount_pence
        elif entry.kind == "expense":
            outgoing += entry.amount_pence
        # A deposit is left out of both: the Savings expense already took this money off the
        # month, and taking it off again here would count it twice. It still feeds its total.
        if linked:
            deltas[linked] = (
                deltas.get(linked, 0) + balance_direction(entry, linked) * entry.amount_pence
            )
            # An empty box is a line waiting to be filled in, not a payment: no interest.
            if entry.amount_pence > 0:
                paid.add(linked)

    # Interest is added to what is owed, so a payment only comes off the debt by what is left of
    # it once the month's interest is covered: that remainder is the capital repaid.
    interest = {
        b.key: monthly_interest(b.key, b.base_pence, b.annual_rate_bp) if b.key in paid else 0
        for b in pots
    }
    for key, charged in interest.items():
        deltas[key] += charged

    # `deltas` is signed, so each total's own direction is already in it.
    return MonthTotals(
        income_pence=income,
        outgoing_pence=outgoing,
        remaining_pence=income - outgoing,
        balances_delta={b.key: deltas[b.key] for b in pots},
        balances_interest=interest,
        balances_final={b.key: b.base_pence + deltas[b.key] for b in pots},
    )
