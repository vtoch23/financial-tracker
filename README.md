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

Open http://localhost:4200 in a browser and confirm the dashboard loads.

## Run commands in this repo

This repo includes a Makefile for the common local commands.

### Common commands

```bash
make help
make install
make backend        # start the FastAPI API
make frontend       # start the Angular app
make test-backend   # run backend pytest suite
make test-frontend  # run frontend tests in headless mode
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

### Azure Container App mapping

In Azure, each integration should be deployed as its own Azure Container App, with its own entrypoint file:

- `finance-tracker-backend` → Azure Container App for the API → entrypoint: `backend/app/main.py`
- `finance-tracker-worker` → Azure Container App for message processing → entrypoint: `worker/app/main.py`
- `finance-tracker-frontend` → Azure Container App for the UI → entrypoint: `frontend/src/main.ts`

This matches the local Docker Compose split and keeps each service independently deployable and scalable.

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
