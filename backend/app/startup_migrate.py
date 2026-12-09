"""Startup entrypoint: run `alembic upgrade head` before the API starts serving traffic.

Replaces `caj-migrate`, a manually-triggered Container App Job that `deploy.yml` used to start
and poll before rolling the API container onto a new image. The API container now migrates
itself on boot instead (wired into `Dockerfile`'s `CMD`, ahead of uvicorn) — which only works
because the container already runs inside the same VNet the Postgres flexible server is
restricted to (it has no public network access, which is the only reason a separate job existed
in the first place: nothing outside that VNet could reach the database to migrate it any other
way).

The API's Container App scales `min_replicas = 1, max_replicas = 10`, so a rolling deploy can
start several replicas of the new image at once, each about to run this same startup step
concurrently. Unlike row writes, DDL isn't protected by the usual transaction isolation two
replicas would otherwise rely on — two of them racing `alembic upgrade head` against the same
schema can both decide a revision isn't applied yet and both try to apply it. A session-level
Postgres advisory lock (`pg_advisory_lock`) serialises that without needing any schema of its own
to store a lock in (a hand-rolled "migrations_lock" row would have to exist *before* the very
first migration creates any tables, which is circular) and without risking a stuck lock: Postgres
releases it automatically if the holding session disconnects, so a replica that crashes mid
migration can't leave every future deploy blocked forever. Every replica contends for the same
fixed lock id, so the second and third one simply block until the first finishes, then run
`alembic upgrade head` themselves and no-op because head is already applied.
"""

from __future__ import annotations

import sys
from pathlib import Path

import structlog
from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, text

from app.config import settings

logger = structlog.get_logger()

# backend/app/startup_migrate.py -> backend/, where alembic.ini and migrations/ live (matches the
# Dockerfile's COPY layout: app/, alembic.ini, migrations/ all sit under /app).
_BACKEND_DIR = Path(__file__).resolve().parents[1]

# Arbitrary fixed bigint identifying "finance-tracker's migration lock" to Postgres's advisory
# lock table. The value itself is meaningless — it only has to stay constant across every replica
# and every deploy, since they all need to contend for the *same* lock id to serialise on it.
MIGRATION_ADVISORY_LOCK_ID = 7_241_958_301_442


def _alembic_config() -> Config:
    """Point Alembic at this package's own ini/migrations, not whatever the cwd happens to be.

    `make migrate` gets this for free by `cd`-ing into `backend/` first; running Alembic
    programmatically from inside `app.startup_migrate` doesn't, so resolve both paths from this
    file's own location instead.
    """
    cfg = Config(str(_BACKEND_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(_BACKEND_DIR / "migrations"))
    return cfg


def run_startup_migrations() -> None:
    """Run `alembic upgrade head`, serialised across replicas by a Postgres advisory lock.

    `pg_advisory_lock` only exists on Postgres. Outside it (the SQLite engine `tests/conftest.py`
    builds its own schema against directly, without ever calling this) there is no concurrent
    -replica problem to guard against either — only one dev process ever touches that database —
    so this no-ops rather than attempting Postgres-only SQL against a database that doesn't
    support it.
    """
    engine = create_engine(settings.database_url)
    try:
        if engine.dialect.name != "postgresql":
            logger.info("startup_migration_skipped", dialect=engine.dialect.name)
            return
        with engine.connect() as conn:
            conn.execute(text("SELECT pg_advisory_lock(:id)"), {"id": MIGRATION_ADVISORY_LOCK_ID})
            try:
                command.upgrade(_alembic_config(), "head")
            finally:
                conn.execute(
                    text("SELECT pg_advisory_unlock(:id)"), {"id": MIGRATION_ADVISORY_LOCK_ID}
                )
    finally:
        engine.dispose()


def main() -> int:
    logger.info("startup_migration_begin")
    try:
        run_startup_migrations()
    except Exception:
        # Non-zero exit so the container crash-loops instead of serving traffic against a
        # stale/half-migrated schema.
        logger.exception("startup_migration_failed")
        return 1
    logger.info("startup_migration_complete")
    return 0


if __name__ == "__main__":
    sys.exit(main())
