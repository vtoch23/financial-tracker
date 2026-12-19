from dataclasses import dataclass, field
from datetime import date

from app.services.summary import (
    account_kind_for,
    calculate_month,
    custom_pot_key,
    deposit_balance_key,
    is_interest_bearing,
    is_reducing_balance,
    linked_balance,
)

MAIN = "main"
POT = "pot"
OTHER = "other"
POT_TOTAL = deposit_balance_key(POT)
OTHER_TOTAL = deposit_balance_key(OTHER)
# A 30-day month (November), used everywhere interest's day-count doesn't matter to the test and
# as the worked basis for the interest figures below.
MONTH_DATE = date(2023, 11, 1)


@dataclass(frozen=True)
class Entry:
    kind: str
    key: str
    amount_pence: int
    meta: dict[str, object] = field(default_factory=dict)
    # Which account the line sits in. Only a money-in or transfer line reads it.
    account_id: str = MAIN
    # Only a cross-currency transfer sets this (see EntryIn.dest_amount_pence).
    dest_amount_pence: int | None = None


@dataclass(frozen=True)
class Balance:
    key: str
    base_pence: int
    annual_rate_bp: int = 0  # basis points a year: 291 is 2.91%, 0 charges no interest


@dataclass(frozen=True)
class Account:
    id: str
    kind: str


def expense(key: str, amount: int, meta: dict[str, object] | None = None) -> Entry:
    return Entry("expense", key, amount, meta or {})


def pot_expense(entry_key: str, amount: int, pot: str) -> Entry:
    """A custom expense that feeds `pot` via "Create a pot" / its own countsToward."""
    return expense(entry_key, amount, {"countsToward": pot})


# Same anonymised numbers as frontend/src/app/month/month-calc.spec.ts.
CREDIT = Account("card", "credit")
CREDIT_TOTAL = deposit_balance_key(CREDIT.id)
MONTH = [
    Entry("income", "main_income", 300000),
    expense("rent", 100000),
    expense("groceries", 20000),
    expense("c_massage", 5000),
    pot_expense("savings", 20000, custom_pot_key("savings")),
    pot_expense("tax", 8000, custom_pot_key("tax")),
    pot_expense("credit_card", 30000, CREDIT_TOTAL),
]
BALANCES = [
    Balance(custom_pot_key("savings"), 50000),
    Balance(custom_pot_key("tax"), 10000),
    Balance(CREDIT_TOTAL, 90000),
]


def test_month_totals() -> None:
    totals = calculate_month(MONTH, BALANCES, MONTH_DATE, [CREDIT])

    assert totals.income_pence == 300000
    # 125,000 spending + 20,000 savings + 8,000 tax + 30,000 card payment, counted once each
    assert totals.outgoing_pence == 183000
    assert totals.remaining_pence == 117000
    # Movements are signed: paying the card down is -30,000.
    assert totals.balances_delta == {
        custom_pot_key("savings"): 20000,
        custom_pot_key("tax"): 8000,
        CREDIT_TOTAL: -30000,
    }
    assert totals.balances_final == {
        custom_pot_key("savings"): 70000,
        custom_pot_key("tax"): 18000,
        CREDIT_TOTAL: 60000,
    }


def test_a_custom_field_pointed_at_nothing_does_not_move_a_pot() -> None:
    totals = calculate_month(
        [expense("c_abc123", 500)], [Balance(custom_pot_key("tax"), 1000)], MONTH_DATE
    )
    assert totals.balances_final[custom_pot_key("tax")] == 1000


def test_a_custom_expense_can_count_toward_a_pot_of_its_own() -> None:
    # "Create a pot" gives one custom expense a pot named after it, fed only by that expense's own
    # countsToward.
    pot = custom_pot_key("c_holiday_fund")
    holiday_fund = pot_expense("c_holiday_fund", 15000, pot)
    totals = calculate_month([holiday_fund], [Balance(pot, 100000)], MONTH_DATE)
    assert totals.balances_final[pot] == 115000
    assert totals.outgoing_pence == 15000  # an ordinary expense, counted once


def test_an_expense_merely_keyed_like_a_pot_does_not_move_it() -> None:
    pot = custom_pot_key("holidays")
    totals = calculate_month([expense("holidays", 500)], [Balance(pot, 1000)], MONTH_DATE)
    assert totals.balances_final[pot] == 1000


def test_empty_month_is_all_zero() -> None:
    totals = calculate_month([], [], MONTH_DATE)
    assert (totals.income_pence, totals.outgoing_pence, totals.remaining_pence) == (0, 0, 0)
    assert totals.balances_final == {}


def test_a_custom_expense_can_count_toward_an_accounts_pot() -> None:
    card_line = pot_expense("c_abc123", 20000, CREDIT_TOTAL)
    totals = calculate_month([card_line], [Balance(CREDIT_TOTAL, 52700)], MONTH_DATE, [CREDIT])
    assert totals.balances_delta[CREDIT_TOTAL] == -20000
    assert totals.balances_final[CREDIT_TOTAL] == 32700  # 527 - 200
    assert totals.outgoing_pence == 20000  # still one ordinary expense, counted once


def test_counts_toward_naming_no_pot_in_this_month_moves_nothing() -> None:
    bogus = pot_expense("c_x", 100, custom_pot_key("ghost"))
    totals = calculate_month([bogus], [Balance(custom_pot_key("savings"), 0)], MONTH_DATE)
    assert totals.balances_final[custom_pot_key("savings")] == 0


def test_an_income_box_can_pay_a_pot_down_or_grow_it() -> None:
    refund = Entry("income", "c_refund", 19500, {"countsToward": CREDIT_TOTAL})
    bonus = Entry("income", "c_bonus", 40000, {"countsToward": custom_pot_key("savings")})
    totals = calculate_month(
        [refund, bonus],
        [Balance(CREDIT_TOTAL, 67600), Balance(custom_pot_key("savings"), 0)],
        MONTH_DATE,
        [CREDIT],
    )
    # Without a direction, the pot decides: the card is paid off, the custom pot grows.
    assert totals.balances_final[CREDIT_TOTAL] == 67600 - 19500
    assert totals.balances_final[custom_pot_key("savings")] == 40000
    # Both are earmarked: counted as income, and straight out again, so nothing is left over.
    assert (totals.income_pence, totals.outgoing_pence, totals.remaining_pence) == (59500, 59500, 0)


def test_an_income_box_says_which_way_it_moves_a_pot() -> None:
    def refund(direction: str):
        meta: dict[str, object] = {"countsToward": CREDIT_TOTAL, "countsTowardDirection": direction}
        return calculate_month(
            [Entry("income", "c_refund", 19500, meta)],
            [Balance(CREDIT_TOTAL, 67600)],
            MONTH_DATE,
            [CREDIT],
        ).balances_final[CREDIT_TOTAL]

    assert refund("subtract") == 67600 - 19500
    assert refund("add") == 67600 + 19500  # a card refund charged back, say


def test_earmarked_income_is_counted_in_and_straight_back_out() -> None:
    """A refund that pays the card down is real income and real money leaving, not pocket money."""
    entries = [
        Entry("income", "main_income", 378400),
        Entry("income", "c_refunds", 19500, {"countsToward": CREDIT_TOTAL}),
        expense("rent", 100000),
    ]
    totals = calculate_month(entries, [Balance(CREDIT_TOTAL, 102800)], MONTH_DATE, [CREDIT])

    assert totals.income_pence == 378400 + 19500
    assert totals.outgoing_pence == 100000 + 19500
    assert totals.remaining_pence == 278400  # unchanged by the refund: it nets out
    assert totals.balances_final[CREDIT_TOTAL] == 102800 - 19500


def test_an_expense_naming_a_pot_is_still_money_out() -> None:
    """Money paid into a pot has left this month's pocket, unlike earmarked income."""
    pot = custom_pot_key("savings")
    entries = [Entry("income", "main_income", 378400), pot_expense("savings", 200000, pot)]
    totals = calculate_month(entries, [Balance(pot, 0)], MONTH_DATE)

    assert (totals.income_pence, totals.outgoing_pence) == (378400, 200000)
    assert totals.remaining_pence == 178400
    assert totals.balances_final[pot] == 200000


# --- account kind, reducing and interest ----------------------------------------------------
def test_account_kind_for_identifies_the_owning_account() -> None:
    assert account_kind_for(CREDIT_TOTAL, [CREDIT]) == "credit"
    assert account_kind_for(custom_pot_key("x"), [CREDIT]) is None  # a custom pot has no account
    assert account_kind_for(deposit_balance_key("gone"), [CREDIT]) is None  # no such account


def test_is_reducing_and_interest_bearing_follow_account_kind() -> None:
    savings = Account("sav", "savings")
    mortgage = Account("mort", "mortgage")
    savings_total = deposit_balance_key(savings.id)
    mortgage_total = deposit_balance_key(mortgage.id)
    accounts = [CREDIT, savings, mortgage]

    assert is_reducing_balance(CREDIT_TOTAL, accounts) is True
    assert is_reducing_balance(mortgage_total, accounts) is True
    assert is_reducing_balance(savings_total, accounts) is False
    assert is_reducing_balance(custom_pot_key("x"), accounts) is False

    assert is_interest_bearing(mortgage_total, accounts) is True
    assert is_interest_bearing(CREDIT_TOTAL, accounts) is False
    assert is_interest_bearing(savings_total, accounts) is False


def test_overpaid_card_goes_negative() -> None:
    totals = calculate_month(
        [pot_expense("credit_card", 30000, CREDIT_TOTAL)],
        [Balance(CREDIT_TOTAL, 0)],
        MONTH_DATE,
        [CREDIT],
    )
    assert totals.balances_final[CREDIT_TOTAL] == -30000


# A mortgage of £205,733 at 2.91% a year, paying £900 a month. MONTH_DATE (November) is a 30-day
# month: 2.91% / 365 * 30 on £205,733 is £492.07 (20_573_300 * 291 * 30 / 3_650_000 = 49206.99,
# rounds to 49207).
MORTGAGE_ACCOUNT = Account("mortgage_acct", "mortgage")
MORTGAGE_TOTAL = deposit_balance_key(MORTGAGE_ACCOUNT.id)
MORTGAGE = Balance(MORTGAGE_TOTAL, 20_573_300, 291)
MORTGAGE_MONTH_INTEREST = 49207


def test_a_mortgage_payment_covers_the_interest_first_and_the_rest_comes_off() -> None:
    """Over this 30-day month, 2.91% daily-accrued interest on £205,733 is £492.07, so £407.93 of
    the £900 payment is capital."""
    totals = calculate_month(
        [pot_expense("c_mortgage", 90000, MORTGAGE_TOTAL)], [MORTGAGE], MONTH_DATE, [MORTGAGE_ACCOUNT]
    )
    assert totals.balances_interest[MORTGAGE_TOTAL] == MORTGAGE_MONTH_INTEREST
    # What came off what is owed.
    assert totals.balances_delta[MORTGAGE_TOTAL] == -90000 + MORTGAGE_MONTH_INTEREST
    assert totals.balances_final[MORTGAGE_TOTAL] == 20_573_300 - (90000 - MORTGAGE_MONTH_INTEREST)
    assert totals.outgoing_pence == 90000  # the whole payment still left the account


def test_interest_is_charged_once_however_many_payments_there_are() -> None:
    totals = calculate_month(
        [
            pot_expense("c_mortgage", 90000, MORTGAGE_TOTAL),
            pot_expense("c_overpay", 10000, MORTGAGE_TOTAL),
        ],
        [MORTGAGE],
        MONTH_DATE,
        [MORTGAGE_ACCOUNT],
    )
    assert totals.balances_interest[MORTGAGE_TOTAL] == MORTGAGE_MONTH_INTEREST
    assert totals.balances_final[MORTGAGE_TOTAL] == 20_573_300 + MORTGAGE_MONTH_INTEREST - 100000


def test_a_month_that_pays_nothing_is_charged_no_interest() -> None:
    """A month waiting to be filled in must not quietly grow the debt.

    The mortgage pot carries into each new month empty, so an empty box is a line waiting for its
    amount, not a payment of nothing.
    """
    for lines in (
        [expense("rent", 100000)],
        [pot_expense("c_mortgage", 0, MORTGAGE_TOTAL)],
    ):
        totals = calculate_month(lines, [MORTGAGE], MONTH_DATE, [MORTGAGE_ACCOUNT])
        assert totals.balances_interest[MORTGAGE_TOTAL] == 0
        assert totals.balances_final[MORTGAGE_TOTAL] == 20_573_300


def test_a_payment_smaller_than_the_interest_grows_the_debt() -> None:
    totals = calculate_month(
        [pot_expense("c_mortgage", 10000, MORTGAGE_TOTAL)], [MORTGAGE], MONTH_DATE, [MORTGAGE_ACCOUNT]
    )
    assert totals.balances_final[MORTGAGE_TOTAL] == 20_573_300 + MORTGAGE_MONTH_INTEREST - 10000


def test_no_rate_means_the_whole_payment_comes_off_as_before() -> None:
    totals = calculate_month(
        [pot_expense("c_mortgage", 90000, MORTGAGE_TOTAL)],
        [Balance(MORTGAGE_TOTAL, 20_573_300)],
        MONTH_DATE,
        [MORTGAGE_ACCOUNT],
    )
    assert totals.balances_interest[MORTGAGE_TOTAL] == 0
    assert totals.balances_final[MORTGAGE_TOTAL] == 20_573_300 - 90000


def test_only_a_mortgage_splits_a_payment_and_a_debt_in_credit_is_charged_none() -> None:
    """A card payment comes off the card in full, rate or no rate: only a mortgage is split."""
    card = calculate_month(
        [pot_expense("credit_card", 30000, CREDIT_TOTAL)],
        [Balance(CREDIT_TOTAL, 90000, 1999)],
        MONTH_DATE,
        [CREDIT],
    )
    assert card.balances_interest[CREDIT_TOTAL] == 0
    assert card.balances_final[CREDIT_TOTAL] == 90000 - 30000
    # Overpaid: nothing is owed, so there is nothing to charge interest on.
    overpaid = calculate_month(
        [pot_expense("mortgage", 100, MORTGAGE_TOTAL)],
        [Balance(MORTGAGE_TOTAL, -5000, 291)],
        MONTH_DATE,
        [MORTGAGE_ACCOUNT],
    )
    assert overpaid.balances_interest[MORTGAGE_TOTAL] == 0


def test_the_standard_worked_example() -> None:
    """£200,000 at 4.5%, paying £1,265.30 over this 30-day month: I = B x r/365 x days is £739.73
    of interest, so C = M - I is £525.57 of capital, and what is owed falls by C to £199,474.43.

    20_000_000 * 450 * 30 / 3_650_000 = 73972.6, rounds to 73973.
    """
    totals = calculate_month(
        [pot_expense("c_mortgage", 126530, MORTGAGE_TOTAL)],
        [Balance(MORTGAGE_TOTAL, 20_000_000, 450)],
        MONTH_DATE,
        [MORTGAGE_ACCOUNT],
    )
    assert totals.balances_interest[MORTGAGE_TOTAL] == 73973
    assert totals.balances_delta[MORTGAGE_TOTAL] == -52557
    assert totals.balances_final[MORTGAGE_TOTAL] == 19_947_443


# --- money in on a savings account -----------------------------------------------------------
def deposit(key: str, amount: int, account: str = POT) -> Entry:
    """A money-in line: it says how money an expense already moved was split, and moves none."""
    return Entry("deposit", key, amount, account_id=account)


# £1,000 saved this month, split £800 into one savings account and £200 into another, on top of
# the £2,000 and £500 those accounts had already built up. Same numbers as the frontend spec.
SPLIT = [
    Entry("income", "main_income", 300000),
    pot_expense("savings", 100000, custom_pot_key("savings")),
    deposit("c_house", 50000),
    deposit("c_holiday", 30000),
    deposit("c_rainy", 20000, OTHER),
]
SPLIT_BALANCES = [
    Balance(custom_pot_key("savings"), 500000),
    Balance(POT_TOTAL, 200000),
    Balance(OTHER_TOTAL, 50000),
]


def test_money_in_touches_neither_income_nor_outgoing() -> None:
    totals = calculate_month(SPLIT, SPLIT_BALANCES, MONTH_DATE)
    # Only the one real expense (the £1,000 Savings line) leaves the month; the deposit lines that
    # say how it was then split up leave nothing further.
    assert totals.outgoing_pence == 100000
    assert totals.remaining_pence == 200000


def test_money_in_builds_up_its_own_account_total() -> None:
    totals = calculate_month(SPLIT, SPLIT_BALANCES, MONTH_DATE)
    # What the account carried in plus what went in this month, each account on its own.
    assert totals.balances_final[POT_TOTAL] == 280000
    assert totals.balances_final[OTHER_TOTAL] == 70000
    assert totals.balances_delta[POT_TOTAL] == 80000
    assert totals.balances_delta[OTHER_TOTAL] == 20000


def test_an_account_total_goes_on_accumulating_with_nothing_re_entered() -> None:
    """Next month starts from this month's total, so the one after adds to the pair of them."""
    november = calculate_month(SPLIT, SPLIT_BALANCES, MONTH_DATE)
    december = calculate_month(
        [
            Entry("income", "main_income", 300000),
            pot_expense("savings", 10000, custom_pot_key("savings")),
            deposit("c_house", 10000),
        ],
        [Balance(POT_TOTAL, november.balances_final[POT_TOTAL])],
        date(2023, 12, 1),
    )
    assert december.balances_final[POT_TOTAL] == 290000


def test_money_in_is_invisible_to_the_month_without_an_expense_to_split() -> None:
    totals = calculate_month(
        [Entry("income", "main_income", 300000), deposit("c_house", 80000)],
        [Balance(POT_TOTAL, 0)],
        MONTH_DATE,
    )
    assert (totals.outgoing_pence, totals.remaining_pence) == (0, 300000)
    assert totals.balances_final[POT_TOTAL] == 80000


def test_money_in_feeds_its_own_account_even_if_an_older_line_names_a_pot() -> None:
    stale = Entry("deposit", "c_house", 80000, {"countsToward": custom_pot_key("savings")}, account_id=POT)
    assert linked_balance(stale) == POT_TOTAL
    totals = calculate_month(
        [stale], [Balance(custom_pot_key("savings"), 500000), Balance(POT_TOTAL, 0)], MONTH_DATE
    )
    assert totals.balances_final[custom_pot_key("savings")] == 500000
    assert totals.balances_final[POT_TOTAL] == 80000
    assert totals.outgoing_pence == 0


def test_an_account_total_is_charged_no_interest_unless_its_account_is_a_mortgage() -> None:
    """Only a mortgage-kind account's pot charges interest; a rate elsewhere would quietly grow it."""
    totals = calculate_month(
        [deposit("c_house", 10000)],
        [Balance(POT_TOTAL, 1_000_000, 450)],
        MONTH_DATE,
        [Account(POT, "savings")],
    )
    assert totals.balances_interest[POT_TOTAL] == 0
    assert totals.balances_final[POT_TOTAL] == 1_010_000


# --- a transfer ("Deposit") feeds a pot exactly like any other line ---------------------------
def test_a_transfer_feeds_the_pot_it_names() -> None:
    transfer = Entry("transfer", "transfer_card", 15000, {"countsToward": CREDIT_TOTAL}, account_id=CREDIT.id)
    totals = calculate_month([transfer], [Balance(CREDIT_TOTAL, 90000)], MONTH_DATE, [CREDIT])
    assert totals.balances_final[CREDIT_TOTAL] == 90000 - 15000  # reducing: the card kind pays down
    # Paying a credit card down is this month's spending, same as any other expense.
    assert totals.outgoing_pence == 15000


def test_a_transfer_naming_no_pot_moves_nothing_but_still_counts_as_spending() -> None:
    transfer = Entry("transfer", "transfer_card", 15000, account_id=CREDIT.id)
    totals = calculate_month([transfer], [Balance(CREDIT_TOTAL, 90000)], MONTH_DATE, [CREDIT])
    assert totals.balances_final[CREDIT_TOTAL] == 90000
    # It feeds no pot, but the card is still a reducing-kind account: the money left all the same.
    assert totals.outgoing_pence == 15000


# --- a cross-currency transfer feeds the destination pot with its own, independently typed figure
def test_a_cross_currency_transfer_feeds_its_pot_with_the_destination_amount() -> None:
    """£100 sent, 116.67 EUR received: the destination pot moves by the EUR figure, never the GBP
    one — `fx_rate_micros` is reference only and never reaches the math."""
    transfer = Entry(
        "transfer",
        "transfer_eur",
        10000,
        {"countsToward": CREDIT_TOTAL},
        account_id=CREDIT.id,
        dest_amount_pence=11667,
    )
    totals = calculate_month([transfer], [Balance(CREDIT_TOTAL, 90000)], MONTH_DATE, [CREDIT])
    # Reducing: the card pot is paid down by what it actually received (11,667), not 10,000.
    assert totals.balances_final[CREDIT_TOTAL] == 90000 - 11667
    assert totals.balances_delta[CREDIT_TOTAL] == -11667


def test_a_cross_currency_transfers_outgoing_and_income_still_use_the_source_amount() -> None:
    """"Outgoing" tracks pocket money actually leaving the source account, in its own currency —
    only the destination pot's own balance ever sees the destination-currency figure."""
    transfer = Entry("transfer", "transfer_eur", 10000, account_id=CREDIT.id, dest_amount_pence=11667)
    totals = calculate_month([transfer], [Balance(CREDIT_TOTAL, 90000)], MONTH_DATE, [CREDIT])
    assert totals.outgoing_pence == 10000  # the source-currency figure, not 11,667


def test_a_same_currency_transfer_without_a_destination_amount_is_unaffected() -> None:
    """No `dest_amount_pence` set (the common case: both accounts share a currency) must behave
    exactly as it always has — this is the no-op `calculate_month`'s docstring promises."""
    with_dest = calculate_month(
        [Entry("transfer", "t", 15000, {"countsToward": CREDIT_TOTAL}, account_id=CREDIT.id)],
        [Balance(CREDIT_TOTAL, 90000)],
        MONTH_DATE,
        [CREDIT],
    )
    without_dest = calculate_month(
        [
            Entry(
                "transfer",
                "t",
                15000,
                {"countsToward": CREDIT_TOTAL},
                account_id=CREDIT.id,
                dest_amount_pence=None,
            )
        ],
        [Balance(CREDIT_TOTAL, 90000)],
        MONTH_DATE,
        [CREDIT],
    )
    assert with_dest == without_dest
