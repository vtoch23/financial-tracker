"""`app.startup_migrate`'s Postgres advisory-lock serialisation.

`pg_advisory_lock` doesn't exist outside Postgres, so these tests stub the engine/alembic calls
rather than running a real migration — `backend/tests/conftest.py`'s own schema setup
(`Base.metadata.create_all`) never calls this module at all, and `TEST_DATABASE_URL`'s real
Postgres already starts from a schema these migrations have already been applied to, so there's
no clean way to exercise a real `alembic upgrade head` here without fighting the fixtures that
build it. The one thing worth a real (non-Postgres) run is the no-op path, since that's exactly
the guard against breaking the SQLite-based test suite / local dev.
"""

from __future__ import annotations

from unittest.mock import MagicMock, call

import pytest

from app.config import settings
from app.startup_migrate import MIGRATION_ADVISORY_LOCK_ID, run_startup_migrations


def test_skips_entirely_on_a_non_postgres_dialect(monkeypatch) -> None:
    """SQLite (what the rest of the suite's `db`/`client` fixtures run against) has no advisory
    lock and no concurrent-replica problem to guard against, so this must no-op rather than try
    Postgres-only SQL or a real Alembic run against it."""
    monkeypatch.setattr(settings, "database_url", "sqlite:///:memory:")
    monkeypatch.setattr(
        "app.startup_migrate.command.upgrade",
        lambda *a, **k: pytest.fail("must not run Alembic against a non-Postgres database"),
    )

    run_startup_migrations()  # must return normally, not raise


def test_acquires_and_releases_the_advisory_lock_around_the_upgrade(monkeypatch) -> None:
    """On Postgres, the upgrade must happen strictly between lock acquisition and release, on the
    same connection, so a concurrent replica genuinely blocks until this one finishes."""
    conn = MagicMock()
    conn.__enter__.return_value = conn
    conn.__exit__.return_value = False
    engine = MagicMock()
    engine.dialect.name = "postgresql"
    engine.connect.return_value = conn

    calls: list[str] = []
    conn.execute.side_effect = lambda stmt, params=None: calls.append(
        "lock" if "pg_advisory_lock" in str(stmt) else "unlock"
    )

    monkeypatch.setattr("app.startup_migrate.create_engine", lambda url: engine)
    monkeypatch.setattr(
        "app.startup_migrate.command.upgrade", lambda cfg, rev: calls.append("upgrade")
    )

    run_startup_migrations()

    assert calls == ["lock", "upgrade", "unlock"]
    engine.dispose.assert_called_once()
    # Every replica must contend for the exact same lock id to actually serialise on each other.
    lock_call, unlock_call = conn.execute.call_args_list[0], conn.execute.call_args_list[1]
    assert lock_call == call(lock_call.args[0], {"id": MIGRATION_ADVISORY_LOCK_ID})
    assert unlock_call == call(unlock_call.args[0], {"id": MIGRATION_ADVISORY_LOCK_ID})


def test_releases_the_lock_even_when_the_upgrade_fails(monkeypatch) -> None:
    """A migration that fails mid-way must not leave the advisory lock held — Postgres already
    releases it if the session disconnects, but this must not depend on that as the only path."""
    conn = MagicMock()
    conn.__enter__.return_value = conn
    conn.__exit__.return_value = False
    engine = MagicMock()
    engine.dialect.name = "postgresql"
    engine.connect.return_value = conn

    calls: list[str] = []
    conn.execute.side_effect = lambda stmt, params=None: calls.append(
        "lock" if "pg_advisory_lock" in str(stmt) else "unlock"
    )

    def _boom(cfg, rev):
        raise RuntimeError("migration failed")

    monkeypatch.setattr("app.startup_migrate.create_engine", lambda url: engine)
    monkeypatch.setattr("app.startup_migrate.command.upgrade", _boom)

    with pytest.raises(RuntimeError, match="migration failed"):
        run_startup_migrations()

    assert calls == ["lock", "unlock"]
    engine.dispose.assert_called_once()
