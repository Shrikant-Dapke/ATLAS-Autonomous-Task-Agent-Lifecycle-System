"""SQLAlchemy ORM models for Tasks, versioned DAG TaskPlans, TaskSteps, and TaskEvents."""

import uuid
from datetime import UTC, datetime

import sqlalchemy as sa
from sqlalchemy.orm import Mapped, mapped_column

from atlas.db.base import Base, JSONBCompat


def _utc_now() -> datetime:
    return datetime.now(UTC)


class Task(Base):
    __tablename__ = "tasks"
    __table_args__ = (
        sa.UniqueConstraint("id", "user_id", name="uq_tasks_id_user_id"),
        sa.UniqueConstraint("user_id", "idempotency_key", name="uq_tasks_user_idempotency"),
        sa.Index("idx_tasks_user_status", "user_id", "status"),
        sa.Index("idx_tasks_created_at", "created_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        sa.Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        sa.Uuid(as_uuid=True), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    conversation_id: Mapped[uuid.UUID | None] = mapped_column(
        sa.Uuid(as_uuid=True),
        sa.ForeignKey("conversations.id", ondelete="SET NULL", name="fk_tasks_conversation_id"),
        nullable=True,
    )
    title: Mapped[str] = mapped_column(sa.Text, nullable=False)
    objective: Mapped[str] = mapped_column(sa.Text, nullable=False)
    status: Mapped[str] = mapped_column(
        sa.Text, nullable=False, default="created", server_default="created"
    )
    priority: Mapped[int] = mapped_column(
        sa.Integer, nullable=False, default=0, server_default="0"
    )
    autonomy_level: Mapped[str] = mapped_column(
        sa.Text, nullable=False, default="assisted", server_default="assisted"
    )
    data_classification: Mapped[str] = mapped_column(
        sa.Text, nullable=False, default="internal", server_default="internal"
    )
    execution_preferences_json: Mapped[dict] = mapped_column(
        JSONBCompat, nullable=False, default=dict
    )
    intent_json: Mapped[dict | None] = mapped_column(JSONBCompat, nullable=True)
    current_plan_id: Mapped[uuid.UUID | None] = mapped_column(
        sa.Uuid(as_uuid=True), nullable=True
    )
    result_json: Mapped[dict | None] = mapped_column(JSONBCompat, nullable=True)
    error_json: Mapped[dict | None] = mapped_column(JSONBCompat, nullable=True)
    retry_count: Mapped[int] = mapped_column(
        sa.Integer, nullable=False, default=0, server_default="0"
    )
    max_retries: Mapped[int] = mapped_column(
        sa.Integer, nullable=False, default=2, server_default="2"
    )
    replan_count: Mapped[int] = mapped_column(
        sa.Integer, nullable=False, default=0, server_default="0"
    )
    max_replans: Mapped[int] = mapped_column(
        sa.Integer, nullable=False, default=2, server_default="2"
    )
    idempotency_key: Mapped[str | None] = mapped_column(sa.Text, nullable=True)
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


class TaskPlan(Base):
    __tablename__ = "task_plans"
    __table_args__ = (
        sa.ForeignKeyConstraint(
            ["task_id", "user_id"],
            ["tasks.id", "tasks.user_id"],
            ondelete="CASCADE",
            name="fk_task_plans_task_owner",
        ),
        sa.UniqueConstraint("task_id", "revision", name="uq_task_plans_task_revision"),
        sa.UniqueConstraint("id", "task_id", "user_id", name="uq_task_plans_id_task_user"),
        sa.CheckConstraint("revision >= 1", name="ck_task_plans_revision_positive"),
        sa.Index("idx_task_plans_task_id", "task_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        sa.Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    task_id: Mapped[uuid.UUID] = mapped_column(sa.Uuid(as_uuid=True), nullable=False)
    user_id: Mapped[uuid.UUID] = mapped_column(sa.Uuid(as_uuid=True), nullable=False)
    revision: Mapped[int] = mapped_column(sa.Integer, nullable=False)
    status: Mapped[str] = mapped_column(sa.Text, nullable=False)
    planner_provider: Mapped[str] = mapped_column(sa.Text, nullable=False)
    planner_model: Mapped[str] = mapped_column(sa.Text, nullable=False)
    graph_json: Mapped[dict] = mapped_column(JSONBCompat, nullable=False)
    plan_hash: Mapped[str] = mapped_column(sa.Text, nullable=False)
    validation_errors_json: Mapped[list | None] = mapped_column(JSONBCompat, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        sa.DateTime(timezone=True), nullable=False, default=_utc_now, server_default=sa.func.now()
    )


class TaskStep(Base):
    __tablename__ = "task_steps"
    __table_args__ = (
        sa.ForeignKeyConstraint(
            ["plan_id", "task_id", "user_id"],
            ["task_plans.id", "task_plans.task_id", "task_plans.user_id"],
            ondelete="CASCADE",
            name="fk_task_steps_plan_owner",
        ),
        sa.ForeignKeyConstraint(
            ["agent_version_id"],
            ["agent_versions.id"],
            ondelete="RESTRICT",
            name="fk_task_steps_agent_version",
        ),
        sa.CheckConstraint(
            "input_ciphertext IS NOT NULL OR input_purged_at IS NOT NULL",
            name="ck_task_steps_input_present_or_purged",
        ),
        sa.UniqueConstraint("plan_id", "step_key", name="uq_task_steps_plan_step_key"),
        sa.UniqueConstraint("id", "task_id", "user_id", name="uq_task_steps_id_task_user"),
        sa.Index("idx_task_steps_plan_order", "plan_id", "step_order"),
        sa.Index("idx_task_steps_task_status", "task_id", "status"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        sa.Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    plan_id: Mapped[uuid.UUID] = mapped_column(sa.Uuid(as_uuid=True), nullable=False)
    task_id: Mapped[uuid.UUID] = mapped_column(sa.Uuid(as_uuid=True), nullable=False)
    user_id: Mapped[uuid.UUID] = mapped_column(sa.Uuid(as_uuid=True), nullable=False)
    step_key: Mapped[str] = mapped_column(sa.Text, nullable=False)
    step_order: Mapped[int] = mapped_column(sa.Integer, nullable=False)
    title: Mapped[str] = mapped_column(sa.Text, nullable=False)
    description: Mapped[str] = mapped_column(sa.Text, nullable=False)
    agent_version_id: Mapped[uuid.UUID] = mapped_column(sa.Uuid(as_uuid=True), nullable=False)
    tool_name: Mapped[str] = mapped_column(sa.Text, nullable=False)
    tool_version: Mapped[str] = mapped_column(sa.Text, nullable=False)
    execution_target: Mapped[str | None] = mapped_column(sa.Text, nullable=True)
    dependencies: Mapped[list] = mapped_column(JSONBCompat, nullable=False, default=list)
    expected_output: Mapped[str] = mapped_column(sa.Text, nullable=False)
    verification_criteria: Mapped[dict] = mapped_column(
        JSONBCompat, nullable=False, default=dict
    )
    constraints_json: Mapped[dict] = mapped_column(JSONBCompat, nullable=False, default=dict)
    input_hash: Mapped[str] = mapped_column(sa.Text, nullable=False)
    input_ciphertext: Mapped[bytes | None] = mapped_column(sa.LargeBinary, nullable=True)
    input_key_version: Mapped[str] = mapped_column(
        sa.Text, nullable=False, default="v1", server_default="v1"
    )
    input_redacted_json: Mapped[dict] = mapped_column(JSONBCompat, nullable=False, default=dict)
    input_purged_at: Mapped[datetime | None] = mapped_column(
        sa.DateTime(timezone=True), nullable=True
    )
    output_json: Mapped[dict | None] = mapped_column(JSONBCompat, nullable=True)
    error_json: Mapped[dict | None] = mapped_column(JSONBCompat, nullable=True)
    status: Mapped[str] = mapped_column(
        sa.Text, nullable=False, default="pending", server_default="pending"
    )
    latest_execution_id: Mapped[uuid.UUID | None] = mapped_column(
        sa.Uuid(as_uuid=True), nullable=True
    )
    attempt: Mapped[int] = mapped_column(
        sa.Integer, nullable=False, default=0, server_default="0"
    )
    max_retries: Mapped[int] = mapped_column(
        sa.Integer, nullable=False, default=1, server_default="1"
    )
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


class TaskEvent(Base):
    __tablename__ = "task_events"
    __table_args__ = (
        sa.ForeignKeyConstraint(
            ["task_id", "user_id"],
            ["tasks.id", "tasks.user_id"],
            ondelete="CASCADE",
            name="fk_task_events_task_owner",
        ),
        sa.UniqueConstraint("task_id", "sequence", name="uq_task_events_task_sequence"),
        sa.Index("idx_task_events_task_sequence", "task_id", "sequence"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        sa.Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    task_id: Mapped[uuid.UUID] = mapped_column(sa.Uuid(as_uuid=True), nullable=False)
    user_id: Mapped[uuid.UUID] = mapped_column(sa.Uuid(as_uuid=True), nullable=False)
    sequence: Mapped[int] = mapped_column(sa.BigInteger, nullable=False)
    event_type: Mapped[str] = mapped_column(sa.Text, nullable=False)
    payload: Mapped[dict] = mapped_column(JSONBCompat, nullable=False, default=dict)
    created_at: Mapped[datetime] = mapped_column(
        sa.DateTime(timezone=True), nullable=False, default=_utc_now, server_default=sa.func.now()
    )
