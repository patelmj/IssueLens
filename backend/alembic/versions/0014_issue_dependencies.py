"""issue dependencies, parents, and local overrides

Revision ID: 0014
Revises: 0013
Create Date: 2026-12-23
"""

import sqlalchemy as sa
from alembic import op

revision = "0014"
down_revision = "0013"
branch_labels = None
depends_on = None


def _issue_fk(name: str, **kwargs) -> sa.Column:
    return sa.Column(
        name, sa.BigInteger(), sa.ForeignKey("issues.id", ondelete="CASCADE"), **kwargs
    )


def upgrade() -> None:
    op.create_table(
        "issue_dependencies",
        _issue_fk("blocked_issue_id", primary_key=True),
        _issue_fk("blocker_issue_id", primary_key=True),
    )
    op.create_index(
        "ix_issue_dependencies_blocker_issue_id", "issue_dependencies", ["blocker_issue_id"]
    )
    op.create_table(
        "issue_parents",
        _issue_fk("issue_id", primary_key=True),
        _issue_fk("parent_issue_id", nullable=False),
    )
    op.create_index("ix_issue_parents_parent_issue_id", "issue_parents", ["parent_issue_id"])
    op.create_table(
        "issue_dependency_overrides",
        _issue_fk("blocked_issue_id", primary_key=True),
        _issue_fk("blocker_issue_id", primary_key=True),
        sa.Column("action", sa.Text(), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.CheckConstraint(
            "action IN ('added', 'dismissed')", name="ck_issue_dependency_overrides_action"
        ),
    )
    op.create_index(
        "ix_issue_dependency_overrides_blocker_issue_id",
        "issue_dependency_overrides",
        ["blocker_issue_id"],
    )
    op.add_column(
        "repositories",
        sa.Column("dependencies_synced_at", sa.DateTime(timezone=True), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("repositories", "dependencies_synced_at")
    op.drop_table("issue_dependency_overrides")
    op.drop_table("issue_parents")
    op.drop_table("issue_dependencies")
