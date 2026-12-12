"""Employees: working hours to compare attendance with

Revision ID: 0010
Revises: 0009
Create Date: 2026-12-12
"""
import sqlalchemy as sa
from alembic import op

revision = "0010"
down_revision = "0009"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("employees") as batch:
        batch.add_column(sa.Column("work_start", sa.String(5), nullable=True))
        batch.add_column(sa.Column("work_end", sa.String(5), nullable=True))
        batch.add_column(sa.Column("work_days", sa.JSON(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("employees") as batch:
        batch.drop_column("work_days")
        batch.drop_column("work_end")
        batch.drop_column("work_start")
