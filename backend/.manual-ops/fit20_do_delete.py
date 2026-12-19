"""Step 3 of the authorized orphan cleanup: delete exactly the rows named in
fit20_orphan_cleanup_manifest.json -- nothing else. Single transaction, explicit id/key scoping
(no broad WHERE clauses), no MonthAccount rows touched, no totals touched (every deleted entry is
amount_pence == 0, confirmed in fit20_orphan_cleanup_backup.json, so no month's totals move).

Run from the repo root:
    PYTHONPATH=backend .venv/bin/python backend/.manual-ops/fit20_do_delete.py

This was prepared by an agent but NOT executed -- the sandbox's permission system blocked the
destructive DB delete and required direct user approval, which a relayed "the user approved this"
message from another agent does not substitute for. Run this yourself (or re-approve it to the
agent) once you've reviewed backend/.manual-ops/fit20_orphan_cleanup_backup.json.
"""

import json
import uuid

from app.db import SessionLocal
from app.models import MonthBalance, MonthEntry

MANIFEST_PATH = (
    "/Users/Vanya/Development/financial-tracker/backend/.manual-ops/"
    "fit20_orphan_cleanup_manifest.json"
)

with open(MANIFEST_PATH) as f:
    manifest = json.load(f)

entry_ids = [uuid.UUID(i) for i in manifest["month_entry_ids"]]
balance_keys = [(uuid.UUID(m), k) for m, k in manifest["month_balance_keys"]]

assert len(entry_ids) == 58
assert len(balance_keys) == 58

db = SessionLocal()
try:
    deleted_entries = 0
    for eid in entry_ids:
        row = db.get(MonthEntry, eid)
        if row is None:
            continue  # already gone somehow -- do not error, just skip and report
        db.delete(row)
        deleted_entries += 1

    deleted_balances = 0
    for month_id, key in balance_keys:
        row = db.get(MonthBalance, (month_id, key))
        if row is None:
            continue
        db.delete(row)
        deleted_balances += 1

    db.commit()
    print(f"Deleted {deleted_entries}/{len(entry_ids)} MonthEntry rows.")
    print(f"Deleted {deleted_balances}/{len(balance_keys)} MonthBalance rows.")
finally:
    db.close()
