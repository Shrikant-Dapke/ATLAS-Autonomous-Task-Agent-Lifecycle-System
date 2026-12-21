"""SQLAlchemy ORM models for indexed Knowledge Documents and vector-ready Chunks."""

import uuid
from datetime import UTC, datetime

import sqlalchemy as sa
from sqlalchemy.orm import Mapped, mapped_column

from atlas.db.base import DEFAULT_EMBEDDING_DIMENSIONS, Base, JSONBCompat, VectorCompat


def _utc_now() -> datetime:
    return datetime.now(UTC)


class KnowledgeDocument(Base):
    __tablename__ = "knowledge_documents"
    __table_args__ = (
        sa.CheckConstraint(
            "source_type IN ('upload', 'text', 'execution_artifact')",
            name="ck_knowledge_documents_source_type_valid",
        ),
        sa.CheckConstraint(
            "data_classification IN ('public', 'internal', 'confidential', 'local_private')",
            name="ck_knowledge_documents_classification_valid",
        ),
        sa.CheckConstraint(
            "indexing_status IN ('pending', 'indexing', 'ready', 'ready_lexical_only', 'failed')",
            name="ck_knowledge_documents_status_valid",
        ),
        sa.CheckConstraint("size_bytes >= 0", name="ck_knowledge_documents_size_non_neg"),
        sa.CheckConstraint("chunk_count >= 0", name="ck_knowledge_documents_chunks_non_neg"),
        sa.Index("idx_knowledge_documents_user_status", "user_id", "indexing_status"),
        sa.Index("idx_knowledge_documents_user_created", "user_id", "created_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        sa.Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        sa.Uuid(as_uuid=True),
        sa.ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )
    title: Mapped[str] = mapped_column(sa.Text, nullable=False)
    filename: Mapped[str] = mapped_column(sa.Text, nullable=False)
    media_type: Mapped[str] = mapped_column(sa.Text, nullable=False)
    source_type: Mapped[str] = mapped_column(sa.Text, nullable=False)
    source_artifact_id: Mapped[uuid.UUID | None] = mapped_column(
        sa.Uuid(as_uuid=True),
        sa.ForeignKey("execution_artifacts.id", ondelete="SET NULL"),
        nullable=True,
    )
    data_classification: Mapped[str] = mapped_column(
        sa.Text, nullable=False, default="internal", server_default="internal"
    )
    storage_key: Mapped[str] = mapped_column(sa.Text, nullable=False)
    sha256: Mapped[str] = mapped_column(sa.Text, nullable=False)
    size_bytes: Mapped[int] = mapped_column(sa.BigInteger, nullable=False)
    indexing_status: Mapped[str] = mapped_column(
        sa.Text, nullable=False, default="pending", server_default="pending"
    )
    chunk_count: Mapped[int] = mapped_column(
        sa.Integer, nullable=False, default=0, server_default="0"
    )
    error_message: Mapped[str | None] = mapped_column(sa.Text, nullable=True)
    tags: Mapped[list] = mapped_column(JSONBCompat, nullable=False, default=list)
    metadata_json: Mapped[dict] = mapped_column(JSONBCompat, nullable=False, default=dict)
    indexed_at: Mapped[datetime | None] = mapped_column(sa.DateTime(timezone=True), nullable=True)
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


class DocumentChunk(Base):
    __tablename__ = "document_chunks"
    __table_args__ = (
        sa.UniqueConstraint("document_id", "chunk_index", name="uq_document_chunks_doc_index"),
        sa.CheckConstraint("chunk_index >= 0", name="ck_document_chunks_index_non_neg"),
        sa.CheckConstraint("char_count >= 0", name="ck_document_chunks_chars_non_neg"),
        sa.CheckConstraint(
            "data_classification IN ('public', 'internal', 'confidential', 'local_private')",
            name="ck_document_chunks_classification_valid",
        ),
        sa.CheckConstraint(
            "embedding_status IN ('pending', 'ready', 'skipped_policy', 'failed')",
            name="ck_document_chunks_embedding_status_valid",
        ),
        sa.Index("idx_document_chunks_user_doc", "user_id", "document_id"),
        sa.Index("idx_document_chunks_user_class", "user_id", "data_classification"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        sa.Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    document_id: Mapped[uuid.UUID] = mapped_column(
        sa.Uuid(as_uuid=True),
        sa.ForeignKey("knowledge_documents.id", ondelete="CASCADE"),
        nullable=False,
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        sa.Uuid(as_uuid=True),
        sa.ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )
    chunk_index: Mapped[int] = mapped_column(sa.Integer, nullable=False)
    content: Mapped[str] = mapped_column(sa.Text, nullable=False)
    char_count: Mapped[int] = mapped_column(sa.Integer, nullable=False)
    sha256: Mapped[str] = mapped_column(sa.Text, nullable=False)
    data_classification: Mapped[str] = mapped_column(
        sa.Text, nullable=False, default="internal", server_default="internal"
    )
    metadata_json: Mapped[dict] = mapped_column(JSONBCompat, nullable=False, default=dict)
    embedding: Mapped[list[float] | None] = mapped_column(
        VectorCompat(DEFAULT_EMBEDDING_DIMENSIONS), nullable=True
    )
    embedding_provider: Mapped[str | None] = mapped_column(sa.Text, nullable=True)
    embedding_model: Mapped[str | None] = mapped_column(sa.Text, nullable=True)
    embedding_dimensions: Mapped[int | None] = mapped_column(sa.Integer, nullable=True)
    embedding_status: Mapped[str] = mapped_column(
        sa.Text, nullable=False, default="pending", server_default="pending"
    )
    created_at: Mapped[datetime] = mapped_column(
        sa.DateTime(timezone=True), nullable=False, default=_utc_now, server_default=sa.func.now()
    )
