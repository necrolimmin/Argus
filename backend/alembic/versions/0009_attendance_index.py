"""Attendance: look up one employee's faces by time

Revision ID: 0009
Revises: 0008
Create Date: 2026-12-12
"""
from alembic import op

revision = "0009"
down_revision = "0008"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_index("ix_face_events_employee_time", "face_events", ["employee_id", "occurred_at"])


def downgrade() -> None:
    op.drop_index("ix_face_events_employee_time", table_name="face_events")
