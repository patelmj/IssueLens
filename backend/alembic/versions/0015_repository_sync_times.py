"""separate the incremental-sync cursor from the time a sync ran

Revision ID: 0015
Revises: 0014
Create Date: 2026-12-25
"""

import sqlalchemy as sa
from alembic import op

revision = "0015"
down_revision = "0014"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # The old column held the newest issue's updated_at, not a sync time.
    op.alter_column("repositories", "last_synced_at", new_column_name="issues_cursor_at")
    op.add_column(
        "repositories", sa.Column("last_synced_at", sa.DateTime(timezone=True), nullable=True)
    )
    op.add_column(
        "repositories", sa.Column("sync_finished_at", sa.DateTime(timezone=True), nullable=True)
    )
    op.execute(
        """
        UPDATE repositories AS r
        SET last_synced_at = runs.last_success, sync_finished_at = runs.last_finish
        FROM (
            SELECT repository_id,
                   max(finished_at) FILTER (WHERE status = 'success') AS last_success,
                   max(finished_at) AS last_finish
            FROM sync_jobs
            WHERE kind IN ('full', 'incremental')
            GROUP BY repository_id
        ) AS runs
        WHERE runs.repository_id = r.id
        """
    )


def downgrade() -> None:
    op.drop_column("repositories", "sync_finished_at")
    op.drop_column("repositories", "last_synced_at")
    op.alter_column("repositories", "issues_cursor_at", new_column_name="last_synced_at")
