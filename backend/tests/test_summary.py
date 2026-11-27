from dataclasses import dataclass, field

from app.services.summary import calculate_month


@dataclass(frozen=True)
class Entry:
    kind: str
    key: str
    amount_pence: int
    meta: dict[str, object] = field(default_factory=dict)


@dataclass(frozen=True)
class Balance:
    key: str
    base_pence: int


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
BALANCES = [Balance("savings", 50000), Balance("tax_saved", 10000), Balance("credit_card", 90000)]


def test_month_totals() -> None:
    totals = calculate_month(MONTH, BALANCES)

    assert totals.income_pence == 300000
    # 125,000 spending + 20,000 savings + 8,000 tax + 30,000 card payment, counted once each
    assert totals.outgoing_pence == 183000
    assert totals.remaining_pence == 117000
    assert totals.balances_delta == {"savings": 20000, "tax_saved": 8000, "credit_card": 30000}
    assert totals.balances_final == {"savings": 70000, "tax_saved": 18000, "credit_card": 60000}


def test_tax_expense_feeds_tax_saved_total() -> None:
    totals = calculate_month([expense("tax", 12345)], [Balance("tax_saved", 1000)])
    assert totals.balances_final["tax_saved"] == 13345


def test_a_custom_field_named_tax_does_not_move_balances() -> None:
    totals = calculate_month([expense("c_abc123", 500)], [Balance("tax_saved", 1000)])
    assert totals.balances_final["tax_saved"] == 1000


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
    assert totals.balances_delta["credit_card"] == 20000
    assert totals.balances_final["credit_card"] == 32700  # 527 - 200
    assert totals.outgoing_pence == 20000  # still one ordinary expense, counted once


def test_counts_toward_is_ignored_for_unknown_targets_and_income() -> None:
    bogus = expense("c_x", 100, {"countsToward": "mortgage"})
    income = Entry("income", "c_y", 100, {"countsToward": "savings"})
    totals = calculate_month([bogus, income], [Balance("savings", 0)])
    assert totals.balances_final["savings"] == 0
