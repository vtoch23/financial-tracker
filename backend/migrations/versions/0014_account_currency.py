"""account currency

Phase 1 of multi-currency accounts: each account records which currency it is held in (GBP, EUR
or USD), mirroring `kind` exactly in both `accounts` and `month_accounts` — same column shape, same
CHECK constraint, same per-month freezing. No conversion arithmetic exists yet (that is Phase 2,
a user-entered rate on a cross-currency transfer); every entry/balance amount still lives in its
own account's currency. Existing rows default to GBP, the only currency the app has supported so
far, via the column's own `server_default` — no explicit backfill needed, same precedent
`annual_rate_bp` (0006) set for a new not-null column.

Revision ID: 0014
Revises: 0013
Create Date: 2026-12-17 00:00:00.000000

"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0014"
down_revision: Union[str, None] = "0013"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_CURRENCIES = "currency IN ('GBP','EUR','USD')"


def upgrade() -> None:
    with op.batch_alter_table("accounts") as batch:
        batch.add_column(
            sa.Column("currency", sa.String(length=3), nullable=False, server_default="GBP")
        )
        batch.create_check_constraint("ck_accounts_currency", _CURRENCIES)

    with op.batch_alter_table("month_accounts") as batch:
        batch.add_column(
            sa.Column("currency", sa.String(length=3), nullable=False, server_default="GBP")
        )
        batch.create_check_constraint("ck_month_accounts_currency", _CURRENCIES)


def downgrade() -> None:
    with op.batch_alter_table("month_accounts") as batch:
        batch.drop_constraint("ck_month_accounts_currency", type_="check")
        batch.drop_column("currency")

    with op.batch_alter_table("accounts") as batch:
        batch.drop_constraint("ck_accounts_currency", type_="check")
        batch.drop_column("currency")
