"""Dialect-aware hybrid pgvector + PostgreSQL FTS retrieval using Reciprocal Rank Fusion."""

from __future__ import annotations

import math
import re
import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime

import sqlalchemy as sa
from pgvector.sqlalchemy import Vector as PgVector
from sqlalchemy.ext.asyncio import AsyncSession

from atlas.core.config import Settings
from atlas.knowledge.models import DocumentChunk, KnowledgeDocument
from atlas.memory.embedding import EmbeddingService
from atlas.memory.models import Memory
from atlas.memory.schemas import MemorySearchHit, MemorySearchResponse, MemoryType
from atlas.providers.registry import ProviderRegistry
from atlas.tools.enums import DataClassification

RRF_K = 60.0
_CANDIDATE_MULTIPLIER = 4
_MIN_CANDIDATES = 25
_TOKEN_RE = re.compile(r"[a-z0-9_]+")
_READY_DOC_STATUSES = ("ready", "ready_lexical_only")


def _escape_like(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _truncate_excerpt(text: str, max_chars: int) -> str:
    clean = " ".join(text.split())
    if len(clean) <= max_chars:
        return clean
    return clean[: max(0, max_chars - 3)].rstrip() + "..."


def _cosine_similarity(a: Sequence[float], b: Sequence[float]) -> float:
    if len(a) != len(b) or not a:
        return 0.0
    dot = sum(x * y for x, y in zip(a, b, strict=True))
    norm_a = math.sqrt(sum(x * x for x in a))
    norm_b = math.sqrt(sum(y * y for y in b))
    if norm_a == 0.0 or norm_b == 0.0:
        return 0.0
    return dot / (norm_a * norm_b)


def _lexical_overlap_score(query: str, text: str) -> float:
    q_tokens = set(_TOKEN_RE.findall(query.lower()))
    if not q_tokens:
        return 0.0
    t_lower = text.lower()
    if query.lower() in t_lower:
        return 1.0
    t_tokens = set(_TOKEN_RE.findall(t_lower))
    if not t_tokens:
        return 0.0
    overlap = len(q_tokens & t_tokens)
    return overlap / len(q_tokens)


def compute_rrf_score(
    *,
    vector_rank: int | None,
    lexical_rank: int | None,
    k: float = RRF_K,
) -> float:
    """Compute Reciprocal Rank Fusion score across vector and lexical rankings."""
    score = 0.0
    if vector_rank is not None and vector_rank >= 1:
        score += 1.0 / (k + vector_rank)
    if lexical_rank is not None and lexical_rank >= 1:
        score += 1.0 / (k + lexical_rank)
    return round(score, 6)


@dataclass
class _Candidate:
    source_kind: str
    item_id: uuid.UUID
    document_id: uuid.UUID | None
    title: str | None
    content: str
    memory_type: str | None
    trust_level: str | None
    data_classification: str
    source_type: str | None
    source_task_id: uuid.UUID | None
    source_conversation_id: uuid.UUID | None
    created_at: datetime
    vector_score: float | None = None
    vector_rank: int | None = None
    lexical_score: float | None = None
    lexical_rank: int | None = None


def _build_hit(
    cand: _Candidate, *, excerpt_max_chars: int
) -> MemorySearchHit:
    is_hybrid = cand.vector_rank is not None
    rrf = compute_rrf_score(
        vector_rank=cand.vector_rank,
        lexical_rank=cand.lexical_rank,
    )
    return MemorySearchHit(
        source_kind="memory" if cand.source_kind == "memory" else "knowledge_chunk",
        id=cand.item_id,
        document_id=cand.document_id,
        title=cand.title,
        excerpt=_truncate_excerpt(cand.content, excerpt_max_chars),
        memory_type=cand.memory_type,  # type: ignore[arg-type]
        trust_level=cand.trust_level,  # type: ignore[arg-type]
        data_classification=cand.data_classification,
        source_type=cand.source_type,
        source_task_id=cand.source_task_id,
        source_conversation_id=cand.source_conversation_id,
        vector_score=round(cand.vector_score, 6) if cand.vector_score is not None else None,
        lexical_score=round(cand.lexical_score, 6) if cand.lexical_score is not None else None,
        rrf_score=rrf,
        retrieval_mode="hybrid" if is_hybrid else "lexical_only",
        created_at=cand.created_at,
    )


def _memory_to_candidate(row: Memory) -> _Candidate:
    return _Candidate(
        source_kind="memory",
        item_id=row.id,
        document_id=row.source_document_id,
        title=row.title,
        content=row.content,
        memory_type=row.memory_type,
        trust_level=row.trust_level,
        data_classification=row.data_classification,
        source_type=row.source_type,
        source_task_id=row.source_task_id,
        source_conversation_id=row.source_conversation_id,
        created_at=row.created_at,
    )


def _chunk_to_candidate(chunk: DocumentChunk, doc_title: str) -> _Candidate:
    return _Candidate(
        source_kind="knowledge_chunk",
        item_id=chunk.id,
        document_id=chunk.document_id,
        title=doc_title,
        content=chunk.content,
        memory_type="knowledge",
        trust_level="verified",
        data_classification=chunk.data_classification,
        source_type="document",
        source_task_id=None,
        source_conversation_id=None,
        created_at=chunk.created_at,
    )


class MemoryRetrievalService:
    """Owner-isolated hybrid (pgvector cosine + FTS) retrieval fused with RRF."""

    @staticmethod
    async def search(
        db: AsyncSession,
        *,
        user_id: uuid.UUID,
        query: str,
        settings: Settings,
        provider_registry: ProviderRegistry,
        user_data_sharing_opt_in: bool,
        memory_types: Sequence[MemoryType] | None = None,
        data_classifications: Sequence[DataClassification] | None = None,
        source_conversation_id: uuid.UUID | None = None,
        include_knowledge: bool = False,
        limit: int = 10,
    ) -> MemorySearchResponse:
        now = datetime.now(UTC)
        allowed_classes = (
            list(data_classifications)
            if data_classifications
            else list(DataClassification)
        )
        allowed_class_values = [c.value for c in allowed_classes]
        candidate_cap = max(_MIN_CANDIDATES, limit * _CANDIDATE_MULTIPLIER)

        emb_result = await EmbeddingService.embed_query(
            query,
            allowed_classifications=allowed_classes,
            user_data_sharing_opt_in=user_data_sharing_opt_in,
            settings=settings,
            provider_registry=provider_registry,
        )
        query_vec = emb_result.vector

        bind = db.get_bind()
        is_pg = bind is not None and bind.dialect.name == "postgresql"

        candidates: dict[tuple[str, uuid.UUID], _Candidate] = {}
        vector_used = False

        if is_pg:
            vec_used_mem = await MemoryRetrievalService._search_memories_pg(
                db,
                user_id=user_id,
                query=query,
                query_vec=query_vec,
                now=now,
                memory_types=memory_types,
                allowed_class_values=allowed_class_values,
                source_conversation_id=source_conversation_id,
                candidate_cap=candidate_cap,
                candidates=candidates,
            )
            vector_used = vector_used or vec_used_mem
            if include_knowledge:
                vec_used_doc = await MemoryRetrievalService._search_chunks_pg(
                    db,
                    user_id=user_id,
                    query=query,
                    query_vec=query_vec,
                    allowed_class_values=allowed_class_values,
                    candidate_cap=candidate_cap,
                    candidates=candidates,
                )
                vector_used = vector_used or vec_used_doc
        else:
            vec_used_mem = await MemoryRetrievalService._search_memories_sqlite(
                db,
                user_id=user_id,
                query=query,
                query_vec=query_vec,
                now=now,
                memory_types=memory_types,
                allowed_class_values=allowed_class_values,
                source_conversation_id=source_conversation_id,
                candidates=candidates,
            )
            vector_used = vector_used or vec_used_mem
            if include_knowledge:
                vec_used_doc = await MemoryRetrievalService._search_chunks_sqlite(
                    db,
                    user_id=user_id,
                    query=query,
                    query_vec=query_vec,
                    allowed_class_values=allowed_class_values,
                    candidates=candidates,
                )
                vector_used = vector_used or vec_used_doc

        # Rank all vector hits across memories (+ optional chunks) together for RRF.
        vec_sorted = sorted(
            [c for c in candidates.values() if c.vector_score is not None],
            key=lambda c: c.vector_score or 0.0,
            reverse=True,
        )
        for rank, cand in enumerate(vec_sorted[:candidate_cap], start=1):
            cand.vector_rank = rank

        lex_sorted = sorted(
            [c for c in candidates.values() if (c.lexical_score or 0.0) > 0.0],
            key=lambda c: c.lexical_score or 0.0,
            reverse=True,
        )
        for rank, cand in enumerate(lex_sorted[:candidate_cap], start=1):
            cand.lexical_rank = rank

        fused_candidates = [
            c
            for c in candidates.values()
            if c.vector_rank is not None or c.lexical_rank is not None
        ]
        hits = [
            _build_hit(c, excerpt_max_chars=settings.memory_excerpt_max_chars)
            for c in fused_candidates
        ]
        hits.sort(
            key=lambda h: (
                h.rrf_score,
                h.vector_score if h.vector_score is not None else -1.0,
                h.lexical_score if h.lexical_score is not None else -1.0,
                h.created_at,
            ),
            reverse=True,
        )
        limited = hits[:limit]
        overall_mode = (
            "hybrid"
            if (vector_used and any(h.retrieval_mode == "hybrid" for h in limited))
            else "lexical_only"
        )
        return MemorySearchResponse(
            query=query,
            retrieval_mode=overall_mode,
            embedding_status=emb_result.status,  # type: ignore[arg-type]
            hits=limited,
            total=len(limited),
        )

    @staticmethod
    def _memory_base_filters(
        *,
        user_id: uuid.UUID,
        now: datetime,
        memory_types: Sequence[MemoryType] | None,
        allowed_class_values: Sequence[str],
        source_conversation_id: uuid.UUID | None,
    ) -> list[sa.ColumnElement[bool]]:
        filters: list[sa.ColumnElement[bool]] = [
            Memory.user_id == user_id,
            Memory.status == "active",
            Memory.data_classification.in_(allowed_class_values),
            sa.or_(Memory.expires_at.is_(None), Memory.expires_at > now),
        ]
        if memory_types:
            filters.append(Memory.memory_type.in_(list(memory_types)))
        if source_conversation_id is not None:
            filters.append(Memory.source_conversation_id == source_conversation_id)
        return filters

    @staticmethod
    async def _search_memories_pg(
        db: AsyncSession,
        *,
        user_id: uuid.UUID,
        query: str,
        query_vec: list[float] | None,
        now: datetime,
        memory_types: Sequence[MemoryType] | None,
        allowed_class_values: Sequence[str],
        source_conversation_id: uuid.UUID | None,
        candidate_cap: int,
        candidates: dict[tuple[str, uuid.UUID], _Candidate],
    ) -> bool:
        base_filters = MemoryRetrievalService._memory_base_filters(
            user_id=user_id,
            now=now,
            memory_types=memory_types,
            allowed_class_values=allowed_class_values,
            source_conversation_id=source_conversation_id,
        )
        vector_used = False

        # 1) pgvector cosine similarity (partial HNSW index on active non-null vectors)
        if query_vec is not None:
            qvec_param = sa.bindparam("qvec", value=query_vec, type_=PgVector(len(query_vec)))
            distance_expr = Memory.embedding.op("<=>", return_type=sa.Float())(qvec_param).label(
                "distance"
            )
            vec_stmt = (
                sa.select(Memory, distance_expr)
                .where(*base_filters, Memory.embedding.is_not(None))
                .order_by(distance_expr.asc())
                .limit(candidate_cap)
            )
            vec_rows = (await db.execute(vec_stmt)).all()
            for row, distance in vec_rows:
                vector_used = True
                sim = max(0.0, 1.0 - float(distance))
                key = ("memory", row.id)
                cand = candidates.get(key) or _memory_to_candidate(row)
                cand.vector_score = sim
                candidates[key] = cand

        # 2) PostgreSQL generated tsvector full-text search (GIN index)
        tsq = sa.func.plainto_tsquery("english", query)
        tsv_col = sa.column("search_tsv")
        rank_expr = sa.func.ts_rank_cd(tsv_col, tsq).label("fts_rank")
        fts_stmt = (
            sa.select(Memory, rank_expr)
            .where(*base_filters, tsv_col.op("@@")(tsq))
            .order_by(rank_expr.desc())
            .limit(candidate_cap)
        )
        fts_rows = (await db.execute(fts_stmt)).all()
        for row, fts_rank in fts_rows:
            key = ("memory", row.id)
            cand = candidates.get(key) or _memory_to_candidate(row)
            cand.lexical_score = float(fts_rank)
            candidates[key] = cand

        # Safe ILIKE fallback for punctuation/code terms where plainto_tsquery yields zero matches.
        if not fts_rows:
            pattern = f"%{_escape_like(query)}%"
            like_stmt = (
                sa.select(Memory)
                .where(
                    *base_filters,
                    sa.or_(
                        Memory.content.ilike(pattern, escape="\\"),
                        Memory.title.ilike(pattern, escape="\\"),
                    ),
                )
                .order_by(Memory.updated_at.desc())
                .limit(candidate_cap)
            )
            like_rows = (await db.scalars(like_stmt)).all()
            for row in like_rows:
                key = ("memory", row.id)
                cand = candidates.get(key) or _memory_to_candidate(row)
                cand.lexical_score = max(
                    cand.lexical_score or 0.0,
                    _lexical_overlap_score(query, f"{row.title or ''} {row.content}") or 0.1,
                )
                candidates[key] = cand

        return vector_used

    @staticmethod
    async def _search_chunks_pg(
        db: AsyncSession,
        *,
        user_id: uuid.UUID,
        query: str,
        query_vec: list[float] | None,
        allowed_class_values: Sequence[str],
        candidate_cap: int,
        candidates: dict[tuple[str, uuid.UUID], _Candidate],
    ) -> bool:
        base_filters = [
            DocumentChunk.user_id == user_id,
            KnowledgeDocument.user_id == user_id,
            KnowledgeDocument.indexing_status.in_(_READY_DOC_STATUSES),
            DocumentChunk.data_classification.in_(allowed_class_values),
        ]
        vector_used = False

        if query_vec is not None:
            qvec_param = sa.bindparam("qvec", value=query_vec, type_=PgVector(len(query_vec)))
            distance_expr = DocumentChunk.embedding.op("<=>", return_type=sa.Float())(
                qvec_param
            ).label("distance")
            vec_stmt = (
                sa.select(DocumentChunk, KnowledgeDocument.title, distance_expr)
                .join(KnowledgeDocument, KnowledgeDocument.id == DocumentChunk.document_id)
                .where(*base_filters, DocumentChunk.embedding.is_not(None))
                .order_by(distance_expr.asc())
                .limit(candidate_cap)
            )
            vec_rows = (await db.execute(vec_stmt)).all()
            for chunk, doc_title, distance in vec_rows:
                vector_used = True
                sim = max(0.0, 1.0 - float(distance))
                key = ("knowledge_chunk", chunk.id)
                cand = candidates.get(key) or _chunk_to_candidate(chunk, doc_title)
                cand.vector_score = sim
                candidates[key] = cand

        tsq = sa.func.plainto_tsquery("english", query)
        tsv_col = sa.literal_column("document_chunks.search_tsv")
        rank_expr = sa.func.ts_rank_cd(tsv_col, tsq).label("fts_rank")
        fts_stmt = (
            sa.select(DocumentChunk, KnowledgeDocument.title, rank_expr)
            .join(KnowledgeDocument, KnowledgeDocument.id == DocumentChunk.document_id)
            .where(*base_filters, tsv_col.op("@@")(tsq))
            .order_by(rank_expr.desc())
            .limit(candidate_cap)
        )
        fts_rows = (await db.execute(fts_stmt)).all()
        for chunk, doc_title, fts_rank in fts_rows:
            key = ("knowledge_chunk", chunk.id)
            cand = candidates.get(key) or _chunk_to_candidate(chunk, doc_title)
            cand.lexical_score = float(fts_rank)
            candidates[key] = cand

        if not fts_rows:
            pattern = f"%{_escape_like(query)}%"
            like_stmt = (
                sa.select(DocumentChunk, KnowledgeDocument.title)
                .join(KnowledgeDocument, KnowledgeDocument.id == DocumentChunk.document_id)
                .where(*base_filters, DocumentChunk.content.ilike(pattern, escape="\\"))
                .order_by(DocumentChunk.created_at.desc())
                .limit(candidate_cap)
            )
            like_rows = (await db.execute(like_stmt)).all()
            for chunk, doc_title in like_rows:
                key = ("knowledge_chunk", chunk.id)
                cand = candidates.get(key) or _chunk_to_candidate(chunk, doc_title)
                cand.lexical_score = max(
                    cand.lexical_score or 0.0,
                    _lexical_overlap_score(query, chunk.content) or 0.1,
                )
                candidates[key] = cand

        return vector_used

    @staticmethod
    async def _search_memories_sqlite(
        db: AsyncSession,
        *,
        user_id: uuid.UUID,
        query: str,
        query_vec: list[float] | None,
        now: datetime,
        memory_types: Sequence[MemoryType] | None,
        allowed_class_values: Sequence[str],
        source_conversation_id: uuid.UUID | None,
        candidates: dict[tuple[str, uuid.UUID], _Candidate],
    ) -> bool:
        base_filters = MemoryRetrievalService._memory_base_filters(
            user_id=user_id,
            now=now,
            memory_types=memory_types,
            allowed_class_values=allowed_class_values,
            source_conversation_id=source_conversation_id,
        )
        rows = (await db.scalars(sa.select(Memory).where(*base_filters))).all()
        vector_used = False
        for row in rows:
            vec_score: float | None = None
            if query_vec is not None and row.embedding is not None:
                vec_score = _cosine_similarity(query_vec, row.embedding)
                vector_used = True
            lex_score = _lexical_overlap_score(query, f"{row.title or ''} {row.content}")
            if vec_score is not None or lex_score > 0.0:
                key = ("memory", row.id)
                cand = _memory_to_candidate(row)
                cand.vector_score = vec_score
                cand.lexical_score = lex_score if lex_score > 0.0 else None
                candidates[key] = cand
        return vector_used

    @staticmethod
    async def _search_chunks_sqlite(
        db: AsyncSession,
        *,
        user_id: uuid.UUID,
        query: str,
        query_vec: list[float] | None,
        allowed_class_values: Sequence[str],
        candidates: dict[tuple[str, uuid.UUID], _Candidate],
    ) -> bool:
        stmt = (
            sa.select(DocumentChunk, KnowledgeDocument.title)
            .join(KnowledgeDocument, KnowledgeDocument.id == DocumentChunk.document_id)
            .where(
                DocumentChunk.user_id == user_id,
                KnowledgeDocument.user_id == user_id,
                KnowledgeDocument.indexing_status.in_(_READY_DOC_STATUSES),
                DocumentChunk.data_classification.in_(allowed_class_values),
            )
        )
        rows = (await db.execute(stmt)).all()
        vector_used = False
        for chunk, doc_title in rows:
            vec_score: float | None = None
            if query_vec is not None and chunk.embedding is not None:
                vec_score = _cosine_similarity(query_vec, chunk.embedding)
                vector_used = True
            lex_score = _lexical_overlap_score(query, chunk.content)
            if vec_score is not None or lex_score > 0.0:
                key = ("knowledge_chunk", chunk.id)
                cand = _chunk_to_candidate(chunk, doc_title)
                cand.vector_score = vec_score
                cand.lexical_score = lex_score if lex_score > 0.0 else None
                candidates[key] = cand
        return vector_used
