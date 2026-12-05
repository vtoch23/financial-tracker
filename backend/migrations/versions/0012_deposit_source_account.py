"""deposit lines carry their own source account

Funding moves from the account (one `funded_by_account_id`, at most one Deposit line) to the line
itself: a "transfer"-kind entry now names which account its money comes from in its own
`source_account_id`, mirroring `month_balances.account_id`. An account can now have as many Deposit
lines as it likes, each with its own source, added with "+ Deposit" rather than implied by
"Funded from". Existing Deposit lines keep the source their account already named.

Revision ID: 0012
Revises: 0011
Create Date: 2026-11-29 00:00:00.000000

"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0012"
down_revision: Union[str, None] = "0011"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("month_entries", sa.Column("source_account_id", sa.Uuid(), nullable=True))
    op.create_foreign_key(
        "fk_month_entries_source_account_id", "month_entries", "accounts", ["source_account_id"], ["id"]
    )
    op.execute(
        """
        UPDATE month_entries
        SET source_account_id = accounts.funded_by_account_id
        FROM accounts
        WHERE month_entries.account_id = accounts.id
          AND month_entries.kind = 'transfer'
          AND accounts.funded_by_account_id IS NOT NULL
        """
    )
    op.drop_constraint("fk_accounts_funded_by_account_id", "accounts", type_="foreignkey")
    op.drop_column("accounts", "funded_by_account_id")


def downgrade() -> None:
    op.add_column("accounts", sa.Column("funded_by_account_id", sa.Uuid(), nullable=True))
    op.create_foreign_key(
        "fk_accounts_funded_by_account_id", "accounts", "accounts", ["funded_by_account_id"], ["id"]
    )
    # An account may have held several Deposit lines with different sources; the old shape allows
    # only one funder, so each account arbitrarily keeps whichever source its first (lowest key)
    # surviving Deposit line named.
    op.execute(
        """
        UPDATE accounts
        SET funded_by_account_id = chosen.source_account_id
        FROM (
            SELECT DISTINCT ON (account_id) account_id, source_account_id
            FROM month_entries
            WHERE kind = 'transfer' AND source_account_id IS NOT NULL
            ORDER BY account_id, key
        ) AS chosen
        WHERE accounts.id = chosen.account_id
        """
    )
    op.drop_constraint("fk_month_entries_source_account_id", "month_entries", type_="foreignkey")
    op.drop_column("month_entries", "source_account_id")
