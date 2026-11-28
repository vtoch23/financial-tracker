from dataclasses import dataclass, field

from app.services.summary import (
    calculate_month,
    custom_pot_key,
    deposit_balance_key,
    linked_balance,
)

MAIN = "main"
POT = "pot"
OTHER = "other"
POT_TOTAL = deposit_balance_key(POT)
OTHER_TOTAL = deposit_balance_key(OTHER)


@dataclass(frozen=True)
class Entry:
    kind: str
    key: str
    amount_pence: int
    meta: dict[str, object] = field(default_factory=dict)
    # Which account the line sits in. Only a money-in line reads it, to find the total it feeds.
    account_id: str = MAIN


@dataclass(frozen=True)
class Balance:
    key: str
    base_pence: int
    annual_rate_bp: int = 0  # basis points a year: 291 is 2.91%, 0 charges no interest


def expense(key: str, amount: int, meta: dict[str, object] | None = None) -> Entry:
    return Entry("expense", key, amount, meta or {})


# Same anonymised numbers as frontend/src/app/month/month-calc.spec.ts.
MONTH = [
    Entry("income", "main_income", 300000),
    expense("rent", 100000),
    expense("groceries", 20000),
    expense("c_massage", 5000),
    expense("savings", 20000),
    expense("tax", 8000),
    expense("credit_card", 30000),
]
BALANCES = [
    Balance("savings", 50000),
    Balance("tax_saved", 10000),
    Balance("credit_card", 90000),
    Balance("mortgage", 200000),
]


def test_month_totals() -> None:
    totals = calculate_month(MONTH, BALANCES)

    assert totals.income_pence == 300000
    # 125,000 spending + 20,000 savings + 8,000 tax + 30,000 card payment, counted once each
    assert totals.outgoing_pence == 183000
    assert totals.remaining_pence == 117000
    # Movements are signed: paying the card down is -30,000, and nothing touched the mortgage.
    assert totals.balances_delta == {
        "savings": 20000,
        "tax_saved": 8000,
        "credit_card": -30000,
        "mortgage": 0,
    }
    assert totals.balances_final == {
        "savings": 70000,
        "tax_saved": 18000,
        "credit_card": 60000,
        "mortgage": 200000,
    }


def test_tax_expense_feeds_tax_saved_total() -> None:
    totals = calculate_month([expense("tax", 12345)], [Balance("tax_saved", 1000)])
    assert totals.balances_final["tax_saved"] == 13345


def test_a_custom_field_named_tax_does_not_move_balances() -> None:
    totals = calculate_month([expense("c_abc123", 500)], [Balance("tax_saved", 1000)])
    assert totals.balances_final["tax_saved"] == 1000


def test_a_custom_expense_can_count_toward_holidays() -> None:
    # Holidays has no built-in expense of its own, unlike Savings or Tax: a custom field reaches
    # it only through meta.countsToward, same as any other total a user links one to.
    holiday_fund = expense("c_holiday_fund", 15000, {"countsToward": "holidays"})
    totals = calculate_month([holiday_fund], [Balance("holidays", 100000)])
    assert totals.balances_final["holidays"] == 115000
    assert totals.outgoing_pence == 15000  # an ordinary expense, counted once


def test_an_expense_merely_named_or_keyed_holidays_does_not_move_the_total() -> None:
    totals = calculate_month([expense("holidays", 500)], [Balance("holidays", 1000)])
    assert totals.balances_final["holidays"] == 1000


def test_a_custom_expense_can_accumulate_into_a_pot_of_its_own() -> None:
    # "Accumulate in Month totals" gives one custom expense a pot named after it, fed only by
    # that expense's own countsToward, exactly like a built-in total is fed by its own line.
    pot = custom_pot_key("c_holiday_fund")
    holiday_fund = expense("c_holiday_fund", 15000, {"countsToward": pot})
    totals = calculate_month([holiday_fund], [Balance(pot, 100000)])
    assert totals.balances_final[pot] == 115000
    assert totals.outgoing_pence == 15000  # an ordinary expense, counted once


def test_overpaid_card_goes_negative() -> None:
    totals = calculate_month([expense("credit_card", 30000)], [Balance("credit_card", 0)])
    assert totals.balances_final["credit_card"] == -30000


def test_empty_month_is_all_zero() -> None:
    totals = calculate_month([], [])
    assert (totals.income_pence, totals.outgoing_pence, totals.remaining_pence) == (0, 0, 0)
    assert totals.balances_final == {}


def test_a_custom_expense_can_count_toward_a_total() -> None:
    card_line = expense("c_abc123", 20000, {"countsToward": "credit_card"})
    totals = calculate_month([card_line], [Balance("credit_card", 52700)])
    assert totals.balances_delta["credit_card"] == -20000
    assert totals.balances_final["credit_card"] == 32700  # 527 - 200
    assert totals.outgoing_pence == 20000  # still one ordinary expense, counted once


def test_counts_toward_is_ignored_for_an_unknown_total() -> None:
    bogus = expense("c_x", 100, {"countsToward": "holiday_fund"})
    totals = calculate_month([bogus], [Balance("savings", 0)])
    assert totals.balances_final["savings"] == 0


def test_an_income_box_can_pay_a_total_down_or_grow_it() -> None:
    refund = Entry("income", "c_refund", 19500, {"countsToward": "credit_card"})
    bonus = Entry("income", "c_bonus", 40000, {"countsToward": "savings"})
    totals = calculate_month(
        [refund, bonus], [Balance("credit_card", 67600), Balance("savings", 0)]
    )
    # Without a direction each total decides: the card is paid off, savings grow.
    assert totals.balances_final["credit_card"] == 67600 - 19500
    assert totals.balances_final["savings"] == 40000
    # Both are earmarked: counted as income, and straight out again, so nothing is left over.
    assert (totals.income_pence, totals.outgoing_pence, totals.remaining_pence) == (59500, 59500, 0)


def test_an_income_box_says_which_way_it_moves_a_total() -> None:
    def refund(direction: str):
        meta: dict[str, object] = {
            "countsToward": "credit_card",
            "countsTowardDirection": direction,
        }
        return calculate_month(
            [Entry("income", "c_refund", 19500, meta)], [Balance("credit_card", 67600)]
        ).balances_final["credit_card"]

    assert refund("subtract") == 67600 - 19500
    assert refund("add") == 67600 + 19500  # a card refund charged back, say


def test_a_mortgage_expense_pays_the_mortgage_down() -> None:
    payment = expense("c_mortgage", 90000, {"countsToward": "mortgage"})
    totals = calculate_month([payment], [Balance("mortgage", 25000000)])
    assert totals.balances_delta["mortgage"] == -90000
    assert totals.balances_final["mortgage"] == 25000000 - 90000
    assert totals.outgoing_pence == 90000


def test_earmarked_income_is_counted_in_and_straight_back_out() -> None:
    """A refund that pays the card down is real income and real money leaving, not pocket money."""
    entries = [
        Entry("income", "main_income", 378400),
        Entry("income", "c_refunds", 19500, {"countsToward": "credit_card"}),
        expense("rent", 100000),
    ]
    totals = calculate_month(entries, [Balance("credit_card", 102800)])

    assert totals.income_pence == 378400 + 19500
    assert totals.outgoing_pence == 100000 + 19500
    assert totals.remaining_pence == 278400  # unchanged by the refund: it nets out
    assert totals.balances_final["credit_card"] == 102800 - 19500


def test_an_expense_naming_a_total_is_still_money_out() -> None:
    """Money paid into savings has left this month's pocket, unlike earmarked income."""
    entries = [Entry("income", "main_income", 378400), expense("savings", 200000)]
    totals = calculate_month(entries, [Balance("savings", 0)])

    assert (totals.income_pence, totals.outgoing_pence) == (378400, 200000)
    assert totals.remaining_pence == 178400
    assert totals.balances_final["savings"] == 200000


# A mortgage of £205,733 at 2.91% a year, paying £900 a month.
MORTGAGE = Balance("mortgage", 20_573_300, 291)


def test_a_mortgage_payment_covers_the_interest_first_and_the_rest_comes_off() -> None:
    """2.91% of £205,733 is £5,986.83 a year, so £498.90 this month; £401.10 of the £900 is capital."""
    totals = calculate_month(
        [expense("c_mortgage", 90000, {"countsToward": "mortgage"})], [MORTGAGE]
    )
    assert totals.balances_interest["mortgage"] == 49890
    assert totals.balances_delta["mortgage"] == -90000 + 49890  # what came off what is owed
    assert totals.balances_final["mortgage"] == 20_573_300 - 40110
    assert totals.outgoing_pence == 90000  # the whole payment still left the account


def test_interest_is_charged_once_however_many_payments_there_are() -> None:
    totals = calculate_month(
        [
            expense("c_mortgage", 90000, {"countsToward": "mortgage"}),
            expense("c_overpay", 10000, {"countsToward": "mortgage"}),
        ],
        [MORTGAGE],
    )
    assert totals.balances_interest["mortgage"] == 49890
    assert totals.balances_final["mortgage"] == 20_573_300 + 49890 - 100000


def test_a_month_that_pays_nothing_is_charged_no_interest() -> None:
    """A month waiting to be filled in must not quietly grow the debt.

    The mortgage box carries into each new month empty, so an empty box is a line waiting for its
    amount, not a payment of nothing.
    """
    for lines in (
        [expense("rent", 100000)],
        [expense("c_mortgage", 0, {"countsToward": "mortgage"})],
    ):
        totals = calculate_month(lines, [MORTGAGE])
        assert totals.balances_interest["mortgage"] == 0
        assert totals.balances_final["mortgage"] == 20_573_300


def test_a_payment_smaller_than_the_interest_grows_the_debt() -> None:
    totals = calculate_month(
        [expense("c_mortgage", 10000, {"countsToward": "mortgage"})], [MORTGAGE]
    )
    assert totals.balances_final["mortgage"] == 20_573_300 + 49890 - 10000


def test_no_rate_means_the_whole_payment_comes_off_as_before() -> None:
    totals = calculate_month(
        [expense("c_mortgage", 90000, {"countsToward": "mortgage"})],
        [Balance("mortgage", 20_573_300)],
    )
    assert totals.balances_interest["mortgage"] == 0
    assert totals.balances_final["mortgage"] == 20_573_300 - 90000


def test_only_a_mortgage_splits_a_payment_and_a_debt_in_credit_is_charged_none() -> None:
    """A card payment comes off the card in full, rate or no rate: only a mortgage is split."""
    card = calculate_month([expense("credit_card", 30000)], [Balance("credit_card", 90000, 1999)])
    assert card.balances_interest["credit_card"] == 0
    assert card.balances_final["credit_card"] == 90000 - 30000
    # Overpaid: nothing is owed, so there is nothing to charge interest on.
    overpaid = calculate_month([expense("mortgage", 100)], [Balance("mortgage", -5000, 291)])
    assert overpaid.balances_interest["mortgage"] == 0


def test_the_built_in_mortgage_expense_pays_the_mortgage_down_on_its_own() -> None:
    """No "counts toward" needed: the Mortgage box feeds the Mortgage total, like Savings does."""
    totals = calculate_month([expense("mortgage", 90000)], [MORTGAGE])
    assert totals.balances_interest["mortgage"] == 49890
    assert totals.balances_final["mortgage"] == 20_573_300 + 49890 - 90000


def test_the_standard_worked_example() -> None:
    """£200,000 at 4.5%, paying £1,265.30: £750 of interest, £515.30 of capital, £199,484.70 left.

    I = B x r, C = M - I, and what is owed falls by C. Same numbers as the frontend's spec.
    """
    totals = calculate_month(
        [expense("c_mortgage", 126530, {"countsToward": "mortgage"})],
        [Balance("mortgage", 20_000_000, 450)],
    )
    assert totals.balances_interest["mortgage"] == 75000
    assert totals.balances_delta["mortgage"] == -51530
    assert totals.balances_final["mortgage"] == 19_948_470


# --- money in on a savings account -----------------------------------------------------------
def deposit(key: str, amount: int, account: str = POT) -> Entry:
    """A money-in line: it says how money the Savings expense moved was split, and moves none."""
    return Entry("deposit", key, amount, account_id=account)


# £1,000 saved this month, split £800 into one savings account and £200 into another, on top of
# the £2,000 and £500 those accounts had already built up. Same numbers as the frontend spec.
SPLIT = [
    Entry("income", "main_income", 300000),
    expense("savings", 100000),
    deposit("c_house", 50000),
    deposit("c_holiday", 30000),
    deposit("c_rainy", 20000, OTHER),
]
SPLIT_BALANCES = [
    Balance("savings", 500000),
    Balance(POT_TOTAL, 200000),
    Balance(OTHER_TOTAL, 50000),
]


def test_money_in_leaves_the_month_as_the_savings_expense_alone_would() -> None:
    pots = calculate_month(SPLIT, SPLIT_BALANCES)
    one_box = calculate_month(SPLIT[:2], [Balance("savings", 500000)])

    assert pots.outgoing_pence == one_box.outgoing_pence == 100000
    assert pots.remaining_pence == one_box.remaining_pence == 200000
    # Savings takes the expense and nothing else: the split must not land on top of it.
    assert pots.balances_final["savings"] == one_box.balances_final["savings"] == 600000


def test_money_in_builds_up_its_own_account_total() -> None:
    totals = calculate_month(SPLIT, SPLIT_BALANCES)
    # What the account carried in plus what went in this month, each account on its own.
    assert totals.balances_final[POT_TOTAL] == 280000
    assert totals.balances_final[OTHER_TOTAL] == 70000
    assert totals.balances_delta[POT_TOTAL] == 80000
    assert totals.balances_delta[OTHER_TOTAL] == 20000


def test_an_account_total_goes_on_accumulating_with_nothing_re_entered() -> None:
    """Next month starts from this month's total, so the one after adds to the pair of them."""
    november = calculate_month(SPLIT, SPLIT_BALANCES)
    december = calculate_month(
        [
            Entry("income", "main_income", 300000),
            expense("savings", 10000),
            deposit("c_house", 10000),
        ],
        [Balance(POT_TOTAL, november.balances_final[POT_TOTAL])],
    )
    assert december.balances_final[POT_TOTAL] == 290000


def test_money_in_is_invisible_to_the_month_without_a_savings_expense_to_split() -> None:
    totals = calculate_month(
        [Entry("income", "main_income", 300000), deposit("c_house", 80000)],
        [Balance("savings", 500000), Balance(POT_TOTAL, 0)],
    )
    assert (totals.outgoing_pence, totals.remaining_pence) == (0, 300000)
    assert totals.balances_final["savings"] == 500000
    assert totals.balances_final[POT_TOTAL] == 80000


def test_money_in_feeds_its_own_account_even_if_an_older_line_names_a_total() -> None:
    stale = Entry("deposit", "c_house", 80000, {"countsToward": "savings"}, account_id=POT)
    assert linked_balance(stale) == POT_TOTAL
    totals = calculate_month([stale], [Balance("savings", 500000), Balance(POT_TOTAL, 0)])
    assert totals.balances_final["savings"] == 500000
    assert totals.balances_final[POT_TOTAL] == 80000
    assert totals.outgoing_pence == 0


def test_an_account_total_is_charged_no_interest() -> None:
    """Only a debt charges interest; a rate on a savings pot would quietly grow it."""
    totals = calculate_month([deposit("c_house", 10000)], [Balance(POT_TOTAL, 1_000_000, 450)])
    assert totals.balances_interest[POT_TOTAL] == 0
    assert totals.balances_final[POT_TOTAL] == 1_010_000
