from collections.abc import Mapping


def _as_int(value: int | float | None) -> int:
    if value is None:
        return 0
    return int(value)


def calculate_summary(
    income: int | float,
    budget_items: Mapping[str, int | float] | None = None,
    bills: Mapping[str, int | float] | None = None,
    savings_total: int | float = 0,
    tax_saved: int | float = 0,
    credit_card_balance: int | float = 0,
) -> dict[str, int]:
    """Compute the dashboard totals for a month from income and spending inputs."""
    budget_amounts = budget_items or {}
    bill_amounts = bills or {}

    total_outgoing = _as_int(sum(budget_amounts.values()) + sum(bill_amounts.values()))
    remaining = _as_int(income) - total_outgoing - _as_int(savings_total) - _as_int(tax_saved)

    return {
        "total_outgoing": total_outgoing,
        "remaining": remaining,
        "savings_total": _as_int(savings_total),
        "credit_card_remaining": _as_int(credit_card_balance),
        "tax_saved": _as_int(tax_saved),
    }


def get_dashboard_summary() -> dict[str, int]:
    """Return a calculated summary using the current local demo values."""
    return calculate_summary(
        income=0,
        budget_items={},
        bills={},
        savings_total=0,
        tax_saved=0,
        credit_card_balance=0,
    )
