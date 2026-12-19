"""transfer destination amount and fx rate

Phase 2 of multi-currency accounts: a transfer between two accounts held in different currencies
now lets the user type the destination-currency amount directly (`dest_amount_pence`), alongside
an optional, purely informational rate (`fx_rate_micros`) shown back to them for reference only —
neither is ever used in any calculation. Both are null on every entry that isn't a cross-currency
transfer, same nullable shape as `source_account_id` (0012).

Revision ID: 0015
Revises: 0014
Create Date: 2026-12-17 00:00:00.000000

"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0015"
down_revision: Union[str, None] = "0014"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    with op.batch_alter_table("month_entries") as batch:
        batch.add_column(sa.Column("dest_amount_pence", sa.BigInteger(), nullable=True))
        batch.add_column(sa.Column("fx_rate_micros", sa.BigInteger(), nullable=True))
        batch.create_check_constraint(
            "ck_month_entries_dest_amount", "dest_amount_pence IS NULL OR dest_amount_pence >= 0"
        )
        batch.create_check_constraint(
            "ck_month_entries_fx_rate", "fx_rate_micros IS NULL OR fx_rate_micros >= 1"
        )


def downgrade() -> None:
    with op.batch_alter_table("month_entries") as batch:
        batch.drop_constraint("ck_month_entries_fx_rate", type_="check")
        batch.drop_constraint("ck_month_entries_dest_amount", type_="check")
        batch.drop_column("fx_rate_micros")
        batch.drop_column("dest_amount_pence")
