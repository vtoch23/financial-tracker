"""Outbox relay job: publishes committed outbox rows to Service Bus (run on a short schedule)."""

import sys

from app.db import SessionLocal
from app.messaging.servicebus import TopicSender
from app.services.outbox import relay_outbox

if __name__ == "__main__":
    with SessionLocal() as db:
        sys.exit(0 if relay_outbox(db, TopicSender()) >= 0 else 1)
