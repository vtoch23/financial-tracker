"""transfer entry kind

An account funded from another now has its own "Deposit" line: how much moves in from the
account funding it, typed directly rather than derived. It feeds no total and needs no schema
change beyond the kind itself — the per-account math that adds it to the funding account's own
outgoing lives in the frontend only, same as every other per-account figure.

Revision ID: 0009
Revises: 0008
Create Date: 2026-11-28 00:00:00.000000

"""

from typing import Sequence, Union

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0009"
down_revision: Union[str, None] = "0008"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_OLD = "kind IN ('income','expense','deposit')"
_NEW = "kind IN ('income','expense','deposit','transfer')"


def upgrade() -> None:
    with op.batch_alter_table("month_entries") as batch:
        batch.drop_constraint("ck_month_entries_kind", type_="check")
        batch.create_check_constraint("ck_month_entries_kind", _NEW)


def downgrade() -> None:
    # Transfers have no home in the old shape. They become expenses, the closest it has; they feed
    # no total, so each one now also takes its amount off the month once (the same compromise
    # 0007 makes for a deposit going back the same way).
    op.execute("UPDATE month_entries SET kind = 'expense' WHERE kind = 'transfer'")
    with op.batch_alter_table("month_entries") as batch:
        batch.drop_constraint("ck_month_entries_kind", type_="check")
        batch.create_check_constraint("ck_month_entries_kind", _OLD)
