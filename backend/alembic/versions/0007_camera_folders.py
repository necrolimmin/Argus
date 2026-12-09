"""Camera folders inside a unit; viewers may be given a whole folder

Revision ID: 0007
Revises: 0006
Create Date: 2026-12-09
"""
import sqlalchemy as sa
from alembic import op

revision = "0007"
down_revision = "0006"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "camera_folders",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("org_unit_id", sa.Uuid(), sa.ForeignKey("org_units.id", ondelete="CASCADE"), nullable=False),
        sa.Column("parent_id", sa.Uuid(), sa.ForeignKey("camera_folders.id", ondelete="CASCADE"), nullable=True),
        sa.Column("name", sa.String(200), nullable=False),
        sa.Column("path", sa.String(400), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_camera_folders_org_unit_id", "camera_folders", ["org_unit_id"])
    op.create_index("ix_camera_folders_parent_id", "camera_folders", ["parent_id"])
    op.create_index("ix_camera_folders_path", "camera_folders", ["path"], unique=True)

    with op.batch_alter_table("cameras") as batch:
        batch.add_column(sa.Column("folder_id", sa.Uuid(), nullable=True))
        batch.create_index("ix_cameras_folder_id", ["folder_id"])
        batch.create_foreign_key(
            "fk_cameras_folder_id", "camera_folders", ["folder_id"], ["id"], ondelete="SET NULL"
        )

    op.create_table(
        "user_folders",
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("folder_id", sa.Uuid(), sa.ForeignKey("camera_folders.id", ondelete="CASCADE"), primary_key=True),
    )
    op.create_index("ix_user_folders_folder_id", "user_folders", ["folder_id"])


def downgrade() -> None:
    op.drop_index("ix_user_folders_folder_id", table_name="user_folders")
    op.drop_table("user_folders")
    with op.batch_alter_table("cameras") as batch:
        batch.drop_constraint("fk_cameras_folder_id", type_="foreignkey")
        batch.drop_index("ix_cameras_folder_id")
        batch.drop_column("folder_id")
    op.drop_index("ix_camera_folders_path", table_name="camera_folders")
    op.drop_index("ix_camera_folders_parent_id", table_name="camera_folders")
    op.drop_index("ix_camera_folders_org_unit_id", table_name="camera_folders")
    op.drop_table("camera_folders")
