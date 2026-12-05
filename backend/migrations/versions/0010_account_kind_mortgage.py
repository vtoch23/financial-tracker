"""mortgage account kind

A mortgage account's Deposit is the monthly payment, split into interest and capital with the
account's own rate, exactly as the old built-in Mortgage total once was. Only the account-kind
check constraint has to widen: the total is keyed `deposits_<account id>` in the free-form
`month_balances.key`, so it needs no schema change.

Revision ID: 0010
Revises: 0009
Create Date: 2026-11-28 00:00:00.000000

"""

from typing import Sequence, Union

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0010"
down_revision: Union[str, None] = "0009"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_OLD = "kind IN ('current','savings','credit_card','cash','investments')"
_NEW = "kind IN ('current','savings','credit_card','cash','investments','mortgage')"


def upgrade() -> None:
    with op.batch_alter_table("accounts") as batch:
        batch.drop_constraint("ck_accounts_kind", type_="check")
        batch.create_check_constraint("ck_accounts_kind", _NEW)


def downgrade() -> None:
    # The old shape has no mortgage kind. 'current' is the closest it has: a mortgage account's
    # Deposit still counts as a real expense of whoever funds it either way, only the interest
    # split and its own rate are lost.
    op.execute("UPDATE accounts SET kind = 'current' WHERE kind = 'mortgage'")
    with op.batch_alter_table("accounts") as batch:
        batch.drop_constraint("ck_accounts_kind", type_="check")
        batch.create_check_constraint("ck_accounts_kind", _OLD)
