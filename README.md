# Financial Tracker

A simple local-first finance tracker MVP built with Angular, Tailwind, and FastAPI.

## Prerequisites

- Python 3.12+
- Node.js 20+
- npm
- pyenv (recommended for Python version management on macOS)

## 1) Create and activate the Python environment

```bash
cd financial-tracker
export PATH="/Users/Vanya/.pyenv/shims:$PATH"
eval "$(pyenv init - zsh)"
pyenv shell 3.12.7
python3 -m venv .venv
source .venv/bin/activate
python -m pip install --upgrade pip
pip install -r backend/requirements.txt
pip install -r worker/requirements.txt
```

## 2) Install frontend dependencies

```bash
cd frontend
npm install
```

## 3) Start the backend

From the project root:

```bash
export PATH="/Users/Vanya/.pyenv/shims:$PATH"
eval "$(pyenv init - zsh)"
pyenv shell 3.12.7
PYTHONPATH=backend .venv/bin/python -m uvicorn app.main:app --host 0.0.0.0 --port 8000
```

The API should be available at:

- http://localhost:8000/health
- http://localhost:8000/api/dashboard/summary

## 4) Start the frontend

In a second terminal:

```bash
cd frontend
npm run start -- --host 0.0.0.0 --port 4200
```

The UI should be available at:

- http://localhost:4200

## 5) Smoke test the app

Backend:

```bash
curl http://localhost:8000/health
curl http://localhost:8000/api/dashboard/summary
```

Frontend:

Run the production build and check the output:

```bash
cd frontend
npm run build
npm run serve
```

Then open http://localhost:4200 in a browser and confirm the dashboard loads.

## Run commands in this repo

This repo includes a Makefile for the common local commands.

### Common commands

```bash
make help
make install
make backend        # start the FastAPI API
make frontend       # start the Angular app
make test-backend   # run backend pytest suite
make test-frontend  # run the browserless Angular build check
make test           # run both backend and frontend checks
make docker-up
make docker-down
make docker-logs
```

> Important: use `make backend` to start the API and `make test-backend` to run tests. Do not pass `backend` as an argument to `make test` or `make test-backend`.

### Local Docker Compose flow

Before starting containers, create your local env file from the example values:

```bash
cp .env.example .env
```

Then run:

```bash
make docker-up
make docker-logs
make docker-down
```

This starts the same service split used for Azure Container Apps:
- backend API service
- worker processing service
- frontend web app

### Direct commands

```bash
source .venv/bin/activate
PYTHONPATH=backend .venv/bin/python -m uvicorn app.main:app --host 0.0.0.0 --port 8000
PYTHONPATH=backend .venv/bin/pytest backend/tests -q
cd frontend && npm run test:ci
cd frontend && npm run start -- --host 0.0.0.0 --port 4200
```

## Azure resources to create for Phase 1

The current Terraform file is intentionally minimal and uses these names as the starting point for Azure resources.

### Required minimum set

- `rg-finance-tracker-dev` — Azure Resource Group
- `sb-finance-tracker-dev` — Azure Service Bus Namespace
- `finance-actions` — Azure Service Bus Topic
- `finance-replies` — Azure Service Bus Queue
- `kv-finance-tracker-dev` — Azure Key Vault

### Azure Container App and Job mapping

For a portfolio project on a free Azure account, the lowest-cost pattern is to keep the API and frontend as Azure Container Apps and run each integration as its own Azure Container App Job instead of a single always-on worker.

- `finance-tracker-backend` → Azure Container App for the API → entrypoint: `backend/app/main.py`
- `finance-tracker-frontend` → Azure Container App for the UI → entrypoint: `frontend/src/main.ts`
- `finance-tracker-job-user-register` → Container App Job for `user.register`
- `finance-tracker-job-bill-add` → Container App Job for `bill.add`
- `finance-tracker-job-budget-save` → Container App Job for `budget.save`
- `finance-tracker-job-credit-card-payment` → Container App Job for `creditcard.payment`
- `finance-tracker-job-savings-add` → Container App Job for `savings.add`

This is cheaper than a single always-on worker because jobs can be scaled to zero and disabled individually with feature flags. It also matches the requirement that each integration get its own job entry.

### Feature flags for Azure jobs

Feature flags should be configured as environment variables or App Settings and checked before a job is triggered or before a route publishes to the topic.

- `FEATURE_JOB_EXECUTION_ENABLED=true`
- `FEATURE_USER_REGISTER_ENABLED=true`
- `FEATURE_BILL_ADD_ENABLED=true`
- `FEATURE_BUDGET_SAVE_ENABLED=true`
- `FEATURE_CREDIT_CARD_PAYMENT_ENABLED=true`
- `FEATURE_SAVINGS_ADD_ENABLED=true`

When a flag is `false`, the job should skip processing, return a friendly disabled message, or avoid publishing work for that integration. This gives a simple way to turn jobs off during portfolio demos or when staying under the Azure credit budget.

### Recommended additional Azure resources

- `acrfinancetrackerdev` — Azure Container Registry (ACR)
- `law-finance-tracker-dev` — Log Analytics Workspace
- `appi-finance-tracker-dev` — Application Insights resource
- `psql-finance-tracker-dev` — Azure Database for PostgreSQL Flexible Server
- Azure App Service or Azure Container Apps — hosting plan for the backend/frontend deployment

### Recommended app-level config names

These are the environment keys you will eventually map into `.env` or Azure App Settings / Key Vault secrets:

- `DATABASE_URL`
- `JWT_SECRET`
- `SERVICEBUS_CONNECTION_STRING`
- `ACTION_TOPIC=finance-actions`
- `REPLY_QUEUE=finance-replies`
- `FEATURE_JOB_EXECUTION_ENABLED=true`
- `FEATURE_USER_REGISTER_ENABLED=true`
- `FEATURE_BILL_ADD_ENABLED=true`
- `FEATURE_BUDGET_SAVE_ENABLED=true`
- `FEATURE_CREDIT_CARD_PAYMENT_ENABLED=true`
- `FEATURE_SAVINGS_ADD_ENABLED=true`
- `DATADOG_API_KEY`
- `DATADOG_SITE`
- `AZURE_KEY_VAULT_URL`
- `AZURE_CLIENT_ID`
- `AZURE_TENANT_ID`
- `AZURE_CLIENT_SECRET`

## Project layout

- backend/ — FastAPI API
- worker/ — async worker skeleton
- frontend/ — Angular + Tailwind UI
- infra/ — Terraform placeholders
- docker-compose.yml — local container orchestration

## Notes

- The app is intentionally kept simple for Phase 1.
- Configuration values and secrets should be placed in a local .env file before production work.
- Azure Service Bus and Terraform resources are scaffolded placeholders for now.
