# Architecture

A monthly budget tracker: FastAPI + SQLAlchemy/Alembic + PostgreSQL backend, Angular + Tailwind
frontend, event-driven via Azure Service Bus (outbox/inbox), Container App Jobs for async work.
See [README.md](README.md) for the product pitch and run instructions. This file is for anyone
(human or agent) about to change the system: what each piece owns and why it's shaped that way.

## Request flow: saving a month

```
Angular  --POST /api/months/{YYYY-MM}/save (JWT, Idempotency-Key)-->  FastAPI
FastAPI  --one transaction-->  commands(pending) + outbox(month.save)       --> 202 + commandId
relay    outbox --> Service Bus topic (MessageId = key, session = user:month)
job      subscription --> inbox claim, stale-revision guard, replace entries/balances,
                          recompute totals, carry balances to next month, outbox(month.saved)
Angular  polls GET /api/commands/{id}  (pending -> succeeded)
```

Locally, `MESSAGING_MODE=inprocess` skips the broker: `app/services/local_transport.py`
(`deliver_pending`, scheduled as a `BackgroundTasks` job in `main.py`) runs the same handlers
in-process right after the response. `servicebus` mode is for the real relay + job containers.

## Backend layout (`backend/app/`)

| Path | Owns |
|---|---|
| `main.py` | FastAPI routes only — parsing, auth dependency, calling a service, shaping the response. No business logic. |
| `models/finance.py` | SQLAlchemy models — the only place table shape and constraints live. Read the docstrings before touching `MonthEntry`/`MonthBalance`: they explain *why* deposit/transfer/custom-field exist as rows. |
| `schemas/month.py` | Pydantic payload shapes for the save endpoint (wire format, camelCase via aliases). |
| `services/month_save.py` | The save command: validates payload against current state, writes commands+outbox in one transaction. This is the "write" side. |
| `services/summary.py` | Recomputes totals/balances from entries — the "read model" math shared by save processing and the job handler. Owns `custom_pot_key`, `deposit_balance_key`. |
| `services/auth.py` | Register/login/refresh, JWT issuance. |
| `services/outbox.py` | Outbox row helpers used by the services above. |
| `services/local_transport.py` | In-process delivery used only when `MESSAGING_MODE=inprocess` (local dev/tests). |
| `jobs/` | Container App Job entry points (`python -m app.jobs <job-name>`), the async consumer side: inbox claim, stale-revision guard, apply, re-publish. |
| `messaging/servicebus.py` | Azure Service Bus sender/receiver. **Not yet verified against a real broker/emulator** — treat changes here as higher-risk. |
| `migrations/versions/` | One Alembic migration per schema change. Model change without a migration = broken `alembic check`. |

### Data model, in one paragraph

Money is always integer pence. `Account` is a place money sits (`kind`: current/savings/credit/
cash/investments/mortgage). `Month` is one user-month; totals are frozen at save time and never
rewritten by carry-forward. `MonthEntry` is one line (income/expense/deposit/transfer); **custom
fields are rows, not columns** (`is_custom`, free-form `key`), so adding a field is a data change,
never a migration. `MonthBalance` is a carried-forward pot (savings, tax, credit card, mortgage,
or an account's own `deposits_<account id>` total) with `base_pence` (carried in, or manually
typed — see `base_is_manual`), `delta_pence` (this month's movement), `final_pence`. `Command` is
the async-status row the frontend polls; `Outbox`/`Inbox` are the reliability pair for
publish-once / handle-once.

A `deposit`-kind entry records money (already counted as an expense) landing in a savings/
investment account — it changes no month total, only that account's own carried pot, because
counting it again would double-count. A `transfer`-kind entry (a "Deposit" line with
`source_account_id`) models money moving between accounts with per-account math that lives
**frontend-only** (`month-calc.ts`) — the backend stores it but doesn't do that arithmetic.

## Frontend layout (`frontend/src/app/`)

Angular (standalone components, no NgModules), Tailwind for styling.

| Path | Owns |
|---|---|
| `month/month.model.ts` | TypeScript shapes mirroring the backend payload/response (camelCase). |
| `month/month-payload.ts` | Builds the save request payload from in-memory state. |
| `month/month-calc.ts` | **All derived math**: per-account totals, funding chains ("move to here"), pot balances, interest. If a number on screen is computed rather than typed, it's computed here. Covered by `month-calc.spec.ts`. |
| `month/month-workspace.component.ts` | The monthly workspace page — large (~1600 lines) because it's the one screen that owns accounts, entries, drag-and-drop ordering, dialogs. When adding a feature here, look for an existing dialog/section pattern first rather than growing the component further; several dialogs are already split out (`confirm-dialog`, `info-dialog`, `overview-dialog`, `auth-panel`). |
| `month/*-dialog.component.ts` | Modal dialogs split out of the workspace. |
| `core/services/action.service.ts` | HTTP calls to the backend + polling `GET /api/commands/{id}` until a save resolves. |

## Testing

- Backend: `backend/tests/`, pytest, SQLite by default (`make test-backend`), optionally real
  Postgres (`TEST_DATABASE_URL=... make test-backend-postgres`). `conftest.py`'s `_hermetic_settings`
  fixture forces `messaging_mode=servicebus` for most tests so they only *queue* work and never
  depend on `.env`, a real broker, or in-process delivery — except the one test that explicitly
  flips it. `month_payload()` in `conftest.py` is the canonical fixture for a full save payload;
  extend it with `**overrides` rather than hand-building payloads in new tests.
- Frontend: Karma + headless Chrome (`npm run test:ci`), `month-calc.spec.ts` is the main spec for
  derived-math correctness.
- Checks: `make lint` (Ruff), `make check-pyright`, `make check-frontend` (production build).

## Verification status (keep this updated)

Verified: backend tests (SQLite + Postgres), `alembic check` clean, frontend build + unit tests,
and a manual browser run of register/edit/save/reload/carry-forward.
**Not yet verified:** the real Service Bus sender/receiver and job containers against the
emulator/Azure — don't assume `messaging/servicebus.py` or `jobs/runner.py::run_job` work
end-to-end just because the code compiles. Terraform/App Configuration/Key Vault/CI deploy are
placeholders.
