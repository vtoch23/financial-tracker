.PHONY: migrate test-backend-postgres help install backend frontend start-backend start-frontend test test-backend test-frontend check-frontend lint check-pyright docker-up docker-down docker-build docker-logs
.DEFAULT_GOAL := help

PYTHON := $(if $(wildcard .venv/bin/python),.venv/bin/python,$(shell command -v python3 || command -v python))
PIP := $(PYTHON) -m pip
PYTEST := $(PYTHON) -m pytest
NPM := npm --prefix frontend

help:
	@echo "Available commands:"
	@echo "  make install         - create venv and install all Python + Node dependencies"
	@echo "  make backend         - start the FastAPI backend"
	@echo "  make start-backend   - alias for backend"
	@echo "  make frontend        - start the Angular frontend"
	@echo "  make start-frontend  - alias for frontend"
	@echo "  make test-backend    - run the backend pytest suite"
	@echo "  make test-frontend   - run the browserless frontend build check"
	@echo "  make test            - run both backend and frontend tests"
	@echo "  make docker-up       - start all local services via docker compose"
	@echo "  make docker-down     - stop all local services"
	@echo "  make docker-logs     - tail logs for all local services"
	@echo "  make lint            - run Ruff lint checks for Python"
	@echo "  make check-pyright   - run Pyright type checks for Python"
	@echo "  make check-frontend  - build the Angular app without launching a browser"

venv:
	python3 -m venv .venv

install: venv
	$(PYTHON) -m pip install --upgrade pip
	$(PIP) install -r backend/requirements.txt
	$(NPM) install

backend: venv
	PYTHONPATH=backend $(PYTHON) -m uvicorn app.main:app --host 0.0.0.0 --port 8000

start-backend: backend

frontend: venv
	cd frontend && npm run start -- --host 0.0.0.0 --port 4200

start-frontend: frontend

test-backend:
	PYTHONPATH=backend $(PYTEST) backend/tests -q

test-frontend:
	$(NPM) run build

test: test-backend test-frontend

docker-up:
	docker compose up --build -d

docker-down:
	docker compose down -v

docker-build:
	docker compose build

docker-logs:
	docker compose logs -f --tail=200

lint:
	$(PYTHON) -m ruff check backend

check-pyright:
	$(PYTHON) -m pyright --project pyrightconfig.json

check-frontend:
	$(NPM) run build -- --output-path=dist/frontend --configuration=production

migrate:
	cd backend && PYTHONPATH=. ../$(PYTHON) -m alembic upgrade head

test-backend-postgres:
	TEST_DATABASE_URL=$${TEST_DATABASE_URL:?set TEST_DATABASE_URL} PYTHONPATH=backend $(PYTEST) backend/tests -q
