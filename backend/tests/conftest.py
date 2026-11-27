import os
import uuid

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.db import Base, get_db
from app.main import app


@pytest.fixture(autouse=True)
def _hermetic_settings(monkeypatch):
    """Tests must never depend on the developer's .env or reach a real database or broker.

    .env sets MESSAGING_MODE=inprocess for local runs; here the API must only queue work, and the
    one test that exercises in-process delivery switches it on explicitly with its own session.
    """
    from app.config import settings

    monkeypatch.setattr(settings, "messaging_mode", "servicebus")
    monkeypatch.setattr(settings, "feature_job_execution_enabled", True)
    monkeypatch.setattr(settings, "feature_month_save_enabled", True)


@pytest.fixture()
def session_factory():
    # TEST_DATABASE_URL=postgresql+psycopg://... runs the suite against real Postgres.
    url = os.getenv("TEST_DATABASE_URL")
    if url:
        engine = create_engine(url)
    else:
        engine = create_engine(
            "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool
        )

        @event.listens_for(engine, "connect")
        def _fk_on(dbapi_conn, _):  # SQLite ignores foreign keys unless asked
            dbapi_conn.execute("PRAGMA foreign_keys=ON")

    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    yield sessionmaker(bind=engine, expire_on_commit=False)
    engine.dispose()


@pytest.fixture()
def db(session_factory):
    with session_factory() as session:
        yield session


@pytest.fixture()
def client(session_factory):
    def _get_db():
        with session_factory() as session:
            yield session

    app.dependency_overrides[get_db] = _get_db
    yield TestClient(app)
    app.dependency_overrides.clear()


# --- fixtures shared by the month tests (anonymised numbers) ---------------------------------
MAIN = uuid.UUID("00000000-0000-0000-0000-0000000000a1")
CARD = uuid.UUID("00000000-0000-0000-0000-0000000000a2")


def _expense(key: str, label: str, pence: int, account=MAIN, **extra) -> dict:
    return {
        "kind": "expense",
        "key": key,
        "label": label,
        "amountPence": pence,
        "accountId": str(account),
        **extra,
    }


def month_payload(**overrides) -> dict:
    payload = {
        "month": "2026-11-01",
        "revision": 1,
        "schemaVersion": 1,
        "accounts": [
            {"id": str(MAIN), "name": "Main account", "kind": "current"},
            {"id": str(CARD), "name": "Credit card", "kind": "credit_card"},
        ],
        "entries": [
            {
                "kind": "income",
                "key": "main_income",
                "label": "Main income",
                "amountPence": 300000,
                "accountId": str(MAIN),
            },
            _expense("rent", "Rent", 100000),
            _expense("groceries", "Groceries", 20000),
            _expense("c_massage", "Massage", 5000, CARD, isCustom=True),
            # Linked expenses: these also move the carried-forward balances.
            _expense("savings", "Savings", 20000),
            _expense("tax", "Tax", 8000),
            _expense("credit_card", "Credit card", 30000),
        ],
        "balances": [
            {"key": "savings", "label": "Savings", "basePence": 50000},
            {"key": "tax_saved", "label": "Tax saved", "basePence": 10000},
            {"key": "credit_card", "label": "Credit card remaining", "basePence": 90000},
        ],
    }
    payload.update(overrides)
    return payload
