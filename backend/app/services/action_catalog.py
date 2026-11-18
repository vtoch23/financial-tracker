from dataclasses import dataclass

from app.config import Settings


@dataclass(frozen=True)
class ActionDefinition:
    name: str
    kind: str  # "command" (requested by the UI) or "event" (something that happened)
    subscription: str
    feature_setting: str


ACTION_DEFINITIONS = (
    ActionDefinition("month.save", "command", "month-save", "feature_month_save_enabled"),
    ActionDefinition(
        "user.registered", "event", "user-register", "feature_user_registered_enabled"
    ),
    ActionDefinition("user.logged_in", "event", "user-login", "feature_user_logged_in_enabled"),
)


def get_action_definition(action: str) -> ActionDefinition:
    for definition in ACTION_DEFINITIONS:
        if definition.name == action:
            return definition
    raise KeyError(f"Unknown action: {action}")


def is_action_enabled(action: str, settings: Settings) -> bool:
    definition = get_action_definition(action)
    if not settings.feature_job_execution_enabled:
        return False
    return bool(getattr(settings, definition.feature_setting))
