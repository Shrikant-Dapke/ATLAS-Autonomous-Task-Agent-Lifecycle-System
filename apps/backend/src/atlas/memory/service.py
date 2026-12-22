"""Memory Engine CRUD, approval review lifecycle, expiry sweeper, and GDPR purge."""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from atlas.audit.service import AuditService
from atlas.conversations.models import Conversation, ConversationMessage
from atlas.core.config import Settings
from atlas.core.errors import ConflictError, NotFoundError, ValidationError
from atlas.core.logging import get_logger
from atlas.knowledge.models import DocumentChunk, KnowledgeDocument
from atlas.memory.embedding import (
    CLOUD_BLOCKED_CLASSIFICATIONS,
    EmbeddingService,
    compute_content_hash,
    scrub_memory_text,
)
from atlas.memory.models import Memory, TaskMemoryRetrieval
from atlas.memory.schemas import (
    CreateMemoryRequest,
    MemoryResponse,
    MemorySearchRequest,
    MemorySearchResponse,
    MemoryType,
    PaginatedMemoriesResponse,
    UpdateMemoryRequest,
)
from atlas.providers.registry import ProviderRegistry
from atlas.tools.enums import DataClassification
from atlas.users.models import UserPreference

logger = get_logger(__name__)


@dataclass(frozen=True)
class MemoryMetadata:
    ip_address: str | None = None
    user_agent: str | None = None


def _escape_like(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _clear_embedding_fields(memory: Memory, *, status: str) -> None:
    memory.embedding = None
    memory.embedding_provider = None
    memory.embedding_model = None
    memory.embedding_dimensions = None
    memory.embedding_status = status


def _as_utc(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=UTC)
    return value.astimezone(UTC)


def _validate_future_expiry(expires_at: datetime | None) -> datetime | None:
    normalized = _as_utc(expires_at)
    if normalized is not None and normalized <= datetime.now(UTC):
        raise ValidationError(
            message="expires_at must be in the future.",
            code="VALIDATION_ERROR",
        )
    return normalized


def _to_memory_response(row: Memory) -> MemoryResponse:
    return MemoryResponse(
        id=row.id,
        memory_type=row.memory_type,  # type: ignore[arg-type]
        status=row.status,  # type: ignore[arg-type]
        trust_level=row.trust_level,  # type: ignore[arg-type]
        data_classification=row.data_classification,
        title=row.title,
        content=row.content,
        content_hash=row.content_hash,
        tags=list(row.tags or []),
        metadata=dict(row.metadata_json or {}),
        source_type=row.source_type,  # type: ignore[arg-type]
        source_task_id=row.source_task_id,
        source_conversation_id=row.source_conversation_id,
        source_document_id=row.source_document_id,
        confidence=row.confidence,
        has_embedding=row.embedding is not None,
        embedding_provider=row.embedding_provider,
        embedding_model=row.embedding_model,
        embedding_dimensions=row.embedding_dimensions,
        embedding_status=row.embedding_status,  # type: ignore[arg-type]
        expires_at=row.expires_at,
        reviewed_at=row.reviewed_at,
        created_at=row.created_at,
        updated_at=row.updated_at,
    )


async def _get_user_data_sharing_opt_in(db: AsyncSession, user_id: uuid.UUID) -> bool:
    pref = await db.scalar(sa.select(UserPreference).where(UserPreference.user_id == user_id))
    return bool(pref.data_sharing_opt_in) if pref is not None else False


class MemoryService:
    """Owner-isolated lifecycle management for persistent ATLAS memories."""

    @staticmethod
    async def _get_owned_memory(
        db: AsyncSession,
        *,
        user_id: uuid.UUID,
        memory_id: uuid.UUID,
        for_update: bool = False,
    ) -> Memory:
        stmt = sa.select(Memory).where(Memory.id == memory_id, Memory.user_id == user_id)
        if for_update:
            stmt = stmt.with_for_update().execution_options(populate_existing=True)
        row = await db.scalar(stmt)
        if row is None:
            # F6: identical non-disclosing 404 whether missing or owned by another user.
            raise NotFoundError(message="Memory not found.", code="MEMORY_NOT_FOUND")
        return row

    @staticmethod
    async def _verify_owned_conversation(
        db: AsyncSession,
        *,
        user_id: uuid.UUID,
        conversation_id: uuid.UUID,
    ) -> None:
        exists = await db.scalar(
            sa.select(Conversation.id).where(
                Conversation.id == conversation_id,
                Conversation.user_id == user_id,
            )
        )
        if exists is None:
            raise NotFoundError(message="Conversation not found.", code="CONVERSATION_NOT_FOUND")

    @staticmethod
    async def create_memory(
        db: AsyncSession,
        *,
        user_id: uuid.UUID,
        payload: CreateMemoryRequest,
        settings: Settings,
        provider_registry: ProviderRegistry,
        metadata: MemoryMetadata | None = None,
    ) -> MemoryResponse:
        meta = metadata or MemoryMetadata()
        if payload.source_conversation_id is not None:
            await MemoryService._verify_owned_conversation(
                db, user_id=user_id, conversation_id=payload.source_conversation_id
            )
        expires_at = _validate_future_expiry(payload.expires_at)

        clean_title, title_redacted = (
            scrub_memory_text(payload.title) if payload.title is not None else (None, False)
        )
        clean_content, content_redacted = scrub_memory_text(payload.content)
        content_hash = compute_content_hash(clean_title, clean_content)

        opt_in = await _get_user_data_sharing_opt_in(db, user_id)
        embed_input = f"{clean_title}\n{clean_content}" if clean_title else clean_content
        emb = await EmbeddingService.embed_text(
            embed_input,
            data_classification=payload.data_classification,
            user_data_sharing_opt_in=opt_in,
            settings=settings,
            provider_registry=provider_registry,
        )

        extra_meta = dict(payload.metadata or {})
        if title_redacted or content_redacted:
            extra_meta["secrets_redacted"] = True

        now = datetime.now(UTC)
        row = Memory(
            id=uuid.uuid4(),
            user_id=user_id,
            memory_type=payload.memory_type,
            status="active",
            trust_level="verified",
            data_classification=payload.data_classification.value,
            title=clean_title,
            content=clean_content,
            content_hash=content_hash,
            tags=payload.tags,
            metadata_json=extra_meta,
            source_type="user",
            source_conversation_id=payload.source_conversation_id,
            confidence=1.0,
            embedding=emb.vector,
            embedding_provider=emb.provider,
            embedding_model=emb.model,
            embedding_dimensions=emb.dimensions,
            embedding_status=emb.status,
            expires_at=expires_at,
            reviewed_at=now,
        )
        db.add(row)
        await db.flush()
        await AuditService.record(
            db,
            "memory.created",
            user_id=user_id,
            resource_type="memory",
            resource_id=row.id,
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
            metadata={
                "memory_type": row.memory_type,
                "data_classification": row.data_classification,
                "embedding_status": row.embedding_status,
                "secrets_redacted": bool(title_redacted or content_redacted),
            },
        )
        await db.commit()
        await db.refresh(row)
        return _to_memory_response(row)

    @staticmethod
    async def create_proposed_memory(
        db: AsyncSession,
        *,
        user_id: uuid.UUID,
        memory_type: MemoryType,
        content: str,
        title: str | None = None,
        data_classification: DataClassification = DataClassification.INTERNAL,
        source_type: str = "agent_extraction",
        source_task_id: uuid.UUID | None = None,
        source_conversation_id: uuid.UUID | None = None,
        source_document_id: uuid.UUID | None = None,
        confidence: float = 0.5,
        tags: list[str] | None = None,
        metadata: dict[str, Any] | None = None,
    ) -> Memory:
        """Persist an inferred memory candidate in `proposed` status (never cloud-embedded)."""
        clean_title, title_redacted = (
            scrub_memory_text(title) if title is not None else (None, False)
        )
        clean_content, content_redacted = scrub_memory_text(content)
        extra_meta = dict(metadata or {})
        if title_redacted or content_redacted:
            extra_meta["secrets_redacted"] = True

        row = Memory(
            id=uuid.uuid4(),
            user_id=user_id,
            memory_type=memory_type,
            status="proposed",
            trust_level="inferred",
            data_classification=data_classification.value,
            title=clean_title,
            content=clean_content,
            content_hash=compute_content_hash(clean_title, clean_content),
            tags=list(tags or []),
            metadata_json=extra_meta,
            source_type=source_type,
            source_task_id=source_task_id,
            source_conversation_id=source_conversation_id,
            source_document_id=source_document_id,
            confidence=max(0.0, min(1.0, float(confidence))),
            embedding=None,
            embedding_status="pending",
        )
        db.add(row)
        await db.flush()
        return row

    @staticmethod
    async def list_memories(
        db: AsyncSession,
        *,
        user_id: uuid.UUID,
        memory_type: str | None = None,
        status: str | None = None,
        trust_level: str | None = None,
        data_classification: str | None = None,
        source_task_id: uuid.UUID | None = None,
        source_conversation_id: uuid.UUID | None = None,
        query: str | None = None,
        limit: int = 25,
        offset: int = 0,
    ) -> PaginatedMemoriesResponse:
        filters: list[sa.ColumnElement[bool]] = [Memory.user_id == user_id]
        if memory_type:
            filters.append(Memory.memory_type == memory_type)
        if status:
            filters.append(Memory.status == status)
        if trust_level:
            filters.append(Memory.trust_level == trust_level)
        if data_classification:
            filters.append(Memory.data_classification == data_classification)
        if source_task_id is not None:
            filters.append(Memory.source_task_id == source_task_id)
        if source_conversation_id is not None:
            filters.append(Memory.source_conversation_id == source_conversation_id)
        if query and query.strip():
            pattern = f"%{_escape_like(query.strip())}%"
            filters.append(
                sa.or_(
                    Memory.content.ilike(pattern, escape="\\"),
                    Memory.title.ilike(pattern, escape="\\"),
                )
            )

        total = int(
            await db.scalar(sa.select(sa.func.count(Memory.id)).where(*filters)) or 0
        )
        rows = (
            await db.scalars(
                sa.select(Memory)
                .where(*filters)
                .order_by(Memory.updated_at.desc(), Memory.created_at.desc())
                .limit(limit)
                .offset(offset)
            )
        ).all()
        return PaginatedMemoriesResponse(
            items=[_to_memory_response(r) for r in rows],
            total=total,
            limit=limit,
            offset=offset,
        )

    @staticmethod
    async def get_memory(
        db: AsyncSession,
        *,
        user_id: uuid.UUID,
        memory_id: uuid.UUID,
    ) -> MemoryResponse:
        row = await MemoryService._get_owned_memory(db, user_id=user_id, memory_id=memory_id)
        return _to_memory_response(row)

    @staticmethod
    async def update_memory(
        db: AsyncSession,
        *,
        user_id: uuid.UUID,
        memory_id: uuid.UUID,
        payload: UpdateMemoryRequest,
        settings: Settings,
        provider_registry: ProviderRegistry,
        metadata: MemoryMetadata | None = None,
    ) -> MemoryResponse:
        meta = metadata or MemoryMetadata()
        row = await MemoryService._get_owned_memory(
            db, user_id=user_id, memory_id=memory_id, for_update=True
        )
        if row.status in ("rejected", "expired"):
            raise ConflictError(
                message=f"Memories in status '{row.status}' cannot be modified.",
                code="MEMORY_NOT_EDITABLE",
            )
        if row.status == "proposed" and payload.status == "active":
            raise ConflictError(
                message="Proposed memories must be promoted via POST /memories/{id}/approve.",
                code="INVALID_MEMORY_TRANSITION",
            )

        content_changed = False
        secrets_redacted = False
        if payload.title is not None:
            clean_title, redacted = scrub_memory_text(payload.title)
            secrets_redacted = secrets_redacted or redacted
            if clean_title != row.title:
                row.title = clean_title
                content_changed = True
        if payload.content is not None:
            clean_content, redacted = scrub_memory_text(payload.content)
            secrets_redacted = secrets_redacted or redacted
            if clean_content != row.content:
                row.content = clean_content
                content_changed = True
        if payload.tags is not None:
            row.tags = payload.tags
        if payload.clear_expires_at:
            row.expires_at = None
        elif payload.expires_at is not None:
            row.expires_at = _validate_future_expiry(payload.expires_at)

        classification_changed = False
        if payload.data_classification is not None:
            new_cls = payload.data_classification.value
            if new_cls != row.data_classification:
                row.data_classification = new_cls
                classification_changed = True

        if payload.status is not None and payload.status != row.status:
            row.status = payload.status

        if content_changed:
            row.content_hash = compute_content_hash(row.title, row.content)
        if secrets_redacted:
            meta_copy = dict(row.metadata_json or {})
            meta_copy["secrets_redacted"] = True
            row.metadata_json = meta_copy

        current_cls = DataClassification(row.data_classification)
        # Classification escalation & archive safeguard: purge prior vector immediately.
        if current_cls in CLOUD_BLOCKED_CLASSIFICATIONS or row.status == "archived":
            _clear_embedding_fields(row, status="skipped_policy")
        elif row.status == "active" and (content_changed or classification_changed):
            opt_in = await _get_user_data_sharing_opt_in(db, user_id)
            embed_input = f"{row.title}\n{row.content}" if row.title else row.content
            emb = await EmbeddingService.embed_text(
                embed_input,
                data_classification=current_cls,
                user_data_sharing_opt_in=opt_in,
                settings=settings,
                provider_registry=provider_registry,
            )
            row.embedding = emb.vector
            row.embedding_provider = emb.provider
            row.embedding_model = emb.model
            row.embedding_dimensions = emb.dimensions
            row.embedding_status = emb.status

        row.updated_at = datetime.now(UTC)
        await AuditService.record(
            db,
            "memory.updated",
            user_id=user_id,
            resource_type="memory",
            resource_id=row.id,
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
            metadata={
                "status": row.status,
                "data_classification": row.data_classification,
                "embedding_status": row.embedding_status,
                "classification_changed": classification_changed,
                "content_changed": content_changed,
            },
        )
        await db.commit()
        await db.refresh(row)
        return _to_memory_response(row)

    @staticmethod
    async def approve_memory(
        db: AsyncSession,
        *,
        user_id: uuid.UUID,
        memory_id: uuid.UUID,
        settings: Settings,
        provider_registry: ProviderRegistry,
        metadata: MemoryMetadata | None = None,
    ) -> MemoryResponse:
        meta = metadata or MemoryMetadata()
        row = await MemoryService._get_owned_memory(
            db, user_id=user_id, memory_id=memory_id, for_update=True
        )
        if row.status != "proposed":
            raise ConflictError(
                message=f"Only proposed memories can be approved (current status: '{row.status}').",
                code="INVALID_MEMORY_TRANSITION",
            )
        now = datetime.now(UTC)
        expires_at = _as_utc(row.expires_at)
        if expires_at is not None and expires_at <= now:
            row.status = "expired"
            _clear_embedding_fields(row, status="skipped_policy")
            await db.commit()
            raise ConflictError(
                message="Proposed memory has already expired.",
                code="MEMORY_EXPIRED",
            )

        row.status = "active"
        row.trust_level = "verified"
        row.reviewed_at = now
        row.updated_at = now

        opt_in = await _get_user_data_sharing_opt_in(db, user_id)
        embed_input = f"{row.title}\n{row.content}" if row.title else row.content
        emb = await EmbeddingService.embed_text(
            embed_input,
            data_classification=DataClassification(row.data_classification),
            user_data_sharing_opt_in=opt_in,
            settings=settings,
            provider_registry=provider_registry,
        )
        row.embedding = emb.vector
        row.embedding_provider = emb.provider
        row.embedding_model = emb.model
        row.embedding_dimensions = emb.dimensions
        row.embedding_status = emb.status

        await AuditService.record(
            db,
            "memory.approved",
            user_id=user_id,
            resource_type="memory",
            resource_id=row.id,
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
            metadata={
                "data_classification": row.data_classification,
                "embedding_status": row.embedding_status,
            },
        )
        await db.commit()
        await db.refresh(row)
        return _to_memory_response(row)

    @staticmethod
    async def reject_memory(
        db: AsyncSession,
        *,
        user_id: uuid.UUID,
        memory_id: uuid.UUID,
        metadata: MemoryMetadata | None = None,
    ) -> MemoryResponse:
        meta = metadata or MemoryMetadata()
        row = await MemoryService._get_owned_memory(
            db, user_id=user_id, memory_id=memory_id, for_update=True
        )
        if row.status != "proposed":
            raise ConflictError(
                message=f"Only proposed memories can be rejected (current status: '{row.status}').",
                code="INVALID_MEMORY_TRANSITION",
            )
        now = datetime.now(UTC)
        row.status = "rejected"
        row.reviewed_at = now
        row.updated_at = now
        _clear_embedding_fields(row, status="skipped_policy")

        await AuditService.record(
            db,
            "memory.rejected",
            user_id=user_id,
            resource_type="memory",
            resource_id=row.id,
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
        )
        await db.commit()
        await db.refresh(row)
        return _to_memory_response(row)

    @staticmethod
    async def delete_memory(
        db: AsyncSession,
        *,
        user_id: uuid.UUID,
        memory_id: uuid.UUID,
        metadata: MemoryMetadata | None = None,
    ) -> uuid.UUID:
        meta = metadata or MemoryMetadata()
        row = await MemoryService._get_owned_memory(
            db, user_id=user_id, memory_id=memory_id, for_update=True
        )
        await db.delete(row)
        await AuditService.record(
            db,
            "memory.deleted",
            user_id=user_id,
            resource_type="memory",
            resource_id=memory_id,
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
        )
        await db.commit()
        return memory_id

    @staticmethod
    async def search_memories(
        db: AsyncSession,
        *,
        user_id: uuid.UUID,
        payload: MemorySearchRequest,
        settings: Settings,
        provider_registry: ProviderRegistry,
    ) -> MemorySearchResponse:
        from atlas.memory.retrieval import MemoryRetrievalService

        opt_in = await _get_user_data_sharing_opt_in(db, user_id)
        return await MemoryRetrievalService.search(
            db,
            user_id=user_id,
            query=payload.query,
            settings=settings,
            provider_registry=provider_registry,
            user_data_sharing_opt_in=opt_in,
            memory_types=payload.memory_types,
            data_classifications=payload.data_classifications,
            source_conversation_id=payload.source_conversation_id,
            include_knowledge=payload.include_knowledge,
            limit=payload.limit,
        )

    @staticmethod
    async def expire_stale_memories(db: AsyncSession) -> int:
        """Transition expired active/proposed memories to `expired` and purge vectors."""
        now = datetime.now(UTC)
        rows = (
            await db.scalars(
                sa.select(Memory).where(
                    Memory.status.in_(("active", "proposed")),
                    Memory.expires_at.is_not(None),
                    Memory.expires_at <= now,
                )
            )
        ).all()
        for row in rows:
            row.status = "expired"
            row.updated_at = now
            _clear_embedding_fields(row, status="skipped_policy")
        if rows:
            await db.commit()
        return len(rows)

    @staticmethod
    async def delete_user_m6_rows(
        db: AsyncSession,
        *,
        user_id: uuid.UUID,
    ) -> list[str]:
        """GDPR DB-only delete returning contained knowledge storage keys for post-commit unlink."""
        doc_keys = list(
            (
                await db.scalars(
                    sa.select(KnowledgeDocument.storage_key).where(
                        KnowledgeDocument.user_id == user_id
                    )
                )
            ).all()
        )

        # Delete in child-before-parent order for full SQLite + PostgreSQL safety.
        for model in (
            TaskMemoryRetrieval,
            Memory,
            DocumentChunk,
            KnowledgeDocument,
            ConversationMessage,
            Conversation,
        ):
            await db.execute(sa.delete(model).where(model.user_id == user_id))
        return doc_keys

    @staticmethod
    def unlink_user_knowledge_files(
        *,
        doc_keys: list[str],
        knowledge_dir: str | Path,
    ) -> int:
        """Delete contained knowledge files strictly after DB commit (rollback-safe)."""
        base_dir = Path(knowledge_dir).resolve()
        removed_files = 0
        for key in doc_keys:
            try:
                target = (base_dir / key).resolve()
                if target.is_relative_to(base_dir) and target.is_file():
                    target.unlink()
                    removed_files += 1
            except OSError as exc:
                logger.warning("gdpr_knowledge_file_unlink_failed", error=type(exc).__name__)
        return removed_files

    @staticmethod
    async def purge_user_m6_data(
        db: AsyncSession,
        *,
        user_id: uuid.UUID,
        knowledge_dir: str | Path,
    ) -> int:
        """GDPR helper deleting M6 rows and unlinking files (prefer post-commit split)."""
        doc_keys = await MemoryService.delete_user_m6_rows(db, user_id=user_id)
        return MemoryService.unlink_user_knowledge_files(
            doc_keys=doc_keys,
            knowledge_dir=knowledge_dir,
        )
