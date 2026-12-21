"""SQLAlchemy ORM models for Memory records and Task retrieved-context provenance."""

import uuid
from datetime import UTC, datetime

import sqlalchemy as sa
from sqlalchemy.orm import Mapped, mapped_column

from atlas.db.base import DEFAULT_EMBEDDING_DIMENSIONS, Base, JSONBCompat, VectorCompat


def _utc_now() -> datetime:
    return datetime.now(UTC)


class Memory(Base):
    __tablename__ = "memories"
    __table_args__ = (
        sa.CheckConstraint(
            "memory_type IN ('conversational', 'preference', 'episodic', "
            "'semantic', 'procedural', 'knowledge')",
            name="ck_memories_type_valid",
        ),
        sa.CheckConstraint(
            "status IN ('active', 'proposed', 'rejected', 'archived', 'expired')",
            name="ck_memories_status_valid",
        ),
        sa.CheckConstraint(
            "trust_level IN ('verified', 'system_recorded', 'inferred')",
            name="ck_memories_trust_level_valid",
        ),
        sa.CheckConstraint(
            "data_classification IN ('public', 'internal', 'confidential', 'local_private')",
            name="ck_memories_classification_valid",
        ),
        sa.CheckConstraint(
            "source_type IN ('user', 'task', 'conversation', 'document', 'agent_extraction')",
            name="ck_memories_source_type_valid",
        ),
        sa.CheckConstraint(
            "embedding_status IN ('pending', 'ready', 'skipped_policy', 'failed')",
            name="ck_memories_embedding_status_valid",
        ),
        sa.CheckConstraint(
            "confidence >= 0.0 AND confidence <= 1.0",
            name="ck_memories_confidence_range",
        ),
        sa.Index("idx_memories_user_status_type", "user_id", "status", "memory_type"),
        sa.Index("idx_memories_user_source_task", "user_id", "source_task_id"),
        sa.Index("idx_memories_user_source_conv", "user_id", "source_conversation_id"),
        sa.Index(
            "uq_memories_task_episodic",
            "user_id",
            "source_task_id",
            "memory_type",
            unique=True,
            postgresql_where=sa.text(
                "source_task_id IS NOT NULL AND memory_type = 'episodic' AND source_type = 'task'"
            ),
            sqlite_where=sa.text(
                "source_task_id IS NOT NULL AND memory_type = 'episodic' AND source_type = 'task'"
            ),
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        sa.Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        sa.Uuid(as_uuid=True),
        sa.ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )
    memory_type: Mapped[str] = mapped_column(sa.Text, nullable=False)
    status: Mapped[str] = mapped_column(
        sa.Text, nullable=False, default="active", server_default="active"
    )
    trust_level: Mapped[str] = mapped_column(sa.Text, nullable=False)
    data_classification: Mapped[str] = mapped_column(
        sa.Text, nullable=False, default="internal", server_default="internal"
    )
    title: Mapped[str | None] = mapped_column(sa.Text, nullable=True)
    content: Mapped[str] = mapped_column(sa.Text, nullable=False)
    content_hash: Mapped[str] = mapped_column(sa.Text, nullable=False)
    tags: Mapped[list] = mapped_column(JSONBCompat, nullable=False, default=list)
    metadata_json: Mapped[dict] = mapped_column(JSONBCompat, nullable=False, default=dict)
    source_type: Mapped[str] = mapped_column(sa.Text, nullable=False)
    source_task_id: Mapped[uuid.UUID | None] = mapped_column(
        sa.Uuid(as_uuid=True),
        sa.ForeignKey("tasks.id", ondelete="SET NULL"),
        nullable=True,
    )
    source_conversation_id: Mapped[uuid.UUID | None] = mapped_column(
        sa.Uuid(as_uuid=True),
        sa.ForeignKey("conversations.id", ondelete="SET NULL"),
        nullable=True,
    )
    source_document_id: Mapped[uuid.UUID | None] = mapped_column(
        sa.Uuid(as_uuid=True),
        sa.ForeignKey("knowledge_documents.id", ondelete="SET NULL"),
        nullable=True,
    )
    confidence: Mapped[float] = mapped_column(
        sa.Float, nullable=False, default=1.0, server_default="1.0"
    )
    embedding: Mapped[list[float] | None] = mapped_column(
        VectorCompat(DEFAULT_EMBEDDING_DIMENSIONS), nullable=True
    )
    embedding_provider: Mapped[str | None] = mapped_column(sa.Text, nullable=True)
    embedding_model: Mapped[str | None] = mapped_column(sa.Text, nullable=True)
    embedding_dimensions: Mapped[int | None] = mapped_column(sa.Integer, nullable=True)
    embedding_status: Mapped[str] = mapped_column(
        sa.Text, nullable=False, default="pending", server_default="pending"
    )
    expires_at: Mapped[datetime | None] = mapped_column(sa.DateTime(timezone=True), nullable=True)
    reviewed_at: Mapped[datetime | None] = mapped_column(sa.DateTime(timezone=True), nullable=True)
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


class TaskMemoryRetrieval(Base):
    __tablename__ = "task_memory_retrievals"
    __table_args__ = (
        sa.CheckConstraint(
            "source_kind IN ('memory', 'knowledge_chunk')",
            name="ck_task_memory_retrievals_source_kind_valid",
        ),
        sa.CheckConstraint(
            "retrieval_mode IN ('hybrid', 'lexical_only')",
            name="ck_task_memory_retrievals_mode_valid",
        ),
        sa.Index("idx_task_memory_retrievals_task_plan", "task_id", "plan_id"),
        sa.Index("idx_task_memory_retrievals_user_id", "user_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        sa.Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    task_id: Mapped[uuid.UUID] = mapped_column(
        sa.Uuid(as_uuid=True),
        sa.ForeignKey("tasks.id", ondelete="CASCADE"),
        nullable=False,
    )
    plan_id: Mapped[uuid.UUID | None] = mapped_column(
        sa.Uuid(as_uuid=True),
        sa.ForeignKey("task_plans.id", ondelete="CASCADE"),
        nullable=True,
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        sa.Uuid(as_uuid=True),
        sa.ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )
    source_kind: Mapped[str] = mapped_column(sa.Text, nullable=False)
    memory_id: Mapped[uuid.UUID | None] = mapped_column(
        sa.Uuid(as_uuid=True),
        sa.ForeignKey("memories.id", ondelete="SET NULL"),
        nullable=True,
    )
    document_id: Mapped[uuid.UUID | None] = mapped_column(
        sa.Uuid(as_uuid=True),
        sa.ForeignKey("knowledge_documents.id", ondelete="SET NULL"),
        nullable=True,
    )
    chunk_id: Mapped[uuid.UUID | None] = mapped_column(
        sa.Uuid(as_uuid=True),
        sa.ForeignKey("document_chunks.id", ondelete="SET NULL"),
        nullable=True,
    )
    retrieval_mode: Mapped[str] = mapped_column(sa.Text, nullable=False)
    score: Mapped[float] = mapped_column(sa.Float, nullable=False)
    excerpt: Mapped[str] = mapped_column(sa.Text, nullable=False)
    metadata_json: Mapped[dict] = mapped_column(JSONBCompat, nullable=False, default=dict)
    created_at: Mapped[datetime] = mapped_column(
        sa.DateTime(timezone=True), nullable=False, default=_utc_now, server_default=sa.func.now()
    )
