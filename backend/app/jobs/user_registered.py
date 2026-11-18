import sys

from app.jobs.runner import run_job
from app.jobs.user_events import REGISTERED

if __name__ == "__main__":
    sys.exit(run_job(REGISTERED))
