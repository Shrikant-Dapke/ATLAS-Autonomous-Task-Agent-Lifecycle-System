"""Knowledge Document ingestion, SHA-256 verified indexing, privacy gate, and safe cleanup."""

from __future__ import annotations

import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from atlas.audit.service import AuditService
from atlas.core.config import Settings
from atlas.core.errors import AtlasError, NotFoundError, ValidationError
from atlas.core.logging import get_logger
from atlas.execution.artifacts import ArtifactStore
from atlas.execution.models import ExecutionArtifact
from atlas.knowledge.chunker import chunk_parsed_document
from atlas.knowledge.models import DocumentChunk, KnowledgeDocument
from atlas.knowledge.parser import parse_document_bytes, resolve_supported_media_type
from atlas.knowledge.schemas import (
    CreateKnowledgeFromArtifactRequest,
    CreateKnowledgeTextRequest,
    DocumentChunkResponse,
    KnowledgeDocumentResponse,
    PaginatedDocumentChunksResponse,
    PaginatedKnowledgeDocumentsResponse,
    UpdateKnowledgeDocumentRequest,
)
from atlas.knowledge.storage import KnowledgeStorage
from atlas.memory.embedding import CLOUD_BLOCKED_CLASSIFICATIONS, EmbeddingService
from atlas.providers.registry import ProviderRegistry
from atlas.tools.enums import DataClassification
from atlas.users.models import UserPreference

logger = get_logger(__name__)

EnqueueKnowledgeIndexFn = Callable[[uuid.UUID], Awaitable[None]]


@dataclass(frozen=True)
class KnowledgeMetadata:
    ip_address: str | None = None
    user_agent: str | None = None


def _escape_like(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _to_doc_response(doc: KnowledgeDocument) -> KnowledgeDocumentResponse:
    return KnowledgeDocumentResponse(
        id=doc.id,
        title=doc.title,
        filename=doc.filename,
        media_type=doc.media_type,
        source_type=doc.source_type,  # type: ignore[arg-type]
        source_artifact_id=doc.source_artifact_id,
        data_classification=doc.data_classification,
        sha256=doc.sha256,
        size_bytes=doc.size_bytes,
        indexing_status=doc.indexing_status,  # type: ignore[arg-type]
        chunk_count=doc.chunk_count,
        error_message=doc.error_message,
        tags=list(doc.tags or []),
        metadata=dict(doc.metadata_json or {}),
        indexed_at=doc.indexed_at,
        created_at=doc.created_at,
        updated_at=doc.updated_at,
    )


def _to_chunk_response(chunk: DocumentChunk) -> DocumentChunkResponse:
    return DocumentChunkResponse(
        id=chunk.id,
        document_id=chunk.document_id,
        chunk_index=chunk.chunk_index,
        content=chunk.content,
        char_count=chunk.char_count,
        sha256=chunk.sha256,
        data_classification=chunk.data_classification,
        metadata=dict(chunk.metadata_json or {}),
        has_embedding=chunk.embedding is not None,
        embedding_provider=chunk.embedding_provider,
        embedding_model=chunk.embedding_model,
        embedding_dimensions=chunk.embedding_dimensions,
        embedding_status=chunk.embedding_status,  # type: ignore[arg-type]
        created_at=chunk.created_at,
    )


async def _get_user_data_sharing_opt_in(db: AsyncSession, user_id: uuid.UUID) -> bool:
    pref = await db.scalar(sa.select(UserPreference).where(UserPreference.user_id == user_id))
    return bool(pref.data_sharing_opt_in) if pref is not None else False


def _sanitize_error_message(exc: Exception) -> str:
    if isinstance(exc, AtlasError):
        return exc.message[:300]
    return "Document indexing failed unexpectedly."


class KnowledgeService:
    """Owner-isolated ingestion, SHA-256 verification, indexing, and lifecycle service."""

    @staticmethod
    async def _get_owned_document(
        db: AsyncSession,
        *,
        user_id: uuid.UUID,
        document_id: uuid.UUID,
        for_update: bool = False,
    ) -> KnowledgeDocument:
        stmt = sa.select(KnowledgeDocument).where(
            KnowledgeDocument.id == document_id,
            KnowledgeDocument.user_id == user_id,
        )
        if for_update:
            stmt = stmt.with_for_update().execution_options(populate_existing=True)
        doc = await db.scalar(stmt)
        if doc is None:
            # F6: identical non-disclosing 404 whether missing or owned by another user.
            raise NotFoundError(
                message="Knowledge document not found.",
                code="KNOWLEDGE_DOCUMENT_NOT_FOUND",
            )
        return doc

    @staticmethod
    async def _persist_and_dispatch(
        db: AsyncSession,
        *,
        user_id: uuid.UUID,
        title: str,
        filename: str,
        media_type: str,
        source_type: str,
        data: bytes,
        data_classification: DataClassification,
        tags: list[str],
        metadata_json: dict[str, Any],
        source_artifact_id: uuid.UUID | None,
        settings: Settings,
        storage: KnowledgeStorage,
        provider_registry: ProviderRegistry,
        enqueue_fn: EnqueueKnowledgeIndexFn | None,
        meta: KnowledgeMetadata,
    ) -> KnowledgeDocumentResponse:
        doc_id = uuid.uuid4()
        stored = storage.write_document_bytes(
            user_id=user_id,
            document_id=doc_id,
            filename=filename,
            data=data,
            max_bytes=settings.knowledge_max_bytes,
        )
        doc = KnowledgeDocument(
            id=doc_id,
            user_id=user_id,
            title=title,
            filename=stored.filename,
            media_type=media_type,
            source_type=source_type,
            source_artifact_id=source_artifact_id,
            data_classification=data_classification.value,
            storage_key=stored.storage_key,
            sha256=stored.sha256,
            size_bytes=stored.size_bytes,
            indexing_status="pending",
            chunk_count=0,
            tags=tags,
            metadata_json=metadata_json,
        )
        try:
            db.add(doc)
            await db.flush()
            await AuditService.record(
                db,
                "knowledge.document_created",
                user_id=user_id,
                resource_type="knowledge_document",
                resource_id=doc.id,
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
                metadata={
                    "source_type": source_type,
                    "media_type": media_type,
                    "size_bytes": stored.size_bytes,
                    "data_classification": data_classification.value,
                },
            )
            await db.commit()
        except Exception:
            await db.rollback()
            # Rollback cleanup for the newly staged file whose DB row did not commit.
            storage.delete_file_best_effort(stored.storage_key)
            raise

        await db.refresh(doc)
        if enqueue_fn is not None:
            try:
                await enqueue_fn(doc.id)
                return _to_doc_response(doc)
            except Exception as exc:
                logger.warning(
                    "knowledge_enqueue_failed_falling_back",
                    document_id=str(doc.id),
                    error=type(exc).__name__,
                )

        if doc.size_bytes <= settings.knowledge_inline_index_max_bytes:
            await KnowledgeService.index_document(
                db,
                document_id=doc.id,
                settings=settings,
                provider_registry=provider_registry,
                storage=storage,
            )
            await db.refresh(doc)
        return _to_doc_response(doc)

    @staticmethod
    async def create_text_document(
        db: AsyncSession,
        *,
        user_id: uuid.UUID,
        payload: CreateKnowledgeTextRequest,
        settings: Settings,
        storage: KnowledgeStorage,
        provider_registry: ProviderRegistry,
        enqueue_fn: EnqueueKnowledgeIndexFn | None = None,
        metadata: KnowledgeMetadata | None = None,
    ) -> KnowledgeDocumentResponse:
        _, media_type = resolve_supported_media_type(payload.filename, payload.media_type)
        if media_type == "application/pdf":
            raise ValidationError(
                message="Use multipart upload for PDF documents.",
                code="UNSUPPORTED_DOCUMENT_TYPE",
            )
        raw_bytes = payload.content.encode("utf-8")
        if len(payload.content) > settings.knowledge_max_text_chars:
            raise ValidationError(
                message=(
                    f"Document text exceeds limit of {settings.knowledge_max_text_chars} "
                    "characters."
                ),
                code="DOCUMENT_TEXT_LIMIT_EXCEEDED",
            )
        return await KnowledgeService._persist_and_dispatch(
            db,
            user_id=user_id,
            title=payload.title,
            filename=payload.filename,
            media_type=media_type,
            source_type="text",
            data=raw_bytes,
            data_classification=payload.data_classification,
            tags=payload.tags,
            metadata_json=dict(payload.metadata or {}),
            source_artifact_id=None,
            settings=settings,
            storage=storage,
            provider_registry=provider_registry,
            enqueue_fn=enqueue_fn,
            meta=metadata or KnowledgeMetadata(),
        )

    @staticmethod
    async def upload_document(
        db: AsyncSession,
        *,
        user_id: uuid.UUID,
        filename: str,
        declared_media_type: str | None,
        data: bytes,
        title: str | None,
        data_classification: DataClassification,
        tags: list[str],
        settings: Settings,
        storage: KnowledgeStorage,
        provider_registry: ProviderRegistry,
        enqueue_fn: EnqueueKnowledgeIndexFn | None = None,
        metadata: KnowledgeMetadata | None = None,
    ) -> KnowledgeDocumentResponse:
        if len(data) == 0:
            raise ValidationError(message="Uploaded document is empty.", code="EMPTY_DOCUMENT")
        if len(data) > settings.knowledge_max_bytes:
            raise AtlasError(
                code="DOCUMENT_TOO_LARGE",
                message=(
                    f"Document exceeds maximum allowed size of {settings.knowledge_max_bytes} "
                    "bytes."
                ),
                status_code=413,
                details={"max_bytes": settings.knowledge_max_bytes},
            )
        _, media_type = resolve_supported_media_type(filename, declared_media_type)
        # Fast-reject spoofed PDFs before persisting bytes to disk.
        if media_type == "application/pdf" and not data.startswith(b"%PDF-"):
            raise ValidationError(
                message="File header does not match a valid PDF document.",
                code="INVALID_PDF_HEADER",
            )
        clean_title = (title or "").strip()[:200]
        if not clean_title:
            base = filename.replace("\\", "/").rsplit("/", 1)[-1].strip()
            clean_title = base[:200] or "Untitled Document"

        return await KnowledgeService._persist_and_dispatch(
            db,
            user_id=user_id,
            title=clean_title,
            filename=filename,
            media_type=media_type,
            source_type="upload",
            data=data,
            data_classification=data_classification,
            tags=tags,
            metadata_json={},
            source_artifact_id=None,
            settings=settings,
            storage=storage,
            provider_registry=provider_registry,
            enqueue_fn=enqueue_fn,
            meta=metadata or KnowledgeMetadata(),
        )

    @staticmethod
    async def ingest_from_artifact(
        db: AsyncSession,
        *,
        user_id: uuid.UUID,
        artifact_id: uuid.UUID,
        payload: CreateKnowledgeFromArtifactRequest,
        settings: Settings,
        storage: KnowledgeStorage,
        artifact_store: ArtifactStore,
        provider_registry: ProviderRegistry,
        enqueue_fn: EnqueueKnowledgeIndexFn | None = None,
        metadata: KnowledgeMetadata | None = None,
    ) -> KnowledgeDocumentResponse:
        artifact = await db.scalar(
            sa.select(ExecutionArtifact).where(
                ExecutionArtifact.id == artifact_id,
                ExecutionArtifact.user_id == user_id,
            )
        )
        if artifact is None:
            raise NotFoundError(
                message="Execution artifact not found.",
                code="ARTIFACT_NOT_FOUND",
            )
        _, media_type = resolve_supported_media_type(artifact.filename, artifact.media_type)
        raw_bytes = artifact_store.read_artifact_bytes(artifact)
        clean_title = payload.title or artifact.filename[:200]

        return await KnowledgeService._persist_and_dispatch(
            db,
            user_id=user_id,
            title=clean_title,
            filename=artifact.filename,
            media_type=media_type,
            source_type="execution_artifact",
            data=raw_bytes,
            data_classification=payload.data_classification,
            tags=payload.tags,
            metadata_json={"source_execution_id": str(artifact.execution_id)},
            source_artifact_id=artifact.id,
            settings=settings,
            storage=storage,
            provider_registry=provider_registry,
            enqueue_fn=enqueue_fn,
            meta=metadata or KnowledgeMetadata(),
        )

    @staticmethod
    async def index_document(
        db: AsyncSession,
        *,
        document_id: uuid.UUID,
        settings: Settings,
        provider_registry: ProviderRegistry,
        storage: KnowledgeStorage,
    ) -> KnowledgeDocument | None:
        """Verify SHA-256, parse, chunk, and privacy-gated embed a stored document."""
        doc = await db.scalar(
            sa.select(KnowledgeDocument)
            .where(KnowledgeDocument.id == document_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if doc is None:
            return None

        doc.indexing_status = "indexing"
        doc.error_message = None
        doc.updated_at = datetime.now(UTC)
        await db.commit()

        user_id = doc.user_id
        doc_cls = DataClassification(doc.data_classification)
        storage_key = doc.storage_key
        expected_sha = doc.sha256
        filename = doc.filename
        media_type = doc.media_type

        try:
            # Verify SHA-256 integrity strictly BEFORE parsing untrusted content.
            raw_bytes = storage.read_verified_bytes(storage_key, expected_sha256=expected_sha)
            parsed = await parse_document_bytes(
                raw_bytes,
                filename=filename,
                declared_media_type=media_type,
                max_pdf_pages=settings.knowledge_max_pdf_pages,
                max_text_chars=settings.knowledge_max_text_chars,
            )
            drafts = chunk_parsed_document(
                parsed,
                chunk_size=settings.knowledge_chunk_size_chars,
                chunk_overlap=settings.knowledge_chunk_overlap_chars,
                max_chunks=settings.knowledge_max_chunks_per_doc,
            )
            opt_in = await _get_user_data_sharing_opt_in(db, user_id)

            new_chunks: list[DocumentChunk] = []
            ready_vectors = 0
            for draft in drafts:
                emb = await EmbeddingService.embed_text(
                    draft.content,
                    data_classification=doc_cls,
                    user_data_sharing_opt_in=opt_in,
                    settings=settings,
                    provider_registry=provider_registry,
                )
                if emb.status == "ready" and emb.vector is not None:
                    ready_vectors += 1
                new_chunks.append(
                    DocumentChunk(
                        id=uuid.uuid4(),
                        document_id=document_id,
                        user_id=user_id,
                        chunk_index=draft.chunk_index,
                        content=draft.content,
                        char_count=draft.char_count,
                        sha256=draft.sha256,
                        data_classification=doc_cls.value,
                        metadata_json=draft.metadata,
                        embedding=emb.vector,
                        embedding_provider=emb.provider,
                        embedding_model=emb.model,
                        embedding_dimensions=emb.dimensions,
                        embedding_status=emb.status,
                    )
                )

            doc = await db.scalar(
                sa.select(KnowledgeDocument)
                .where(KnowledgeDocument.id == document_id)
                .with_for_update()
                .execution_options(populate_existing=True)
            )
            if doc is None:
                return None

            await db.execute(
                sa.delete(DocumentChunk).where(DocumentChunk.document_id == document_id)
            )
            db.add_all(new_chunks)
            now = datetime.now(UTC)
            doc.chunk_count = len(new_chunks)
            doc.indexing_status = (
                "ready" if ready_vectors == len(new_chunks) else "ready_lexical_only"
            )
            doc.error_message = None
            doc.indexed_at = now
            doc.updated_at = now
            meta_copy = dict(doc.metadata_json or {})
            meta_copy["page_count"] = parsed.page_count
            meta_copy["char_count"] = parsed.char_count
            doc.metadata_json = meta_copy

            await AuditService.record(
                db,
                "knowledge.document_indexed",
                user_id=user_id,
                resource_type="knowledge_document",
                resource_id=document_id,
                metadata={
                    "indexing_status": doc.indexing_status,
                    "chunk_count": doc.chunk_count,
                    "embedded_chunks": ready_vectors,
                },
            )
            await db.commit()
            await db.refresh(doc)
            return doc
        except Exception as exc:
            await db.rollback()
            safe_error = _sanitize_error_message(exc)
            logger.warning(
                "knowledge_document_index_failed",
                document_id=str(document_id),
                error=type(exc).__name__,
            )
            failed_doc = await db.scalar(
                sa.select(KnowledgeDocument)
                .where(KnowledgeDocument.id == document_id)
                .with_for_update()
                .execution_options(populate_existing=True)
            )
            if failed_doc is None:
                return None
            failed_doc.indexing_status = "failed"
            failed_doc.error_message = safe_error
            failed_doc.updated_at = datetime.now(UTC)
            await AuditService.record(
                db,
                "knowledge.document_index_failed",
                user_id=failed_doc.user_id,
                resource_type="knowledge_document",
                resource_id=document_id,
                metadata={"error": safe_error},
            )
            await db.commit()
            await db.refresh(failed_doc)
            return failed_doc

    @staticmethod
    async def list_documents(
        db: AsyncSession,
        *,
        user_id: uuid.UUID,
        indexing_status: str | None = None,
        data_classification: str | None = None,
        query: str | None = None,
        limit: int = 25,
        offset: int = 0,
    ) -> PaginatedKnowledgeDocumentsResponse:
        filters: list[sa.ColumnElement[bool]] = [KnowledgeDocument.user_id == user_id]
        if indexing_status:
            filters.append(KnowledgeDocument.indexing_status == indexing_status)
        if data_classification:
            filters.append(KnowledgeDocument.data_classification == data_classification)
        if query and query.strip():
            pattern = f"%{_escape_like(query.strip())}%"
            filters.append(
                sa.or_(
                    KnowledgeDocument.title.ilike(pattern, escape="\\"),
                    KnowledgeDocument.filename.ilike(pattern, escape="\\"),
                )
            )
        total = int(
            await db.scalar(sa.select(sa.func.count(KnowledgeDocument.id)).where(*filters)) or 0
        )
        rows = (
            await db.scalars(
                sa.select(KnowledgeDocument)
                .where(*filters)
                .order_by(KnowledgeDocument.created_at.desc())
                .limit(limit)
                .offset(offset)
            )
        ).all()
        return PaginatedKnowledgeDocumentsResponse(
            items=[_to_doc_response(r) for r in rows],
            total=total,
            limit=limit,
            offset=offset,
        )

    @staticmethod
    async def get_document(
        db: AsyncSession,
        *,
        user_id: uuid.UUID,
        document_id: uuid.UUID,
    ) -> KnowledgeDocumentResponse:
        doc = await KnowledgeService._get_owned_document(
            db, user_id=user_id, document_id=document_id
        )
        return _to_doc_response(doc)

    @staticmethod
    async def list_chunks(
        db: AsyncSession,
        *,
        user_id: uuid.UUID,
        document_id: uuid.UUID,
        limit: int = 50,
        offset: int = 0,
    ) -> PaginatedDocumentChunksResponse:
        await KnowledgeService._get_owned_document(db, user_id=user_id, document_id=document_id)
        filters = [
            DocumentChunk.document_id == document_id,
            DocumentChunk.user_id == user_id,
        ]
        total = int(
            await db.scalar(sa.select(sa.func.count(DocumentChunk.id)).where(*filters)) or 0
        )
        rows = (
            await db.scalars(
                sa.select(DocumentChunk)
                .where(*filters)
                .order_by(DocumentChunk.chunk_index.asc())
                .limit(limit)
                .offset(offset)
            )
        ).all()
        return PaginatedDocumentChunksResponse(
            items=[_to_chunk_response(r) for r in rows],
            total=total,
            limit=limit,
            offset=offset,
        )

    @staticmethod
    async def update_document(
        db: AsyncSession,
        *,
        user_id: uuid.UUID,
        document_id: uuid.UUID,
        payload: UpdateKnowledgeDocumentRequest,
        metadata: KnowledgeMetadata | None = None,
    ) -> KnowledgeDocumentResponse:
        meta = metadata or KnowledgeMetadata()
        doc = await KnowledgeService._get_owned_document(
            db, user_id=user_id, document_id=document_id, for_update=True
        )
        if payload.title is not None:
            doc.title = payload.title
        if payload.tags is not None:
            doc.tags = payload.tags

        classification_changed = False
        purged_vectors = False
        if payload.data_classification is not None:
            new_cls = payload.data_classification
            if new_cls.value != doc.data_classification:
                doc.data_classification = new_cls.value
                classification_changed = True
                if new_cls in CLOUD_BLOCKED_CLASSIFICATIONS:
                    # Escalation safeguard: immediately clear all chunk vectors in the same TX.
                    await db.execute(
                        sa.update(DocumentChunk)
                        .where(
                            DocumentChunk.document_id == doc.id,
                            DocumentChunk.user_id == user_id,
                        )
                        .values(
                            data_classification=new_cls.value,
                            embedding=None,
                            embedding_provider=None,
                            embedding_model=None,
                            embedding_dimensions=None,
                            embedding_status="skipped_policy",
                        )
                    )
                    if doc.indexing_status == "ready":
                        doc.indexing_status = "ready_lexical_only"
                    purged_vectors = True
                else:
                    await db.execute(
                        sa.update(DocumentChunk)
                        .where(
                            DocumentChunk.document_id == doc.id,
                            DocumentChunk.user_id == user_id,
                        )
                        .values(data_classification=new_cls.value)
                    )

        doc.updated_at = datetime.now(UTC)
        await AuditService.record(
            db,
            "knowledge.document_updated",
            user_id=user_id,
            resource_type="knowledge_document",
            resource_id=doc.id,
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
            metadata={
                "classification_changed": classification_changed,
                "data_classification": doc.data_classification,
                "purged_vectors": purged_vectors,
            },
        )
        await db.commit()
        await db.refresh(doc)
        return _to_doc_response(doc)

    @staticmethod
    async def reindex_document(
        db: AsyncSession,
        *,
        user_id: uuid.UUID,
        document_id: uuid.UUID,
        settings: Settings,
        storage: KnowledgeStorage,
        provider_registry: ProviderRegistry,
        enqueue_fn: EnqueueKnowledgeIndexFn | None = None,
        metadata: KnowledgeMetadata | None = None,
    ) -> KnowledgeDocumentResponse:
        meta = metadata or KnowledgeMetadata()
        doc = await KnowledgeService._get_owned_document(
            db, user_id=user_id, document_id=document_id, for_update=True
        )
        doc.indexing_status = "pending"
        doc.error_message = None
        doc.updated_at = datetime.now(UTC)
        await AuditService.record(
            db,
            "knowledge.document_reindexed",
            user_id=user_id,
            resource_type="knowledge_document",
            resource_id=doc.id,
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
        )
        await db.commit()
        await db.refresh(doc)

        if enqueue_fn is not None:
            try:
                await enqueue_fn(doc.id)
                return _to_doc_response(doc)
            except Exception as exc:
                logger.warning(
                    "knowledge_reindex_enqueue_failed_falling_back",
                    document_id=str(doc.id),
                    error=type(exc).__name__,
                )

        if doc.size_bytes <= settings.knowledge_inline_index_max_bytes:
            await KnowledgeService.index_document(
                db,
                document_id=doc.id,
                settings=settings,
                provider_registry=provider_registry,
                storage=storage,
            )
            await db.refresh(doc)
        return _to_doc_response(doc)

    @staticmethod
    async def delete_document(
        db: AsyncSession,
        *,
        user_id: uuid.UUID,
        document_id: uuid.UUID,
        storage: KnowledgeStorage,
        metadata: KnowledgeMetadata | None = None,
    ) -> uuid.UUID:
        """Delete DB rows first and unlink disk file strictly AFTER commit (rollback-safe)."""
        meta = metadata or KnowledgeMetadata()
        doc = await KnowledgeService._get_owned_document(
            db, user_id=user_id, document_id=document_id, for_update=True
        )
        storage_key = doc.storage_key
        await db.delete(doc)
        await AuditService.record(
            db,
            "knowledge.document_deleted",
            user_id=user_id,
            resource_type="knowledge_document",
            resource_id=document_id,
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
        )
        await db.commit()
        # Post-commit filesystem cleanup so a rolled-back DB transaction never loses file data.
        storage.delete_file_best_effort(storage_key)
        return document_id
