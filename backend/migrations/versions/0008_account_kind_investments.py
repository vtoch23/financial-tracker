"""investments account kind

An investments account holds money that was put aside rather than spent, so it takes money-in
lines like a savings account does and carries a total of its own. Only the account-kind check
constraint has to widen: the total is keyed `deposits_<account id>` in the free-form
`month_balances.key`, so it needs no schema change.

Revision ID: 0008
Revises: 0007
Create Date: 2026-11-28 00:00:00.000000

"""

from typing import Sequence, Union

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0008"
down_revision: Union[str, None] = "0007"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_OLD = "kind IN ('current','savings','credit_card','cash')"
_NEW = "kind IN ('current','savings','credit_card','cash','investments')"


def upgrade() -> None:
    with op.batch_alter_table("accounts") as batch:
        batch.drop_constraint("ck_accounts_kind", type_="check")
        batch.create_check_constraint("ck_accounts_kind", _NEW)


def downgrade() -> None:
    # The old shape has no investments kind. 'savings' is the closest it has, and it behaves the
    # same way: it takes money-in lines and carries the account's own total, so nothing is lost
    # but the name.
    op.execute("UPDATE accounts SET kind = 'savings' WHERE kind = 'investments'")
    with op.batch_alter_table("accounts") as batch:
        batch.drop_constraint("ck_accounts_kind", type_="check")
        batch.create_check_constraint("ck_accounts_kind", _OLD)
