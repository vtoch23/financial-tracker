from dataclasses import dataclass


@dataclass(frozen=True)
class ActionJob:
    action: str
    subscription: str
    feature_flag: str


ACTION_JOBS = (
    ActionJob("user.registered", "user-register", "FEATURE_USER_REGISTER_ENABLED"),
    ActionJob("user.logged_in", "user-login", "FEATURE_USER_LOGIN_ENABLED"),
    ActionJob("budget.save", "budget-save", "FEATURE_BUDGET_SAVE_ENABLED"),
    ActionJob("bill.add", "bill-add", "FEATURE_BILL_ADD_ENABLED"),
    ActionJob("creditcard.payment", "credit-card-payment", "FEATURE_CREDIT_CARD_PAYMENT_ENABLED"),
    ActionJob("savings.add", "savings-add", "FEATURE_SAVINGS_ADD_ENABLED"),
)


def get_action_job(action: str) -> ActionJob:
    for job in ACTION_JOBS:
        if job.action == action:
            return job
    raise KeyError(f"Unknown action job: {action}")
