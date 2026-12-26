from datetime import datetime

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    Double,
    ForeignKey,
    Index,
    Integer,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


class Base(DeclarativeBase):
    pass


class Installation(Base):
    __tablename__ = "installations"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    account_login: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )


class Repository(Base):
    __tablename__ = "repositories"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    installation_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("installations.id", ondelete="CASCADE"), index=True
    )
    full_name: Mapped[str] = mapped_column(Text)
    owner: Mapped[str] = mapped_column(Text)
    name: Mapped[str] = mapped_column(Text)
    private: Mapped[bool] = mapped_column(Boolean, default=False)
    # Newest issue updated_at seen so far; incremental syncs resume from here.
    issues_cursor_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    # When the last successful sync ran.
    last_synced_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    # When the last sync ended, whether it succeeded or failed.
    sync_finished_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    sync_status: Mapped[str] = mapped_column(Text, default="idle", server_default="idle")
    sync_error: Mapped[str | None] = mapped_column(Text, nullable=True)
    open_issues_count: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    visible: Mapped[bool] = mapped_column(
        Boolean, default=True, server_default=text("true")
    )
    dependencies_synced_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )


class Issue(Base):
    __tablename__ = "issues"
    __table_args__ = (
        UniqueConstraint("repository_id", "number", name="uq_issues_repo_number"),
        Index(
            "ix_issues_gh_updated_at_not_pr",
            "gh_updated_at",
            postgresql_where=text("NOT is_pull_request"),
        ),
        Index(
            "ix_issues_state_not_pr",
            "state",
            postgresql_where=text("NOT is_pull_request"),
        ),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    repository_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("repositories.id", ondelete="CASCADE"), index=True
    )
    number: Mapped[int] = mapped_column(Integer)
    title: Mapped[str] = mapped_column(Text)
    body: Mapped[str | None] = mapped_column(Text, nullable=True)
    state: Mapped[str] = mapped_column(Text)
    author_login: Mapped[str] = mapped_column(Text, default="")
    labels: Mapped[list] = mapped_column(JSONB, default=list)
    assignees: Mapped[list] = mapped_column(JSONB, default=list)
    milestone_title: Mapped[str | None] = mapped_column(Text, nullable=True)
    milestone_due_on: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    comments_count: Mapped[int] = mapped_column(Integer, default=0)
    is_pull_request: Mapped[bool] = mapped_column(Boolean, default=False)
    gh_created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    gh_updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    gh_closed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    synced_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )


class IssueClassification(Base):
    __tablename__ = "issue_classifications"

    issue_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("issues.id", ondelete="CASCADE"), primary_key=True
    )
    issue_type: Mapped[str] = mapped_column(Text)
    component: Mapped[str | None] = mapped_column(Text, nullable=True)
    confidence: Mapped[float] = mapped_column(Double)
    model: Mapped[str] = mapped_column(Text)
    classified_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    issue_gh_updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class IssueReadiness(Base):
    __tablename__ = "issue_readiness"

    issue_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("issues.id", ondelete="CASCADE"), primary_key=True
    )
    issue_type: Mapped[str] = mapped_column(Text)
    score: Mapped[int] = mapped_column(Integer)
    factors: Mapped[list] = mapped_column(JSONB, default=list)
    model: Mapped[str] = mapped_column(Text)
    scored_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    issue_gh_updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    classification_scored_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class IssueSuggestion(Base):
    __tablename__ = "issue_suggestions"

    issue_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("issues.id", ondelete="CASCADE"), primary_key=True
    )
    status: Mapped[str] = mapped_column(Text, default="draft", server_default="draft")
    base_body: Mapped[str] = mapped_column(Text)
    base_gh_updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    proposed_body: Mapped[str] = mapped_column(Text)
    missing_requirements: Mapped[list] = mapped_column(JSONB, default=list)
    edited: Mapped[bool] = mapped_column(Boolean, default=False, server_default=text("false"))
    sections: Mapped[list | None] = mapped_column(JSONB, nullable=True)
    drafted_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )
    pushed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )


class IssuePriority(Base):
    __tablename__ = "issue_priority"

    issue_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("issues.id", ondelete="CASCADE"), primary_key=True
    )
    urgency: Mapped[int] = mapped_column(Integer)
    importance: Mapped[int] = mapped_column(Integer)
    factors: Mapped[list] = mapped_column(JSONB, default=list)
    model: Mapped[str] = mapped_column(Text)
    scored_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    issue_gh_updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class IssuePriorityPin(Base):
    __tablename__ = "issue_priority_pins"

    issue_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("issues.id", ondelete="CASCADE"), primary_key=True
    )
    pinned_urgency: Mapped[float] = mapped_column(Double)
    pinned_importance: Mapped[float] = mapped_column(Double)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )


class IssueWorkflow(Base):
    __tablename__ = "issue_workflow"

    issue_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("issues.id", ondelete="CASCADE"), primary_key=True
    )
    wf_column: Mapped[str] = mapped_column(Text)
    moved_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )


class IssueDependency(Base):
    """A "blocked by" link mirrored from GitHub; replaced wholesale by each sync."""

    __tablename__ = "issue_dependencies"

    blocked_issue_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("issues.id", ondelete="CASCADE"), primary_key=True
    )
    blocker_issue_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("issues.id", ondelete="CASCADE"), primary_key=True, index=True
    )


class IssueParent(Base):
    """GitHub sub-issue link, mirrored by sync."""

    __tablename__ = "issue_parents"

    issue_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("issues.id", ondelete="CASCADE"), primary_key=True
    )
    parent_issue_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("issues.id", ondelete="CASCADE"), index=True
    )


class IssueDependencyOverride(Base):
    """The user's own edits: a tie added in IssueLens, or an inferred one dismissed."""

    __tablename__ = "issue_dependency_overrides"
    __table_args__ = (
        CheckConstraint(
            "action IN ('added', 'dismissed')", name="ck_issue_dependency_overrides_action"
        ),
    )

    blocked_issue_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("issues.id", ondelete="CASCADE"), primary_key=True
    )
    blocker_issue_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("issues.id", ondelete="CASCADE"), primary_key=True, index=True
    )
    action: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )


class SavedView(Base):
    __tablename__ = "saved_views"
    __table_args__ = (
        UniqueConstraint("view_kind", "name", name="uq_saved_views_kind_name"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(Text)
    view_kind: Mapped[str] = mapped_column(Text)
    repository_id: Mapped[int | None] = mapped_column(
        BigInteger, ForeignKey("repositories.id", ondelete="CASCADE"), nullable=True
    )
    filters: Mapped[dict] = mapped_column(JSONB, default=dict)
    position: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )


class SyncJob(Base):
    __tablename__ = "sync_jobs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    repository_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("repositories.id", ondelete="CASCADE"), index=True
    )
    kind: Mapped[str] = mapped_column(Text)
    status: Mapped[str] = mapped_column(Text, default="running")
    started_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    finished_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    issues_upserted: Mapped[int] = mapped_column(Integer, default=0)
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
