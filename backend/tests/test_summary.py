from app.services.summary import calculate_summary


def test_calculate_summary_from_income_and_expenses() -> None:
    summary = calculate_summary(
        income=4200,
        budget_items={
            "rent": 1200,
            "groceries": 450,
            "transport": 180,
        },
        bills={
            "phone": 40,
            "gym": 55,
        },
        savings_total=600,
        tax_saved=150,
        credit_card_balance=220,
    )

    assert summary == {
        "total_outgoing": 1925,
        "remaining": 1525,
        "savings_total": 600,
        "credit_card_remaining": 220,
        "tax_saved": 150,
    }


def test_calculate_summary_handles_zero_values() -> None:
    summary = calculate_summary(
        income=0,
        budget_items={},
        bills={},
        savings_total=0,
        tax_saved=0,
        credit_card_balance=0,
    )

    assert summary == {
        "total_outgoing": 0,
        "remaining": 0,
        "savings_total": 0,
        "credit_card_remaining": 0,
        "tax_saved": 0,
    }
