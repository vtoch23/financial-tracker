from app.jobs.catalog import get_action_job
from app.jobs.runner import run_action_job


if __name__ == "__main__":
    raise SystemExit(run_action_job(get_action_job("creditcard.payment")))
