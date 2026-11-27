"""balance interest rate

A debt charges interest, so a payment against it is partly interest and only the rest comes off
what is owed. The rate lives with the balance, in basis points a year (291 = 2.91%); 0 means the
total charges none and a payment comes off it in full, as it did before.

Revision ID: 0006
Revises: 0005
Create Date: 2026-11-27 00:00:00.000000

"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0006"
down_revision: Union[str, None] = "0005"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "month_balances",
        sa.Column("annual_rate_bp", sa.Integer(), nullable=False, server_default="0"),
    )


def downgrade() -> None:
    op.drop_column("month_balances", "annual_rate_bp")
