"""SQLAlchemy ORM models for versioned Agent definitions and declared tool access."""

import uuid
from datetime import UTC, datetime

import sqlalchemy as sa
from sqlalchemy.orm import Mapped, mapped_column

from atlas.db.base import Base, JSONBCompat


def _utc_now() -> datetime:
    return datetime.now(UTC)


class Agent(Base):
    __tablename__ = "agents"
    __table_args__ = (
        sa.ForeignKeyConstraint(
            ["scoped_task_id"],
            ["tasks.id"],
            ondelete="SET NULL",
            name="fk_agents_scoped_task",
        ),
        sa.CheckConstraint(
            "agent_type IN ('builtin', 'custom', 'dynamic')",
            name="ck_agents_type_valid",
        ),
        sa.CheckConstraint(
            "(agent_type = 'builtin' AND owner_id IS NULL) OR "
            "(agent_type <> 'builtin' AND owner_id IS NOT NULL)",
            name="ck_agents_builtin_owner",
        ),
        sa.CheckConstraint(
            "(NOT is_task_scoped AND scoped_task_id IS NULL) OR "
            "(is_task_scoped AND agent_type = 'dynamic')",
            name="ck_agents_task_scope_valid",
        ),
        sa.Index(
            "uq_agents_builtin_slug",
            "slug",
            unique=True,
            postgresql_where=sa.text("owner_id IS NULL"),
            sqlite_where=sa.text("owner_id IS NULL"),
        ),
        sa.Index(
            "uq_agents_owner_slug",
            "owner_id",
            "slug",
            unique=True,
            postgresql_where=sa.text("owner_id IS NOT NULL"),
            sqlite_where=sa.text("owner_id IS NOT NULL"),
        ),
        sa.Index("idx_agents_owner_type", "owner_id", "agent_type"),
        sa.Index("idx_agents_status", "status"),
        sa.Index("idx_agents_scoped_task_id", "scoped_task_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        sa.Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    owner_id: Mapped[uuid.UUID | None] = mapped_column(
        sa.Uuid(as_uuid=True),
        sa.ForeignKey("users.id", ondelete="CASCADE"),
        nullable=True,
    )
    slug: Mapped[str] = mapped_column(sa.Text, nullable=False)
    name: Mapped[str] = mapped_column(sa.Text, nullable=False)
    description: Mapped[str] = mapped_column(sa.Text, nullable=False)
    agent_type: Mapped[str] = mapped_column(sa.Text, nullable=False)
    status: Mapped[str] = mapped_column(
        sa.Text, nullable=False, default="active", server_default="active"
    )
    is_task_scoped: Mapped[bool] = mapped_column(
        sa.Boolean, nullable=False, default=False, server_default=sa.false()
    )
    scoped_task_id: Mapped[uuid.UUID | None] = mapped_column(
        sa.Uuid(as_uuid=True), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(
        sa.DateTime(timezone=True), nullable=False, default=_utc_now, server_default=sa.func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        sa.DateTime(timezone=True),
        nullable=False,
        default=_utc_now,
        onupdate=_utc_now,
        server_default=sa.func.now(),
    )


class AgentVersion(Base):
    __tablename__ = "agent_versions"
    __table_args__ = (
        sa.UniqueConstraint("agent_id", "version", name="uq_agent_versions_agent_version"),
        sa.CheckConstraint("version >= 1", name="ck_agent_versions_positive"),
        sa.Index("idx_agent_versions_agent_id", "agent_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        sa.Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    agent_id: Mapped[uuid.UUID] = mapped_column(
        sa.Uuid(as_uuid=True),
        sa.ForeignKey("agents.id", ondelete="CASCADE"),
        nullable=False,
    )
    version: Mapped[int] = mapped_column(sa.Integer, nullable=False)
    instructions: Mapped[str] = mapped_column(sa.Text, nullable=False)
    capabilities: Mapped[list] = mapped_column(JSONBCompat, nullable=False)
    allowed_tools: Mapped[list] = mapped_column(JSONBCompat, nullable=False)
    model_policy: Mapped[dict] = mapped_column(JSONBCompat, nullable=False)
    memory_policy: Mapped[dict] = mapped_column(JSONBCompat, nullable=False)
    execution_limits: Mapped[dict] = mapped_column(JSONBCompat, nullable=False)
    output_schema: Mapped[dict] = mapped_column(JSONBCompat, nullable=False)
    definition_hash: Mapped[str] = mapped_column(sa.Text, nullable=False)
    is_active: Mapped[bool] = mapped_column(
        sa.Boolean, nullable=False, default=True, server_default=sa.true()
    )
    created_at: Mapped[datetime] = mapped_column(
        sa.DateTime(timezone=True), nullable=False, default=_utc_now, server_default=sa.func.now()
    )


class AgentTool(Base):
    __tablename__ = "agent_tools"
    __table_args__ = (
        sa.UniqueConstraint("agent_version_id", "tool_name", name="uq_agent_tools_version_tool"),
        sa.Index("idx_agent_tools_version_id", "agent_version_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        sa.Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    agent_version_id: Mapped[uuid.UUID] = mapped_column(
        sa.Uuid(as_uuid=True),
        sa.ForeignKey("agent_versions.id", ondelete="CASCADE"),
        nullable=False,
    )
    tool_name: Mapped[str] = mapped_column(sa.Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        sa.DateTime(timezone=True), nullable=False, default=_utc_now, server_default=sa.func.now()
    )
