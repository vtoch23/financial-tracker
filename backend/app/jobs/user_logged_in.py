import sys

from app.jobs.runner import run_job
from app.jobs.user_events import LOGGED_IN

if __name__ == "__main__":
    sys.exit(run_job(LOGGED_IN))
