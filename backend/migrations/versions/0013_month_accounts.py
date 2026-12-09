"""month_accounts: freeze each month's own account list at save time

`Account` is a single global, live catalogue per user; `GET /api/months/{month}` used to read it
straight off that table, so editing or removing an account from the *current* layout silently
rewrote what every past, already-saved month showed too — in particular, deleting an account from
one month's layout made it vanish from every earlier saved month's response as well, violating the
"a saved month's totals are frozen at save time" invariant. `month_accounts` is each month's own
copy of the accounts it was saved with (name/kind copied in, not read live through `account_id`,
same reasoning as `month_balances.label`), so a later edit elsewhere can no longer reach backwards.

The backfill below is a one-time best-effort approximation, not a correctness guarantee: there is
no record of what a month's accounts actually looked like at the moment it was saved, so every
existing `Month` row (draft and saved alike, so an already-carried-forward draft is not left with
zero accounts until it is next saved) is backfilled from its user's *current* global `accounts`
list. A month whose account list was already corrupted by now-fixed frontend duplicate-account
bugs (merge-by-id issues in `fillFromMonth`/`seedNewPots` in month-calc.ts) is not repaired by
this — it only reproduces whatever the live catalogue happens to hold today.

Revision ID: 0013
Revises: 0012
Create Date: 2026-12-09 00:00:00.000000

"""

import uuid
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0013"
down_revision: Union[str, None] = "0012"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "month_accounts",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("month_id", sa.Uuid(), nullable=False),
        sa.Column("account_id", sa.Uuid(), nullable=False),
        sa.Column("name", sa.String(length=80), nullable=False),
        sa.Column("kind", sa.String(length=16), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False, server_default="0"),
        sa.PrimaryKeyConstraint("id"),
        sa.ForeignKeyConstraint(["month_id"], ["months.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["account_id"], ["accounts.id"]),
        sa.UniqueConstraint("month_id", "account_id", name="uq_month_accounts_month_account"),
        sa.CheckConstraint(
            "kind IN ('current','savings','credit','cash','investments','mortgage')",
            name="ck_month_accounts_kind",
        ),
    )
    op.create_index("ix_month_accounts_month_id", "month_accounts", ["month_id"])

    bind = op.get_bind()
    months = bind.execute(sa.text("SELECT id, user_id FROM months")).fetchall()
    accounts = bind.execute(
        sa.text("SELECT id, user_id, name, kind, position FROM accounts")
    ).fetchall()
    if not months or not accounts:
        return

    accounts_by_user: dict = {}
    for account in accounts:
        accounts_by_user.setdefault(account.user_id, []).append(account)

    month_accounts = sa.table(
        "month_accounts",
        sa.column("id", sa.Uuid()),
        sa.column("month_id", sa.Uuid()),
        sa.column("account_id", sa.Uuid()),
        sa.column("name", sa.String()),
        sa.column("kind", sa.String()),
        sa.column("position", sa.Integer()),
    )
    rows = [
        {
            "id": uuid.uuid4(),
            "month_id": month.id,
            "account_id": account.id,
            "name": account.name,
            "kind": account.kind,
            "position": account.position,
        }
        for month in months
        for account in accounts_by_user.get(month.user_id, [])
    ]
    if rows:
        op.bulk_insert(month_accounts, rows)


def downgrade() -> None:
    op.drop_index("ix_month_accounts_month_id", table_name="month_accounts")
    op.drop_table("month_accounts")
