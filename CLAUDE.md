# financial-tracker — agent instructions

Read [ARCHITECTURE.md](ARCHITECTURE.md) first for system shape, data model, and file ownership.
This file is conventions + how to work efficiently in this repo.

## Conventions

- **Money is integer pence**, always. Never floats, never major-unit decimals, in backend or
  frontend.
- **Custom fields are rows, not columns.** Adding a budget line/field type is a data change
  (`MonthEntry`/`UserField` with `is_custom=true` and a free-form `key`), not a migration or a
  new column. If a task description implies a new column for something user-configurable, that's
  a sign to re-read `models/finance.py`'s docstrings before writing a migration.
- **A saved month's totals are frozen at save time.** Carry-forward never rewrites a past month.
- **Transfer/funding math is frontend-only** (`month-calc.ts`). The backend persists transfer
  entries but does not compute funding-chain arithmetic — don't add that logic to
  `services/summary.py` or `services/month_save.py`.
- **Every model change needs an Alembic migration** in `backend/migrations/versions/`, numbered
  sequentially (`00NN_description.py`). Run `make migrate` locally; `alembic check` must stay
  clean.
- **Backend error shape** is always `{"detail": {"message": ..., "details": {}}}` — use
  `api_error()` in `main.py`, don't raise raw `HTTPException`.
- **Comments only for non-obvious "why"** (a hidden invariant, a workaround, a subtlety that'd
  surprise a reader) — see the docstrings in `models/finance.py` as the house style. Don't add
  comments that restate what the code says.
- **Branch/commit convention**: `fix/FIT-<n>: <description>` (Linear ticket prefix), matching
  `git log`.
- Angular: standalone components only, no NgModules. Prefer splitting a new dialog/section out of
  `month-workspace.component.ts` into its own `*-dialog.component.ts` rather than growing that
  file further — it's already ~1600 lines.

## Commands

```bash
make backend                      # API on :8000 (needs postgres via `docker compose up -d postgres` + `make migrate`)
make frontend                     # UI on :4200
make test-backend                 # pytest, SQLite
TEST_DATABASE_URL=... make test-backend-postgres
cd frontend && npm run test:ci    # Karma, headless Chrome
make lint && make check-pyright && make check-frontend
```

Always run the relevant backend checks (`lint`, `check-pyright`, `test-backend`) after a backend
change, and `check-frontend`/`npm run test:ci` after a frontend change, before calling work done.

## Working efficiently: delegate by task size

This repo has tiered subagents in `.claude/agents/` so small, well-scoped work doesn't burn a
full-price model and a long context window. As the orchestrating session, default to:

1. **Trivial, fully-specified changes** (typo, one-line config/constant change, adding a single
   test case that follows an existing pattern, renaming a symbol, fixing a lint/type error whose
   message already says what's wrong) → delegate to **`quick-fix`** (haiku). Give it the exact
   file, line, and change; don't make it search.
2. **Running test/lint/build suites and summarizing results** (so verbose pytest/Karma/pyright
   output doesn't fill the orchestrator's context) → delegate to **`test-runner`** (haiku).
3. **A real backend feature or bug fix** (touches `services/`, `models/`, a migration, route
   logic, needs the architecture context above) → delegate to **`backend-dev`** (sonnet).
4. **A real frontend feature or bug fix** (touches `month-calc.ts`, the workspace component,
   dialogs, `action.service.ts`) → delegate to **`frontend-dev`** (sonnet).
5. **Multi-file features spanning backend + frontend, or anything needing a plan before code** →
   handle at the orchestrating session's own model (or `Plan` agent for the design step), then
   hand the backend half to `backend-dev` and the frontend half to `frontend-dev`, ideally in
   parallel when they don't depend on each other (e.g. backend payload shape is already agreed).

Don't delegate when the task is just a question ("what does X do", "where is Y") — use `Explore`
or answer directly; spawning a dev agent for a read-only question wastes the setup cost.

When delegating, always give the subagent: the relevant file paths (it starts with zero context
on *this* conversation), the exact conventions above that apply, and which checks to run before
reporting done. A fresh agent that isn't told to run `make lint`/`test-backend` won't.
