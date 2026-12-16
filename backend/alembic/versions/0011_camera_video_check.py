"""Cameras: whether video actually comes from the channel

Revision ID: 0011
Revises: 0010
Create Date: 2026-12-16
"""
import sqlalchemy as sa
from alembic import op

revision = "0011"
down_revision = "0010"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("cameras") as batch:
        batch.add_column(sa.Column("video_ok", sa.Boolean(), nullable=True))
        batch.add_column(sa.Column("video_checked_at", sa.DateTime(timezone=True), nullable=True))
        batch.add_column(sa.Column("video_fails", sa.Integer(), nullable=False, server_default="0"))


def downgrade() -> None:
    with op.batch_alter_table("cameras") as batch:
        batch.drop_column("video_fails")
        batch.drop_column("video_checked_at")
        batch.drop_column("video_ok")
