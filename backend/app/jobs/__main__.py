"""Container App Job entry point: `python -m app.jobs <action>` or `python -m app.jobs relay`.

month.save | user.registered | user.logged_in   consume that action's subscription
relay                                            publish committed outbox rows
"""

import sys

from app.jobs import JOBS
from app.jobs.runner import run_job


def main(argv: list[str]) -> int:
    name = argv[1] if len(argv) > 1 else ""
    if name == "relay":
        from app.db import SessionLocal
        from app.messaging.servicebus import TopicSender
        from app.services.outbox import relay_outbox

        with SessionLocal() as db:
            relay_outbox(db, TopicSender())
        return 0
    if name in JOBS:
        return run_job(JOBS[name])
    print(f"usage: python -m app.jobs <{' | '.join([*JOBS, 'relay'])}>", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv))
