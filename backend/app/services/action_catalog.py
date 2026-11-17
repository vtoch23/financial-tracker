from dataclasses import dataclass

from app.config import Settings


@dataclass(frozen=True)
class ActionDefinition:
    name: str
    subscription: str
    feature_setting: str


ACTION_DEFINITIONS = (
    ActionDefinition("user.registered", "user-register", "feature_user_register_enabled"),
    ActionDefinition("user.logged_in", "user-login", "feature_user_login_enabled"),
    ActionDefinition("budget.save", "budget-save", "feature_budget_save_enabled"),
    ActionDefinition("bill.add", "bill-add", "feature_bill_add_enabled"),
    ActionDefinition(
        "creditcard.payment",
        "credit-card-payment",
        "feature_credit_card_payment_enabled",
    ),
    ActionDefinition("savings.add", "savings-add", "feature_savings_add_enabled"),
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
