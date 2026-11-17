from fastapi.testclient import TestClient

from app.main import app

client = TestClient(app)


def test_health_endpoint() -> None:
    response = client.get("/health")

    assert response.status_code == 200
    assert response.json() == {"status": "ok", "service": "finance-tracker-backend"}


def test_dashboard_summary_endpoint() -> None:
    response = client.get("/api/dashboard/summary")

    assert response.status_code == 200
    assert response.json() == {
        "total_outgoing": 0,
        "remaining": 0,
        "savings_total": 0,
        "credit_card_remaining": 0,
        "tax_saved": 0,
    }


def test_action_publish_endpoint() -> None:
    payload = {"amount": 125.5, "category": "housing"}
    response = client.post("/api/actions/add_expense", json=payload)

    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "accepted"
    assert body["result"]["action"] == "add_expense"
    assert body["result"]["payload"] == payload
