import os
import uuid

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.db import Base, get_db
from app.main import app
from app.services.summary import custom_pot_key, deposit_balance_key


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
    # Eager relay opens its own SessionLocal() and a Service Bus client; neither has a real
    # broker/database to reach here. The one test exercising eager relay turns it back on itself.
    monkeypatch.setattr(settings, "relay_eagerly_enabled", False)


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
CREDIT = uuid.UUID("00000000-0000-0000-0000-0000000000a2")

# There are no fixed built-in pots any more: "savings" and "tax" are plain custom expenses that
# each made a pot of their own with "Create a pot", and "credit_card" points at CREDIT's own pot
# (CREDIT is a credit-kind account, so it carries one automatically).
SAVINGS_POT = custom_pot_key("savings")
TAX_POT = custom_pot_key("tax")
CREDIT_POT = deposit_balance_key(CREDIT)


def _expense(key: str, label: str, pence: int, account=MAIN, **extra) -> dict:
    return {
        "kind": "expense",
        "key": key,
        "label": label,
        "amountPence": pence,
        "accountId": str(account),
        "isCustom": True,
        **extra,
    }


def month_payload(**overrides) -> dict:
    payload = {
        "month": "2026-11-01",
        "revision": 1,
        "schemaVersion": 1,
        "accounts": [
            {"id": str(MAIN), "name": "Main account", "kind": "current"},
            {"id": str(CREDIT), "name": "Credit card", "kind": "credit"},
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
            _expense("c_massage", "Massage", 5000, CREDIT),
            # Each of these points at a pot of its own via "Create a pot" / its account's pot.
            _expense("savings", "Savings", 20000, meta={"countsToward": SAVINGS_POT}),
            _expense("tax", "Tax", 8000, meta={"countsToward": TAX_POT}),
            _expense("credit_card", "Credit card", 30000, meta={"countsToward": CREDIT_POT}),
        ],
        "balances": [
            {"key": SAVINGS_POT, "label": "Savings", "basePence": 50000},
            {"key": TAX_POT, "label": "Tax saved", "basePence": 10000},
            {"key": CREDIT_POT, "label": "Credit card remaining", "basePence": 90000},
        ],
    }
    payload.update(overrides)
    return payload
