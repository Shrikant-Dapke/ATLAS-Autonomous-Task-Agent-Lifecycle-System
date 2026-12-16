"""SQLAlchemy ORM models for tool executions, invocations, and artifacts."""

import uuid
from datetime import UTC, datetime

import sqlalchemy as sa
from sqlalchemy.orm import Mapped, mapped_column

from atlas.db.base import Base, JSONBCompat


def _utc_now() -> datetime:
    return datetime.now(UTC)


class Execution(Base):
    __tablename__ = "executions"
    __table_args__ = (
        sa.UniqueConstraint("id", "user_id", name="uq_executions_id_user_id"),
        sa.UniqueConstraint("user_id", "idempotency_key", name="uq_executions_user_idempotency"),
        sa.ForeignKeyConstraint(
            ["device_id", "user_id"],
            ["devices.id", "devices.user_id"],
            ondelete="CASCADE",
            name="fk_executions_device_owner",
        ),
        sa.ForeignKeyConstraint(
            ["workspace_id", "user_id", "device_id"],
            ["user_workspaces.id", "user_workspaces.user_id", "user_workspaces.device_id"],
            ondelete="CASCADE",
            name="fk_executions_workspace_owner_device",
        ),
        sa.ForeignKeyConstraint(
            ["task_id", "user_id"],
            ["tasks.id", "tasks.user_id"],
            ondelete="CASCADE",
            name="fk_executions_task_owner",
        ),
        sa.ForeignKeyConstraint(
            ["step_id", "task_id", "user_id"],
            ["task_steps.id", "task_steps.task_id", "task_steps.user_id"],
            ondelete="CASCADE",
            name="fk_executions_step_owner",
        ),
        sa.ForeignKeyConstraint(
            ["agent_version_id"],
            ["agent_versions.id"],
            ondelete="SET NULL",
            name="fk_executions_agent_version",
        ),
        sa.CheckConstraint(
            "step_id IS NULL OR task_id IS NOT NULL",
            name="ck_executions_step_requires_task",
        ),
        sa.CheckConstraint(
            "workspace_id IS NULL OR device_id IS NOT NULL",
            name="ck_executions_workspace_requires_device",
        ),
        sa.CheckConstraint(
            "input_ciphertext IS NOT NULL OR input_purged_at IS NOT NULL",
            name="ck_executions_input_present_or_purged",
        ),
        sa.Index("idx_executions_user_status", "user_id", "status"),
        sa.Index("idx_executions_task", "task_id"),
        sa.Index("idx_executions_step", "step_id"),
        sa.Index("idx_executions_agent_version", "agent_version_id"),
        sa.Index("idx_executions_created_at", "created_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        sa.Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        sa.Uuid(as_uuid=True), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    # Nullable forward-compatible references for the Intelligence & Planning milestone (D1).
    task_id: Mapped[uuid.UUID | None] = mapped_column(sa.Uuid(as_uuid=True), nullable=True)
    step_id: Mapped[uuid.UUID | None] = mapped_column(sa.Uuid(as_uuid=True), nullable=True)
    agent_version_id: Mapped[uuid.UUID | None] = mapped_column(
        sa.Uuid(as_uuid=True), nullable=True
    )
    tool_definition_id: Mapped[uuid.UUID] = mapped_column(
        sa.Uuid(as_uuid=True),
        sa.ForeignKey("tool_definitions.id", ondelete="RESTRICT"),
        nullable=False,
    )
    tool_name: Mapped[str] = mapped_column(sa.Text, nullable=False)
    tool_version: Mapped[str] = mapped_column(sa.Text, nullable=False)
    execution_location: Mapped[str] = mapped_column(sa.Text, nullable=False)
    device_id: Mapped[uuid.UUID | None] = mapped_column(sa.Uuid(as_uuid=True), nullable=True)
    workspace_id: Mapped[uuid.UUID | None] = mapped_column(sa.Uuid(as_uuid=True), nullable=True)
    status: Mapped[str] = mapped_column(
        sa.Text, nullable=False, default="created", server_default="created"
    )
    autonomy_level: Mapped[str] = mapped_column(sa.Text, nullable=False)
    data_classification: Mapped[str] = mapped_column(
        sa.Text, nullable=False, default="internal", server_default="internal"
    )
    risk_class: Mapped[str] = mapped_column(sa.Text, nullable=False)
    attempt: Mapped[int] = mapped_column(
        sa.Integer, nullable=False, default=1, server_default="1"
    )
    idempotency_key: Mapped[str | None] = mapped_column(sa.Text, nullable=True)
    input_hash: Mapped[str] = mapped_column(sa.Text, nullable=False)
    input_ciphertext: Mapped[bytes | None] = mapped_column(sa.LargeBinary, nullable=True)
    input_key_version: Mapped[str] = mapped_column(
        sa.Text, nullable=False, default="v1", server_default="v1"
    )
    input_redacted_json: Mapped[dict] = mapped_column(JSONBCompat, nullable=False)
    input_purged_at: Mapped[datetime | None] = mapped_column(
        sa.DateTime(timezone=True), nullable=True
    )
    output_json: Mapped[dict | None] = mapped_column(JSONBCompat, nullable=True)
    error_json: Mapped[dict | None] = mapped_column(JSONBCompat, nullable=True)
    timeout_seconds: Mapped[int] = mapped_column(sa.Integer, nullable=False)
    started_at: Mapped[datetime | None] = mapped_column(sa.DateTime(timezone=True), nullable=True)
    finished_at: Mapped[datetime | None] = mapped_column(sa.DateTime(timezone=True), nullable=True)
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


class ToolInvocation(Base):
    __tablename__ = "tool_invocations"
    __table_args__ = (
        sa.ForeignKeyConstraint(
            ["execution_id", "user_id"],
            ["executions.id", "executions.user_id"],
            ondelete="CASCADE",
            name="fk_tool_invocations_execution_owner",
        ),
        sa.Index("idx_tool_invocations_execution_id", "execution_id"),
        sa.Index("idx_tool_invocations_tool_status", "tool_name", "status"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        sa.Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    execution_id: Mapped[uuid.UUID] = mapped_column(sa.Uuid(as_uuid=True), nullable=False)
    user_id: Mapped[uuid.UUID] = mapped_column(sa.Uuid(as_uuid=True), nullable=False)
    attempt: Mapped[int] = mapped_column(
        sa.Integer, nullable=False, default=1, server_default="1"
    )
    tool_name: Mapped[str] = mapped_column(sa.Text, nullable=False)
    tool_version: Mapped[str] = mapped_column(sa.Text, nullable=False)
    execution_location: Mapped[str] = mapped_column(sa.Text, nullable=False)
    input_hash: Mapped[str] = mapped_column(sa.Text, nullable=False)
    status: Mapped[str] = mapped_column(sa.Text, nullable=False)
    exit_code: Mapped[int | None] = mapped_column(sa.Integer, nullable=True)
    result_reference: Mapped[str | None] = mapped_column(sa.Text, nullable=True)
    output_bytes: Mapped[int] = mapped_column(
        sa.Integer, nullable=False, default=0, server_default="0"
    )
    duration_ms: Mapped[int | None] = mapped_column(sa.Integer, nullable=True)
    error_code: Mapped[str | None] = mapped_column(sa.Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        sa.DateTime(timezone=True), nullable=False, default=_utc_now, server_default=sa.func.now()
    )


class ExecutionArtifact(Base):
    __tablename__ = "execution_artifacts"
    __table_args__ = (
        sa.ForeignKeyConstraint(
            ["execution_id", "user_id"],
            ["executions.id", "executions.user_id"],
            ondelete="CASCADE",
            name="fk_execution_artifacts_execution_owner",
        ),
        sa.Index("idx_execution_artifacts_execution_id", "execution_id"),
        sa.Index("idx_execution_artifacts_user_id", "user_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        sa.Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    execution_id: Mapped[uuid.UUID] = mapped_column(sa.Uuid(as_uuid=True), nullable=False)
    user_id: Mapped[uuid.UUID] = mapped_column(sa.Uuid(as_uuid=True), nullable=False)
    filename: Mapped[str] = mapped_column(sa.Text, nullable=False)
    media_type: Mapped[str] = mapped_column(sa.Text, nullable=False)
    sha256: Mapped[str] = mapped_column(sa.Text, nullable=False)
    size_bytes: Mapped[int] = mapped_column(sa.Integer, nullable=False)
    storage_key: Mapped[str] = mapped_column(sa.Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        sa.DateTime(timezone=True), nullable=False, default=_utc_now, server_default=sa.func.now()
    )
