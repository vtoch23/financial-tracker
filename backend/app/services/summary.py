"""Month totals. All amounts are integer pence. Pure functions, no I/O.

The frontend mirrors this logic in `frontend/src/app/month/month-calc.ts`; both are tested
against the same fixture numbers. Per-account figures (and transfers between accounts) are only
shown in the UI and never change these totals, so they live in the frontend only — in particular,
a transfer's amount never reaches `outgoing_pence` here, only each account's own Out in the UI.

There are no fixed built-in totals any more: every pot is either an account's own (keyed
`deposits_<account id>`, fed by its "Deposit" line) or one a custom expense built for itself with
"Create a pot" (keyed `pot_<entry key>`), and both are deletable. A line feeds whichever pot its
`meta.countsToward` names — an expense, income or transfer line all resolve the same way — except
a *deposit* line (see `MonthEntry.kind`), which always feeds the one belonging to the account it
was paid into: it says where money an expense has already moved then went, so it takes nothing off
the month, and letting it also choose a pot via `countsToward` would count that money twice.

    deposit on account A -> balance 'deposits_<A>'  (final = base + what A's lines come to)

That total behaves like any other pot — it starts at what the month before it finished at, and
the user may type a starting figure instead — so the money paid into the account builds up month
on month instead of reading as this month's split alone.

Each contribution is signed, and `final = base + delta`. Which way a line goes is the total's own
direction — a credit-card or mortgage account's pot is paid off, everything else grows — unless
the line says otherwise with `meta.countsTowardDirection`, which is how an income box chooses (a
refund paying off the card). Only a mortgage-kind account's pot charges interest, at its own rate.

Income that names a total is earmarked: it arrives and goes straight back out to that total, so it
counts once as income and once as outgoing and nets to nothing in what is left over. A refund that
pays a card down is real income and real money leaving, but it was never pocket money.
"""

from __future__ import annotations

import calendar
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from datetime import date
from typing import Protocol

DIRECTIONS = {"add": 1, "subtract": -1}
# A savings account's own carried total, fed by its money-in lines. The account id is in the key
# so the total survives a rename, and `^[a-z0-9_]{1,64}$` (the wire format) allows no dashes.
DEPOSIT_BALANCE_PREFIX = "deposits_"
# A pot a user built for one particular custom expense, via "Create a pot" on that expense. The
# expense's own key is in the key, so the pot is tied to that expense for good and survives a
# rename, same reasoning as DEPOSIT_BALANCE_PREFIX. Mirror of `customPotKey` in month.model.ts.
CUSTOM_POT_PREFIX = "pot_"
# Account kinds a brand new "Money in" line can no longer be added to. Frozen: an older line that
# already exists keeps working regardless. Mirror of DEPOSIT_ACCOUNT_KINDS in month.model.ts.
DEPOSIT_ACCOUNT_KINDS = frozenset({"savings", "investments"})
# Account kinds that get a pot of their own automatically — see POT_ACCOUNT_KINDS in
# month.model.ts and `ensureAccountPot` in month-workspace.component.ts.
POT_ACCOUNT_KINDS = frozenset({"savings", "investments", "credit", "mortgage"})
# A pot its lines pay off (a credit card, a mortgage) instead of growing.
REDUCING_KINDS = frozenset({"credit", "mortgage"})
# A pot whose payments are partly interest: only what a payment leaves over comes off the debt.
INTEREST_BEARING_KINDS = frozenset({"mortgage"})
# The fixed totals every month once had, before pots belonged to an account or a custom expense.
# A month saved before that change may still hold one of these keys — in a `countsToward`, or as
# its own balance row — and must go on being accepted and behaving as it always did, since there
# is no single new-model owner to rewrite it onto: "Holidays" in particular could be fed by a
# different custom field in different months, which a pot now tied to one expense cannot be.
LEGACY_BALANCE_KEYS = frozenset({"savings", "tax_saved", "holidays", "credit_card", "mortgage"})
LEGACY_REDUCING_KEYS = frozenset({"credit_card", "mortgage"})
LEGACY_INTEREST_BEARING_KEYS = frozenset({"mortgage"})


def is_known_balance(key: str) -> bool:
    """Any pot this month's save may carry: an account's own, a custom one, or a legacy one."""
    return is_deposit_balance(key) or is_custom_pot_balance(key) or key in LEGACY_BALANCE_KEYS


def deposit_balance_key(account_id: object) -> str:
    """The key of the carried total belonging to one account that holds money put aside."""
    return DEPOSIT_BALANCE_PREFIX + str(account_id).replace("-", "")


def is_deposit_balance(key: str) -> bool:
    """A total one account's own Deposit builds up, rather than one an expense made for itself."""
    return key.startswith(DEPOSIT_BALANCE_PREFIX)


def custom_pot_key(entry_key: str) -> str:
    """The key of the pot belonging to one custom expense that accumulates in Monthly total pots."""
    return CUSTOM_POT_PREFIX + entry_key


def is_custom_pot_balance(key: str) -> bool:
    """A total one expense built for itself, rather than one belonging to an account."""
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
    @property
    def dest_amount_pence(self) -> int | None: ...


class _Balance(Protocol):
    @property
    def key(self) -> str: ...
    @property
    def base_pence(self) -> int: ...
    @property
    def annual_rate_bp(self) -> int: ...


class _Account(Protocol):
    @property
    def id(self) -> object: ...
    @property
    def kind(self) -> str: ...


@dataclass(frozen=True)
class MonthTotals:
    income_pence: int
    outgoing_pence: int
    remaining_pence: int  # "pocket money": income minus everything that left
    balances_delta: dict[str, int]  # what the month's lines moved, interest included
    balances_interest: dict[str, int]  # the interest part of that
    balances_final: dict[str, int]


def account_kind_for(key: str, accounts: Sequence[_Account]) -> str | None:
    """The account kind that owns a pot, or None for a custom pot. Mirror of `accountKindFor`."""
    if not is_deposit_balance(key):
        return None
    for account in accounts:
        if deposit_balance_key(account.id) == key:
            return account.kind
    return None


def is_reducing_balance(key: str, accounts: Sequence[_Account] = ()) -> bool:
    """A pot its lines pay off (a credit card, a mortgage) instead of growing."""
    if key in LEGACY_REDUCING_KEYS:
        return True
    return account_kind_for(key, accounts) in REDUCING_KINDS


def is_interest_bearing(key: str, accounts: Sequence[_Account] = ()) -> bool:
    """Only a mortgage-kind account's pot (or the old built-in mortgage) splits a payment."""
    if key in LEGACY_INTEREST_BEARING_KEYS:
        return True
    return account_kind_for(key, accounts) in INTEREST_BEARING_KINDS


def linked_balance(entry: _Entry) -> str | None:
    """Which pot a line feeds: whatever it names in `meta.countsToward`, with one exception.

    A money-in line always feeds the total of the account it was paid into, and never whatever its
    own `countsToward` might still name: that money has already been counted once, as the expense
    that moved it, so feeding a pot here too would count it twice.
    """
    if entry.kind == "deposit":
        return deposit_balance_key(entry.account_id)
    chosen = entry.meta.get("countsToward")
    return chosen if isinstance(chosen, str) else None


def balance_direction(entry: _Entry, key: str, accounts: Sequence[_Account] = ()) -> int:
    """+1 when the line grows the total, -1 when it pays it off.

    The line may say which way it goes, which is how an income box chooses; otherwise the total
    decides, as it always has.
    """
    chosen = DIRECTIONS.get(str(entry.meta.get("countsTowardDirection")))
    if chosen is not None:
        return chosen
    return -1 if is_reducing_balance(key, accounts) else 1


def _days_in_month(month: date) -> int:
    return calendar.monthrange(month.year, month.month)[1]


def monthly_interest(
    key: str, base_pence: int, annual_rate_bp: int, month: date, accounts: Sequence[_Account] = ()
) -> int:
    """One month's interest on what is owed: the opening balance times the rate accrued daily
    over the actual number of days in this month (annual rate ÷ 365 × days), not a flat twelfth —
    this is how UK mortgage lenders actually bill (confirmed against a real statement: our old flat
    ÷12 formula overstated interest by several pounds vs. the lender's daily-accrual figure). Fixed
    365-day divisor year-round (not 366 in a leap year) — the common "actual/365" convention.

    The rate is in basis points a year (291 = 2.91%). Interest is charged on what the month opens
    with, before anything is paid off it, which is how a lender bills it. A total with no rate, or
    one not in debt, is charged nothing. Mirror of `monthlyInterestPence` in the frontend's
    month-calc.ts.
    """
    if not is_interest_bearing(key, accounts) or annual_rate_bp <= 0:
        return 0
    days = _days_in_month(month)
    return round(max(0, base_pence) * annual_rate_bp * days / 3_650_000)


def calculate_month(
    entries: Iterable[_Entry],
    balances: Iterable[_Balance],
    month: date,
    accounts: Sequence[_Account] = (),
) -> MonthTotals:
    """income = income lines; outgoing = expense lines plus earmarked income; remaining =
    income - outgoing; each balance carries forward as base plus its signed movements. A deposit
    is a breakdown of money already counted, so it adds nothing to income or outgoing; it only
    builds up its own account's total. A transfer into a current or cash account does not touch
    income or outgoing either — that money is still sitting somewhere spendable, just moved, and
    the per-account bookkeeping is a frontend-only concern — but a transfer into a savings,
    investments, credit card or mortgage account is this month's spending exactly like any other
    expense, so it leaves pocket money the same way. Either way it still feeds a pot like any
    other line, via `linked_balance`.

    Income that names a total is counted twice over, once in and once out, so it shows up in the
    month's income without ever reaching what is left to spend. `month` is the calendar month
    being charged, used only to size interest accrual to its actual day count.
    """
    pots = list(balances)
    kind_of = {a.id: a.kind for a in accounts}
    income = outgoing = 0
    deltas: dict[str, int] = {b.key: 0 for b in pots}
    # Totals this month put something against: only those are charged their month of interest, so
    # a month left empty does not quietly grow the mortgage before its payment has been entered.
    paid: set[str] = set()
    for entry in entries:
        linked = linked_balance(entry)
        # A cross-currency transfer's own pot is fed by what the destination side actually
        # received, typed independently of `amount_pence` (the source side) — see
        # `EntryIn.dest_amount_pence`. Every other line's `dest_pence` is just its own amount, so
        # this substitution is a no-op everywhere else.
        dest_pence = (
            entry.dest_amount_pence
            if entry.kind == "transfer" and entry.dest_amount_pence is not None
            else entry.amount_pence
        )
        if entry.kind == "income":
            income += entry.amount_pence
            if linked is not None:
                outgoing += entry.amount_pence
        elif entry.kind == "expense":
            outgoing += entry.amount_pence
        elif entry.kind == "transfer" and kind_of.get(entry.account_id) in POT_ACCOUNT_KINDS:
            outgoing += entry.amount_pence
        # A deposit is left out of both: the expense that moved this money already took it off the
        # month, and taking it off again here would count it twice. It still feeds its total.
        if linked:
            deltas[linked] = (
                deltas.get(linked, 0) + balance_direction(entry, linked, accounts) * dest_pence
            )
            # An empty box is a line waiting to be filled in, not a payment: no interest.
            if dest_pence > 0:
                paid.add(linked)

    # Interest is added to what is owed, so a payment only comes off the debt by what is left of
    # it once the month's interest is covered: that remainder is the capital repaid.
    interest = {
        b.key: (
            monthly_interest(b.key, b.base_pence, b.annual_rate_bp, month, accounts)
            if b.key in paid
            else 0
        )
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
