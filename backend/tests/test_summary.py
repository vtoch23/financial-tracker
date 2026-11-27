from dataclasses import dataclass, field
from uuid import UUID

from app.services.summary import calculate_month
from tests.conftest import CARD, MAIN


@dataclass(frozen=True)
class Entry:
    kind: str
    key: str
    amount_pence: int
    account_id: UUID
    meta: dict[str, object] = field(default_factory=dict)


@dataclass(frozen=True)
class Balance:
    key: str
    base_pence: int


def expense(key: str, amount: int, account: UUID) -> Entry:
    return Entry("expense", key, amount, account)


def month_entries() -> list[Entry]:
    return [
        Entry("income", "main_income", 300000, MAIN),
        expense("rent", 100000, MAIN),
        expense("groceries", 20000, MAIN),
        expense("c_massage", 5000, CARD),
        expense("savings", 20000, MAIN),
        expense("tax", 8000, MAIN),
        expense("credit_card", 30000, MAIN),
    ]


BALANCES = [Balance("savings", 50000), Balance("tax_saved", 10000), Balance("credit_card", 90000)]


def test_month_totals_and_per_account() -> None:
    totals = calculate_month(month_entries(), BALANCES)

    assert totals.income_pence == 300000
    # 125,000 spending + 20,000 savings + 8,000 tax + 30,000 card payment, counted once each
    assert totals.outgoing_pence == 183000
    assert totals.remaining_pence == 117000
    assert totals.balances_delta == {"savings": 20000, "tax_saved": 8000, "credit_card": 30000}
    assert totals.balances_final == {"savings": 70000, "tax_saved": 18000, "credit_card": 60000}
    assert totals.per_account[MAIN].income_pence == 300000
    assert totals.per_account[MAIN].outgoing_pence == 178000
    assert totals.per_account[MAIN].net_pence == 122000
    assert totals.per_account[CARD].outgoing_pence == 5000


def test_tax_expense_feeds_tax_saved_total() -> None:
    totals = calculate_month([expense("tax", 12345, MAIN)], [Balance("tax_saved", 1000)])
    assert totals.balances_final["tax_saved"] == 13345


def test_a_custom_field_named_tax_does_not_move_balances() -> None:
    totals = calculate_month([expense("c_abc123", 500, MAIN)], [Balance("tax_saved", 1000)])
    assert totals.balances_final["tax_saved"] == 1000


def test_overpaid_card_goes_negative() -> None:
    totals = calculate_month([expense("credit_card", 30000, MAIN)], [Balance("credit_card", 0)])
    assert totals.balances_final["credit_card"] == -30000


def test_empty_month_is_all_zero() -> None:
    totals = calculate_month([], [])
    assert (totals.income_pence, totals.outgoing_pence, totals.remaining_pence) == (0, 0, 0)
    assert totals.balances_final == {}


@dataclass(frozen=True)
class Acct:
    id: UUID
    funded_by_account_id: UUID | None = None


def test_funded_account_is_topped_up_by_its_own_expenses_without_changing_totals() -> None:
    accounts = [Acct(MAIN), Acct(CARD, funded_by_account_id=MAIN)]
    totals = calculate_month(month_entries(), BALANCES, accounts)

    # Month totals are identical to the unfunded case: expenses already reduced income.
    assert (totals.income_pence, totals.outgoing_pence, totals.remaining_pence) == (
        300000,
        183000,
        117000,
    )

    funded = totals.per_account[CARD]
    assert (funded.outgoing_pence, funded.transfer_in_pence, funded.net_pence) == (5000, 5000, 0)
    main = totals.per_account[MAIN]
    assert (main.transfer_out_pence, main.transfer_in_pence) == (5000, 0)
    # The funding account's net equals pocket money when everything else is funded from it.
    assert main.net_pence == totals.remaining_pence


def test_funded_account_with_no_expenses_needs_no_transfer() -> None:
    other = UUID("00000000-0000-0000-0000-0000000000a3")
    totals = calculate_month([], [], [Acct(MAIN), Acct(other, funded_by_account_id=MAIN)])
    assert totals.per_account[other].transfer_in_pence == 0
    assert totals.per_account[MAIN].transfer_out_pence == 0


def test_available_to_move_is_income_minus_own_expenses() -> None:
    accounts = [Acct(MAIN), Acct(CARD, funded_by_account_id=MAIN)]
    totals = calculate_month(month_entries(), BALANCES, accounts)

    main = totals.per_account[MAIN]
    assert main.available_pence == 300000 - 178000  # 122,000 left after its own expenses
    assert main.available_pence - main.transfer_out_pence == totals.remaining_pence
    assert totals.per_account[CARD].available_pence == 0  # funded account is topped up to zero


def test_a_custom_expense_can_count_toward_a_total() -> None:
    card_line = Entry("expense", "c_abc123", 20000, MAIN, {"countsToward": "credit_card"})
    totals = calculate_month([card_line], [Balance("credit_card", 52700)])
    assert totals.balances_delta["credit_card"] == 20000
    assert totals.balances_final["credit_card"] == 32700  # 527 - 200
    assert totals.outgoing_pence == 20000  # still one ordinary expense, counted once


def test_counts_toward_is_ignored_for_unknown_targets_and_income() -> None:
    bogus = Entry("expense", "c_x", 100, MAIN, {"countsToward": "mortgage"})
    income = Entry("income", "c_y", 100, MAIN, {"countsToward": "savings"})
    totals = calculate_month([bogus, income], [Balance("savings", 0)])
    assert totals.balances_final["savings"] == 0
