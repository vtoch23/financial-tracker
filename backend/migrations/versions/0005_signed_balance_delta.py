"""signed balance delta

A movement on a total is now signed: an income box can pay a credit card or a mortgage down, so
`delta_pence` is no longer always positive and the check constraint has to go.

Revision ID: 0005
Revises: 0004
Create Date: 2026-11-27 00:00:00.000000

"""

from typing import Sequence, Union

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0005"
down_revision: Union[str, None] = "0004"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    with op.batch_alter_table("month_balances") as batch:
        batch.drop_constraint("ck_month_balances_delta", type_="check")


def downgrade() -> None:
    # Negative movements recorded since the upgrade would fail the restored constraint.
    op.execute("UPDATE month_balances SET delta_pence = -delta_pence WHERE delta_pence < 0")
    with op.batch_alter_table("month_balances") as batch:
        batch.create_check_constraint("ck_month_balances_delta", "delta_pence >= 0")
