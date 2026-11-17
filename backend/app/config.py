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
    servicebus_connection_string: str = (
        "Endpoint=sb://localhost/;SharedAccessKeyName=RootManageSharedAccessKey;SharedAccessKey=replace-me"
    )
    action_topic: str = "finance-actions"
    reply_queue: str = "finance-replies"

    feature_job_execution_enabled: bool = True
    feature_user_register_enabled: bool = True
    feature_user_login_enabled: bool = True
    feature_budget_save_enabled: bool = True
    feature_bill_add_enabled: bool = True
    feature_credit_card_payment_enabled: bool = True
    feature_savings_add_enabled: bool = True

    datadog_api_key: str = "replace-me"
    datadog_site: str = "datadoghq.com"

    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")


settings = Settings()
