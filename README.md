# Financial Tracker

A monthly budget tracker modelled on a spreadsheet: money **in and out of each account**, custom expense fields per account, and carried-forward **savings, tax saved and credit card** balances, with **pocket money remaining** for the month.

It is also a small showcase of event-driven backend patterns: commands and events over Azure Service Bus, outbox/inbox idempotency, queue-triggered Container App Jobs, and feature flags.

**Stack:** FastAPI + SQLAlchemy/Alembic + PostgreSQL, Angular + Tailwind, Azure Service Bus, Container App Jobs.

## How a month is saved

```
Angular  --POST /api/months/{YYYY-MM}/save (JWT, Idempotency-Key)-->  FastAPI
FastAPI  --one transaction--> inbox claim, stale-revision guard, replace entries/balances,
                              recompute totals, carry balances to next month   --> 202 + commandId
Angular  polls GET /api/commands/{id}  (already succeeded/failed by the time the 202 lands)
```

Saving is fully synchronous — no Service Bus, outbox, or separate job sits between the request
and the write. Service Bus is still used, but only for the side-effect `user.registered` /
`user.logged_in` events (see below).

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

**Local messaging:** `.env` sets `MESSAGING_MODE=inprocess`, so `user.registered`/`user.logged_in` events are processed in-process too (no broker needed). Set `servicebus` to publish them for real and run the two event jobs below instead. Month-save never touches this setting — it's always synchronous.

Jobs (need the Service Bus emulator): `docker compose --profile jobs up --build`. The same backend image runs each event job:
`python -m app.jobs <user.registered | user.logged_in>`. (`relay` is also still a valid manual/debug entry point — see `backend/app/jobs/__main__.py` — though the API now relays automatically itself, see below.)

## Tests and checks

```bash
make test-backend                                  # SQLite, fast
TEST_DATABASE_URL=postgresql+psycopg://... make test-backend-postgres   # real Postgres
cd frontend && npm run test:ci                     # Karma, headless Chrome
make lint && make check-pyright && make check-frontend
```

## Verification status

Verified: backend tests on SQLite and Postgres, Alembic migrations (`alembic check` clean), frontend build and unit tests, a browser run of register, edit, save (202, already resolved), reload from DB, carry-forward to the next month, `startup_migrate.py`'s advisory-locked migration run twice against real Postgres (second run no-ops cleanly), and a live deploy to Azure (API, frontend, Postgres, and the two remaining Service Bus event jobs all running and smoke-tested end to end).

**Not yet verified:** App Configuration-backed feature flags (still env vars for now).

## Layout

- `backend/`: FastAPI app, models, `services/`, `jobs/` (Container App Job entry points), `migrations/`, `tests/`
- `frontend/`: Angular app (`src/app/month/` is the monthly workspace)
- `infra/`: Terraform for the Azure deployment (see "Deploy to Azure" below)
- `.github/workflows/`: `ci.yml` (lint/type-check/tests/frontend build) and `deploy.yml` (builds images, deploys to Azure)
- `docker-compose.yml`: Postgres, Service Bus emulator, API, and jobs (profile `jobs`)

## Deploy to Azure

Everything below targets the `dev` environment (`infra/envs/dev.tfvars`); the same steps apply to other environments by pointing at a different `.tfvars` file.

### What's in Terraform vs. created by hand

Almost everything is Terraform-managed: resource group, Service Bus namespace/topic/subscriptions, Key Vault, Postgres Flexible Server (VNet-private — see below), the Container Apps environment, the API, the 2 action jobs (`user-register`, `user-login`), and the frontend. There's no migrate job or relay job anymore — both run inside the API container itself (see "Running migrations" and the request-flow section above). Two things are deliberately left out of Terraform and referenced read-only (`data` sources in `infra/main.tf`):

- **Azure Container Registry** (`acrfinancetrackerdev`) — created once by hand (`az acr create`).
- **The Service Bus `job-trigger` authorization rule** — created once by hand, since it's just a connection string the action jobs use to trigger on new messages:
  ```bash
  az servicebus namespace authorization-rule create \
    --resource-group rg-finance-tracker-dev \
    --namespace-name sb-finance-tracker-dev \
    --name job-trigger --rights Listen
  ```

### Prerequisites

```bash
az login                              # Azure CLI, needs access to the subscription
brew install hashicorp/tap/terraform  # NOT `brew install terraform` — dropped from core (BUSL)
brew install gh && gh auth login      # only needed to trigger/inspect GitHub Actions from a terminal
```

Docker is only needed for the local fallback image-build path below — the normal path (GitHub Actions) builds on GitHub's own runners, so your machine's disk/Docker health is never a dependency for deploying.

### Applying Terraform

The Service Bus trigger connection string is a required variable with no default (kept out of any committed `.tfvars` on purpose) — supply it via an environment variable:

```bash
export TF_VAR_servicebus_trigger_connection_string=$(az servicebus namespace authorization-rule keys list \
  --resource-group rg-finance-tracker-dev --namespace-name sb-finance-tracker-dev \
  --name job-trigger --query primaryConnectionString -o tsv)

cd infra
terraform init
terraform plan -var-file=envs/dev.tfvars -out=tfplan
terraform apply tfplan
```

Get the live URLs afterward:

```bash
terraform output api_url
terraform output frontend_url
```

### Building and pushing images

**Normal path — GitHub Actions** (`.github/workflows/deploy.yml`): pushes to the active branch run the full CI suite first (`ci.yml`, called as a reusable workflow), and only build/push images and roll the Container Apps if CI passes. Each image is tagged with the commit SHA (not just `:latest`) so the API container app always picks up a new revision — pushing a new `:latest` alone does **not** make a running Container App re-pull it.

One-time setup for the workflow to authenticate to Azure:

```bash
az ad sp create-for-rbac --name "gh-actions-finance-tracker" --role Contributor \
  --scopes /subscriptions/<subscription-id>/resourceGroups/rg-finance-tracker-dev
# prints { appId, password, tenant } — use those for the 4 secrets below

gh secret set AZURE_CLIENT_ID --body "<appId>"
gh secret set AZURE_CLIENT_SECRET --body "<password>"
gh secret set AZURE_TENANT_ID --body "<tenant>"
gh secret set AZURE_SUBSCRIPTION_ID --body "<subscription-id>"
```

Trigger a deploy manually instead of waiting for a push:

```bash
gh workflow run deploy.yml --ref <branch> -f target=backend   # or frontend / both
```

**Fallback — build locally** (only if GitHub Actions isn't an option; `az acr build`/ACR Tasks is disabled on this subscription, so this is genuinely local `docker build`, not a cloud build):

```bash
az acr login --name acrfinancetrackerdev

docker buildx build --platform linux/amd64 \
  -t acrfinancetrackerdev.azurecr.io/finance-tracker-backend:latest --push backend

docker buildx build --platform linux/amd64 -f frontend/Dockerfile.prod \
  -t acrfinancetrackerdev.azurecr.io/finance-tracker-frontend:latest --push frontend

# :latest alone won't restart a running Container App — force it to re-pull:
az containerapp update --name ca-finance-tracker-api-dev --resource-group rg-finance-tracker-dev \
  --image acrfinancetrackerdev.azurecr.io/finance-tracker-backend:latest
```

### Running migrations

Postgres is VNet-private (see below) — there's no direct `psql`/network access from a laptop, and nothing needs one: the API container runs `alembic upgrade head` itself on boot, before it starts serving traffic (`backend/app/startup_migrate.py`, wired into `backend/Dockerfile`'s `CMD` ahead of uvicorn). A Postgres advisory lock serialises this across a rolling deploy's concurrent replicas, so rolling the API container onto a new image (the `az containerapp update` step above) is enough on its own — there's no separate migrate job to trigger or poll first. If the migration fails, the container fails to start rather than serving traffic against a stale schema; check the API revision's own logs/replica status for that, the same way you would for any other startup failure.

### Networking

Postgres has `public_network_access_enabled = false` and is injected into a dedicated VNet subnet (`delegated_subnet_id` + a private DNS zone) — only the Container Apps environment (the API and the two action jobs), which shares that VNet, can reach it. The API itself still has public ingress (it's meant to be reachable); only the database is locked down.

CORS on the API is controlled by `ALLOWED_ORIGINS` (`backend/app/config.py`), a comma-separated list — Terraform sets it to the frontend Container App's own URL in Azure; local dev defaults to `http://localhost:4200`.
