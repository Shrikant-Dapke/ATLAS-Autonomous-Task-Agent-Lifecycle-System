"""Milestone 6 Memory, Knowledge Documents, Conversations, and pgvector indexes.

Revision ID: 0005_m6_memory_knowledge
Revises: 0004_intelligence_planning
Create Date: 2026-12-21 20:50:00.000000
"""

import uuid
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from pgvector.sqlalchemy import Vector as PgVector
from sqlalchemy.dialects import postgresql

revision: str = "0005_m6_memory_knowledge"
down_revision: str | Sequence[str] | None = "0004_intelligence_planning"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

DEFAULT_EMBEDDING_DIMENSIONS = 768
JSONBCompat = sa.JSON().with_variant(postgresql.JSONB(astext_type=sa.Text()), "postgresql")

_M6_PERMISSIONS: list[tuple[str, str, str, str]] = [
    ("memories:read:own", "List, inspect, and search own memories", "memories", "read"),
    (
        "memories:write:own",
        "Create, update, approve, reject, and extract own memories",
        "memories",
        "write",
    ),
    ("memories:delete:own", "Delete or archive own memories", "memories", "delete"),
    (
        "knowledge:read:own",
        "List, inspect, and search own knowledge documents and chunks",
        "knowledge",
        "read",
    ),
    (
        "knowledge:write:own",
        "Upload, ingest, and re-index own knowledge documents",
        "knowledge",
        "write",
    ),
    (
        "knowledge:delete:own",
        "Delete own knowledge documents and stored files",
        "knowledge",
        "delete",
    ),
    (
        "conversations:read:own",
        "List and read own conversations and messages",
        "conversations",
        "read",
    ),
    (
        "conversations:write:own",
        "Create, update, append messages to, and delete own conversations",
        "conversations",
        "write",
    ),
]

_M6_PERM_CODES = [code for code, _, _, _ in _M6_PERMISSIONS]
_M6_ROLES = ["USER", "ADMIN", "SUPER_ADMIN"]


def _role_uuid(name: str) -> uuid.UUID:
    return uuid.uuid5(uuid.NAMESPACE_DNS, f"atlas:role:{name}")


def _perm_uuid(code: str) -> uuid.UUID:
    return uuid.uuid5(uuid.NAMESPACE_DNS, f"atlas:perm:{code}")


def _embedding_column_type(is_pg: bool) -> sa.types.TypeEngine[object]:
    if is_pg:
        return PgVector(DEFAULT_EMBEDDING_DIMENSIONS)  # type: ignore[return-value]
    return sa.JSON()  # type: ignore[return-value]


def upgrade() -> None:
    bind = op.get_bind()
    is_pg = bind.dialect.name == "postgresql"

    if is_pg:
        op.execute("CREATE EXTENSION IF NOT EXISTS vector")

    # 1. conversations
    op.create_table(
        "conversations",
        sa.Column("id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("user_id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("title", sa.Text(), nullable=False),
        sa.Column("status", sa.Text(), server_default="active", nullable=False),
        sa.Column("data_classification", sa.Text(), server_default="internal", nullable=False),
        sa.Column("metadata_json", JSONBCompat, nullable=False),
        sa.Column("last_message_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.CheckConstraint(
            "status IN ('active', 'archived')",
            name="ck_conversations_status_valid",
        ),
        sa.CheckConstraint(
            "data_classification IN ('public', 'internal', 'confidential', 'local_private')",
            name="ck_conversations_classification_valid",
        ),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "idx_conversations_user_updated", "conversations", ["user_id", "updated_at"], unique=False
    )
    op.create_index(
        "idx_conversations_user_status", "conversations", ["user_id", "status"], unique=False
    )

    # 2. conversation_messages
    op.create_table(
        "conversation_messages",
        sa.Column("id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("conversation_id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("user_id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("sequence", sa.BigInteger(), nullable=False),
        sa.Column("role", sa.Text(), nullable=False),
        sa.Column("content", sa.Text(), nullable=False),
        sa.Column("linked_task_id", sa.Uuid(as_uuid=True), nullable=True),
        sa.Column("metadata_json", JSONBCompat, nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.CheckConstraint("sequence >= 1", name="ck_conversation_messages_seq_positive"),
        sa.CheckConstraint(
            "role IN ('user', 'assistant', 'system')",
            name="ck_conversation_messages_role_valid",
        ),
        sa.ForeignKeyConstraint(["conversation_id"], ["conversations.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["linked_task_id"], ["tasks.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("conversation_id", "sequence", name="uq_conversation_messages_seq"),
    )
    op.create_index(
        "idx_conversation_messages_user_id",
        "conversation_messages",
        ["user_id"],
        unique=False,
    )
    op.create_index(
        "idx_conversation_messages_linked_task",
        "conversation_messages",
        ["linked_task_id"],
        unique=False,
    )

    # 3. knowledge_documents
    op.create_table(
        "knowledge_documents",
        sa.Column("id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("user_id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("title", sa.Text(), nullable=False),
        sa.Column("filename", sa.Text(), nullable=False),
        sa.Column("media_type", sa.Text(), nullable=False),
        sa.Column("source_type", sa.Text(), nullable=False),
        sa.Column("source_artifact_id", sa.Uuid(as_uuid=True), nullable=True),
        sa.Column("data_classification", sa.Text(), server_default="internal", nullable=False),
        sa.Column("storage_key", sa.Text(), nullable=False),
        sa.Column("sha256", sa.Text(), nullable=False),
        sa.Column("size_bytes", sa.BigInteger(), nullable=False),
        sa.Column("indexing_status", sa.Text(), server_default="pending", nullable=False),
        sa.Column("chunk_count", sa.Integer(), server_default="0", nullable=False),
        sa.Column("error_message", sa.Text(), nullable=True),
        sa.Column("tags", JSONBCompat, nullable=False),
        sa.Column("metadata_json", JSONBCompat, nullable=False),
        sa.Column("indexed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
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
        sa.ForeignKeyConstraint(
            ["source_artifact_id"], ["execution_artifacts.id"], ondelete="SET NULL"
        ),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "idx_knowledge_documents_user_status",
        "knowledge_documents",
        ["user_id", "indexing_status"],
        unique=False,
    )
    op.create_index(
        "idx_knowledge_documents_user_created",
        "knowledge_documents",
        ["user_id", "created_at"],
        unique=False,
    )

    # 4. document_chunks
    op.create_table(
        "document_chunks",
        sa.Column("id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("document_id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("user_id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("chunk_index", sa.Integer(), nullable=False),
        sa.Column("content", sa.Text(), nullable=False),
        sa.Column("char_count", sa.Integer(), nullable=False),
        sa.Column("sha256", sa.Text(), nullable=False),
        sa.Column("data_classification", sa.Text(), server_default="internal", nullable=False),
        sa.Column("metadata_json", JSONBCompat, nullable=False),
        sa.Column("embedding", _embedding_column_type(is_pg), nullable=True),
        sa.Column("embedding_provider", sa.Text(), nullable=True),
        sa.Column("embedding_model", sa.Text(), nullable=True),
        sa.Column("embedding_dimensions", sa.Integer(), nullable=True),
        sa.Column("embedding_status", sa.Text(), server_default="pending", nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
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
        sa.ForeignKeyConstraint(["document_id"], ["knowledge_documents.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("document_id", "chunk_index", name="uq_document_chunks_doc_index"),
    )
    op.create_index(
        "idx_document_chunks_user_doc",
        "document_chunks",
        ["user_id", "document_id"],
        unique=False,
    )
    op.create_index(
        "idx_document_chunks_user_class",
        "document_chunks",
        ["user_id", "data_classification"],
        unique=False,
    )

    # 5. memories
    op.create_table(
        "memories",
        sa.Column("id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("user_id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("memory_type", sa.Text(), nullable=False),
        sa.Column("status", sa.Text(), server_default="active", nullable=False),
        sa.Column("trust_level", sa.Text(), nullable=False),
        sa.Column("data_classification", sa.Text(), server_default="internal", nullable=False),
        sa.Column("title", sa.Text(), nullable=True),
        sa.Column("content", sa.Text(), nullable=False),
        sa.Column("content_hash", sa.Text(), nullable=False),
        sa.Column("tags", JSONBCompat, nullable=False),
        sa.Column("metadata_json", JSONBCompat, nullable=False),
        sa.Column("source_type", sa.Text(), nullable=False),
        sa.Column("source_task_id", sa.Uuid(as_uuid=True), nullable=True),
        sa.Column("source_conversation_id", sa.Uuid(as_uuid=True), nullable=True),
        sa.Column("source_document_id", sa.Uuid(as_uuid=True), nullable=True),
        sa.Column("confidence", sa.Float(), server_default="1.0", nullable=False),
        sa.Column("embedding", _embedding_column_type(is_pg), nullable=True),
        sa.Column("embedding_provider", sa.Text(), nullable=True),
        sa.Column("embedding_model", sa.Text(), nullable=True),
        sa.Column("embedding_dimensions", sa.Integer(), nullable=True),
        sa.Column("embedding_status", sa.Text(), server_default="pending", nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("reviewed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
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
        sa.ForeignKeyConstraint(
            ["source_conversation_id"], ["conversations.id"], ondelete="SET NULL"
        ),
        sa.ForeignKeyConstraint(
            ["source_document_id"], ["knowledge_documents.id"], ondelete="SET NULL"
        ),
        sa.ForeignKeyConstraint(["source_task_id"], ["tasks.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "idx_memories_user_status_type",
        "memories",
        ["user_id", "status", "memory_type"],
        unique=False,
    )
    op.create_index(
        "idx_memories_user_source_task",
        "memories",
        ["user_id", "source_task_id"],
        unique=False,
    )
    op.create_index(
        "idx_memories_user_source_conv",
        "memories",
        ["user_id", "source_conversation_id"],
        unique=False,
    )
    op.create_index(
        "uq_memories_task_episodic",
        "memories",
        ["user_id", "source_task_id", "memory_type"],
        unique=True,
        postgresql_where=sa.text(
            "source_task_id IS NOT NULL AND memory_type = 'episodic' AND source_type = 'task'"
        ),
        sqlite_where=sa.text(
            "source_task_id IS NOT NULL AND memory_type = 'episodic' AND source_type = 'task'"
        ),
    )

    # 6. task_memory_retrievals
    op.create_table(
        "task_memory_retrievals",
        sa.Column("id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("task_id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("plan_id", sa.Uuid(as_uuid=True), nullable=True),
        sa.Column("user_id", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("source_kind", sa.Text(), nullable=False),
        sa.Column("memory_id", sa.Uuid(as_uuid=True), nullable=True),
        sa.Column("document_id", sa.Uuid(as_uuid=True), nullable=True),
        sa.Column("chunk_id", sa.Uuid(as_uuid=True), nullable=True),
        sa.Column("retrieval_mode", sa.Text(), nullable=False),
        sa.Column("score", sa.Float(), nullable=False),
        sa.Column("excerpt", sa.Text(), nullable=False),
        sa.Column("metadata_json", JSONBCompat, nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.CheckConstraint(
            "source_kind IN ('memory', 'knowledge_chunk')",
            name="ck_task_memory_retrievals_source_kind_valid",
        ),
        sa.CheckConstraint(
            "retrieval_mode IN ('hybrid', 'lexical_only')",
            name="ck_task_memory_retrievals_mode_valid",
        ),
        sa.ForeignKeyConstraint(["chunk_id"], ["document_chunks.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["document_id"], ["knowledge_documents.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["memory_id"], ["memories.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["plan_id"], ["task_plans.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["task_id"], ["tasks.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "idx_task_memory_retrievals_task_plan",
        "task_memory_retrievals",
        ["task_id", "plan_id"],
        unique=False,
    )
    op.create_index(
        "idx_task_memory_retrievals_user_id",
        "task_memory_retrievals",
        ["user_id"],
        unique=False,
    )

    # PostgreSQL-only full-text generated columns, GIN, and partial HNSW vector indexes.
    if is_pg:
        op.execute(
            "ALTER TABLE memories "
            "ADD COLUMN search_tsv tsvector GENERATED ALWAYS AS "
            "(to_tsvector('english', coalesce(title, '') || ' ' || content)) STORED"
        )
        op.execute(
            "ALTER TABLE document_chunks "
            "ADD COLUMN search_tsv tsvector GENERATED ALWAYS AS "
            "(to_tsvector('english', content)) STORED"
        )
        op.execute(
            "CREATE INDEX idx_memories_search_tsv ON memories USING gin (search_tsv)"
        )
        op.execute(
            "CREATE INDEX idx_document_chunks_search_tsv "
            "ON document_chunks USING gin (search_tsv)"
        )
        op.execute(
            "CREATE INDEX idx_memories_embedding_hnsw "
            "ON memories USING hnsw (embedding vector_cosine_ops) "
            "WHERE embedding IS NOT NULL AND status = 'active'"
        )
        op.execute(
            "CREATE INDEX idx_document_chunks_embedding_hnsw "
            "ON document_chunks USING hnsw (embedding vector_cosine_ops) "
            "WHERE embedding IS NOT NULL"
        )

    # Nullify any pre-existing dangling tasks.conversation_id UUIDs before adding FK.
    op.execute(
        "UPDATE tasks SET conversation_id = NULL "
        "WHERE conversation_id IS NOT NULL "
        "AND conversation_id NOT IN (SELECT id FROM conversations)"
    )
    with op.batch_alter_table("tasks") as batch_op:
        batch_op.create_foreign_key(
            "fk_tasks_conversation_id",
            "conversations",
            ["conversation_id"],
            ["id"],
            ondelete="SET NULL",
        )

    # Seed M6 own-scope RBAC permissions (no :any reads for personal memories/knowledge).
    perms_table = sa.table(
        "permissions",
        sa.column("id", sa.Uuid(as_uuid=True)),
        sa.column("code", sa.Text()),
        sa.column("description", sa.Text()),
        sa.column("resource", sa.Text()),
        sa.column("action", sa.Text()),
    )
    op.bulk_insert(
        perms_table,
        [
            {
                "id": _perm_uuid(code),
                "code": code,
                "description": desc,
                "resource": resource,
                "action": action,
            }
            for code, desc, resource, action in _M6_PERMISSIONS
        ],
    )

    rp_table = sa.table(
        "role_permissions",
        sa.column("role_id", sa.Uuid(as_uuid=True)),
        sa.column("permission_id", sa.Uuid(as_uuid=True)),
    )
    op.bulk_insert(
        rp_table,
        [
            {"role_id": _role_uuid(role_name), "permission_id": _perm_uuid(perm_code)}
            for role_name in _M6_ROLES
            for perm_code in _M6_PERM_CODES
        ],
    )


def downgrade() -> None:
    bind = op.get_bind()
    is_pg = bind.dialect.name == "postgresql"

    perm_ids = [_perm_uuid(code) for code in _M6_PERM_CODES]
    rp_table = sa.table("role_permissions", sa.column("permission_id", sa.Uuid(as_uuid=True)))
    perms_table = sa.table("permissions", sa.column("code", sa.Text()))
    bind.execute(sa.delete(rp_table).where(rp_table.c.permission_id.in_(perm_ids)))
    bind.execute(sa.delete(perms_table).where(perms_table.c.code.in_(_M6_PERM_CODES)))

    with op.batch_alter_table("tasks") as batch_op:
        batch_op.drop_constraint("fk_tasks_conversation_id", type_="foreignkey")

    if is_pg:
        op.execute("DROP INDEX IF EXISTS idx_document_chunks_embedding_hnsw")
        op.execute("DROP INDEX IF EXISTS idx_memories_embedding_hnsw")
        op.execute("DROP INDEX IF EXISTS idx_document_chunks_search_tsv")
        op.execute("DROP INDEX IF EXISTS idx_memories_search_tsv")

    op.drop_index("idx_task_memory_retrievals_user_id", table_name="task_memory_retrievals")
    op.drop_index("idx_task_memory_retrievals_task_plan", table_name="task_memory_retrievals")
    op.drop_table("task_memory_retrievals")

    op.drop_index("uq_memories_task_episodic", table_name="memories")
    op.drop_index("idx_memories_user_source_conv", table_name="memories")
    op.drop_index("idx_memories_user_source_task", table_name="memories")
    op.drop_index("idx_memories_user_status_type", table_name="memories")
    op.drop_table("memories")

    op.drop_index("idx_document_chunks_user_class", table_name="document_chunks")
    op.drop_index("idx_document_chunks_user_doc", table_name="document_chunks")
    op.drop_table("document_chunks")

    op.drop_index("idx_knowledge_documents_user_created", table_name="knowledge_documents")
    op.drop_index("idx_knowledge_documents_user_status", table_name="knowledge_documents")
    op.drop_table("knowledge_documents")

    op.drop_index("idx_conversation_messages_linked_task", table_name="conversation_messages")
    op.drop_index("idx_conversation_messages_user_id", table_name="conversation_messages")
    op.drop_table("conversation_messages")

    op.drop_index("idx_conversations_user_status", table_name="conversations")
    op.drop_index("idx_conversations_user_updated", table_name="conversations")
    op.drop_table("conversations")
