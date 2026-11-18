from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    app_name: str = "finance-tracker-backend"
    environment: str = "local"
    debug: bool = False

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
    action_topic: str = "finance-actions"

    # Feature flags. Env vars are the local fallback; Azure App Configuration comes later.
    feature_job_execution_enabled: bool = True
    feature_month_save_enabled: bool = True
    feature_user_registered_enabled: bool = True
    feature_user_logged_in_enabled: bool = True

    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")


settings = Settings()
