"""Outages: when each device could not be reached

Revision ID: 0008
Revises: 0007
Create Date: 2026-12-09
"""
import sqlalchemy as sa
from alembic import op

revision = "0008"
down_revision = "0007"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "outages",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("device_id", sa.Uuid(), sa.ForeignKey("devices.id", ondelete="CASCADE"), nullable=False),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("ended_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index("ix_outages_device_id", "outages", ["device_id"])
    op.create_index("ix_outages_started_at", "outages", ["started_at"])
    op.create_index("ix_outages_ended_at", "outages", ["ended_at"])


def downgrade() -> None:
    op.drop_index("ix_outages_ended_at", table_name="outages")
    op.drop_index("ix_outages_started_at", table_name="outages")
    op.drop_index("ix_outages_device_id", table_name="outages")
    op.drop_table("outages")
