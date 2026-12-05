"""rename credit_card account kind to credit

Credit accounts are no longer only credit cards (a loan is a credit account too), so the kind is
now named after the collective rather than one example of it. Existing accounts are renamed along
with the constraint; the total they carry is keyed `deposits_<account id>`, not by kind, so it
needs no change.

Revision ID: 0011
Revises: 0010
Create Date: 2026-11-29 00:00:00.000000

"""

from typing import Sequence, Union

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0011"
down_revision: Union[str, None] = "0010"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_OLD = "kind IN ('current','savings','credit_card','cash','investments','mortgage')"
_NEW = "kind IN ('current','savings','credit','cash','investments','mortgage')"


def upgrade() -> None:
    with op.batch_alter_table("accounts") as batch:
        batch.drop_constraint("ck_accounts_kind", type_="check")
    op.execute("UPDATE accounts SET kind = 'credit' WHERE kind = 'credit_card'")
    with op.batch_alter_table("accounts") as batch:
        batch.create_check_constraint("ck_accounts_kind", _NEW)


def downgrade() -> None:
    with op.batch_alter_table("accounts") as batch:
        batch.drop_constraint("ck_accounts_kind", type_="check")
    op.execute("UPDATE accounts SET kind = 'credit_card' WHERE kind = 'credit'")
    with op.batch_alter_table("accounts") as batch:
        batch.create_check_constraint("ck_accounts_kind", _OLD)
