from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    app_name: str = "finance-tracker-backend"
    environment: str = "local"
    debug: bool = False

    database_url: str = "postgresql+psycopg://postgres:postgres@localhost:5432/finance_tracker"
    jwt_secret: str = "replace-with-secure-secret-32-chars-minimum"
    servicebus_connection_string: str = (
        "Endpoint=sb://localhost/;SharedAccessKeyName=RootManageSharedAccessKey;SharedAccessKey=replace-me"
    )
    action_topic: str = "finance-actions"
    reply_queue: str = "finance-replies"

    datadog_api_key: str = "replace-me"
    datadog_site: str = "datadoghq.com"

    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")


settings = Settings()
