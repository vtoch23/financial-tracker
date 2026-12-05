"""deposit entry kind

A money-in line on a savings account is now its own kind of line. It records how money the
month's Savings expense has already moved was then split between named pots, so it takes nothing
off the month; it feeds a carried total named after the account, which needs no schema change
because `month_balances.key` is free-form.

Revision ID: 0007
Revises: 0006
Create Date: 2026-11-28 00:00:00.000000

"""

from typing import Sequence, Union

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0007"
down_revision: Union[str, None] = "0006"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_OLD = "kind IN ('income','expense')"
_NEW = "kind IN ('income','expense','deposit')"


def upgrade() -> None:
    with op.batch_alter_table("month_entries") as batch:
        batch.drop_constraint("ck_month_entries_kind", type_="check")
        batch.create_check_constraint("ck_month_entries_kind", _NEW)


def downgrade() -> None:
    # Deposits have no home in the old shape. They become expenses, which is the closest the old
    # shape has; they feed no total, so each one now also takes its amount off the month once.
    op.execute("UPDATE month_entries SET kind = 'expense' WHERE kind = 'deposit'")
    with op.batch_alter_table("month_entries") as batch:
        batch.drop_constraint("ck_month_entries_kind", type_="check")
        batch.create_check_constraint("ck_month_entries_kind", _OLD)
