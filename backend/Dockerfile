FROM python:3.12-slim

WORKDIR /app

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY app ./app
COPY alembic.ini ./alembic.ini
COPY migrations ./migrations

EXPOSE 8000

# Migrate (blocking, advisory-lock-guarded against concurrent replicas; see
# app/startup_migrate.py) before uvicorn starts, so the container never serves traffic against a
# stale schema and a failed migration fails the container instead of silently starting anyway.
CMD ["sh", "-c", "python -m app.startup_migrate && uvicorn app.main:app --host 0.0.0.0 --port 8000"]
