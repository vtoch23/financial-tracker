# Financial Tracker

A monthly budget tracker modelled on a spreadsheet: money **in and out of each account**, custom expense fields per account, and carried-forward **savings, tax saved and credit card** balances, with **pocket money remaining** for the month.

It is also a small showcase of event-driven backend patterns: commands and events over Azure Service Bus, outbox/inbox idempotency, queue-triggered Container App Jobs, and feature flags.

**Stack:** FastAPI + SQLAlchemy/Alembic + PostgreSQL, Angular + Tailwind, Azure Service Bus, Container App Jobs.

## How a month is saved

```
Angular  --POST /api/months/{YYYY-MM}/save (JWT, Idempotency-Key)-->  FastAPI
FastAPI  --one transaction-->  commands(pending) + outbox(month.save)       --> 202 + commandId
relay    outbox --> Service Bus topic (MessageId = key, session = user:month)
job      subscription --> inbox claim, stale-revision guard, replace entries/balances,
                          recompute totals, carry balances to next month, outbox(month.saved)
Angular  polls GET /api/commands/{id}  (pending -> succeeded)
```

- **Custom fields are rows, not columns**: `month_entries` has `kind`, `key`, `label`, `is_custom`, `account_id`, `amount_pence`. Adding a field never needs a migration.
- Money is integer pence. A saved month is never rewritten by carry-forward.
- An account can be **funded from** any other: it shows a read-only "Move to here" equal to everything it has to cover, and the funding account shows what is left to move. Chains are allowed (current -> card -> savings pot) and each link's transfer grows by what it passes on; only a loop is refused. Transfers never change month totals.
- A **savings account takes money-in lines** (`kind = 'deposit'`): named pots that say how the month's saving was split up inside the account holding it. The Savings expense is the saving and the only thing that feeds the Savings total, so a deposit takes nothing off the month — counting it would take the same money off twice. What it feeds instead is that account's own carried total, `month_balances.key = 'deposits_<account id>'`, shown in Month totals as "&lt;account name&gt; total": it starts at what last month finished at (or a figure typed with **Edit start**), this month's lines add to it, and it carries on month after month like any other pot. No migration was needed for it — the key is free-form.
- Expenses are **dragged by their handle** between accounts and into any order (Alt + arrow keys without a mouse); the order is the `position` the payload sends. **Clear all** zeroes every amount and leaves each total at the figure the month started from. A **6 months overview** reads six months of totals side by side, and the **i** button explains the whole page.
- Register/login are synchronous (JWT returned immediately) and publish `user.registered` / `user.logged_in` as side-effect events.

## Run locally

```bash
make install                      # venv, Python deps, npm deps
cp .env.example .env
docker compose up -d postgres     # database
make migrate                      # alembic upgrade head
make backend                      # API on :8000
make frontend                     # UI on :4200
```

**Local messaging:** `.env` sets `MESSAGING_MODE=inprocess`, so the API processes saves itself with the same handlers (no broker needed). Set `servicebus` to use the relay and jobs instead.

Jobs (need the Service Bus emulator): `docker compose --profile jobs up --build`. The same backend image runs every entry point:
`python -m app.jobs <month.save | user.registered | user.logged_in | relay>`.

## Tests and checks

```bash
make test-backend                                  # SQLite, fast
TEST_DATABASE_URL=postgresql+psycopg://... make test-backend-postgres   # real Postgres
cd frontend && npm run test:ci                     # Karma, headless Chrome
make lint && make check-pyright && make check-frontend
```

## Verification status

Verified: backend tests on SQLite and Postgres, Alembic migrations (`alembic check` clean), frontend build and unit tests, and a browser run of register, edit, save (202, pending), job handler, reload from DB, carry-forward to the next month.

**Not yet verified:** the Service Bus sender/receiver (`app/messaging/servicebus.py`, `app/jobs/runner.py::run_job`) has not been run against the emulator or Azure; the job handler was exercised directly. Terraform, App Configuration flags, Key Vault and CI deploy are not built yet (flags are env vars for now).

## Layout

- `backend/`: FastAPI app, models, `services/`, `jobs/` (Container App Job entry points), `migrations/`, `tests/`
- `frontend/`: Angular app (`src/app/month/` is the monthly workspace)
- `infra/`: Terraform (placeholder, to be rebuilt for the new plan)
- `docker-compose.yml`: Postgres, Service Bus emulator, API, and jobs (profile `jobs`)
