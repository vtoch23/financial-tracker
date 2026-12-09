from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

# backend/app/config.py -> the repository root, where .env lives.
_ROOT_ENV = Path(__file__).resolve().parents[2] / ".env"


class Settings(BaseSettings):
    app_name: str = "finance-tracker-backend"
    environment: str = "local"

    # Comma-separated; split where used rather than parsed here to avoid JSON-in-env-var footguns.
    allowed_origins: str = "http://localhost:4200"

    database_url: str = "postgresql+psycopg://postgres:postgres@localhost:5432/finance_tracker"
    jwt_secret: str = "replace-with-secure-secret-32-chars-minimum-1234"
    jwt_algorithm: str = "HS256"
    jwt_access_token_ttl_minutes: int = 60
    jwt_refresh_token_ttl_minutes: int = 10080

    # Local: emulator connection string. Azure: set the namespace and use managed identity.
    servicebus_connection_string: str = (
        "Endpoint=sb://localhost/;SharedAccessKeyName=RootManageSharedAccessKey;"
        "SharedAccessKey=replace-me;UseDevelopmentEmulator=true"
    )
    servicebus_fully_qualified_namespace: str | None = None
    # Container Apps' managed-identity endpoint is ambiguous for a *user-assigned* identity
    # without this: DefaultAzureCredential's ManagedIdentityCredential step fails outright
    # ("invalid_scope") rather than picking the one identity attached to the container.
    azure_client_id: str | None = None
    action_topic: str = "finance-actions"
    # "servicebus": a relay publishes the outbox and Container App Jobs consume it (Azure).
    # "inprocess": the API hands outbox rows straight to the same job handlers after responding,
    # so local development works without a broker. Same envelope, inbox and handlers either way.
    messaging_mode: str = "servicebus"
    # In "servicebus" mode, also publish the outbox in a background task right after responding,
    # instead of only waiting for the once-a-minute relay cron (which is what makes saves feel
    # slow). Tests turn this off: there's no real broker/database for a background task to reach,
    # and the cron relay path is already covered by services/outbox.py's own tests.
    relay_eagerly_enabled: bool = True

    # Feature flags. Env vars are the local fallback; Azure App Configuration comes later.
    feature_job_execution_enabled: bool = True
    feature_month_save_enabled: bool = True
    feature_user_registered_enabled: bool = True
    feature_user_logged_in_enabled: bool = True

    # The root .env is found wherever a command is run from, so `make migrate` (which starts in
    # backend/) reads the same settings as the API and does not quietly fall back to the defaults
    # above and migrate some other database. A .env beside the command still wins over it.
    model_config = SettingsConfigDict(
        env_file=(_ROOT_ENV, ".env"), env_file_encoding="utf-8", extra="ignore"
    )


settings = Settings()
