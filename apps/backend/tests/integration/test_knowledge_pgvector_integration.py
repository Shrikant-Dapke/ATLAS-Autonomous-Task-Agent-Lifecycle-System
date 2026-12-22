"""Live PostgreSQL 17 integration tests for Knowledge ingestion, pgvector HNSW, and FTS."""

from __future__ import annotations

import uuid
from pathlib import Path

import pytest
import sqlalchemy as sa

from atlas.auth.models import User
from atlas.core.config import Settings
from atlas.db.session import create_engine, create_session_factory
from atlas.knowledge.models import DocumentChunk, KnowledgeDocument
from atlas.knowledge.schemas import CreateKnowledgeTextRequest, UpdateKnowledgeDocumentRequest
from atlas.knowledge.service import KnowledgeService
from atlas.knowledge.storage import KnowledgeStorage
from atlas.memory.retrieval import MemoryRetrievalService
from atlas.providers.base import (
    EmbeddingResponse,
    LLMProvider,
    LLMRequest,
    LLMResponse,
    ProviderHealth,
    SchemaT,
)
from atlas.providers.registry import ProviderRegistry
from atlas.tools.enums import DataClassification
from atlas.users.models import UserPreference


class _PgKnowledgeEmbedProvider(LLMProvider):
    provider_name = "gemini"
    deployment_scope = "cloud"

    async def generate(self, request: LLMRequest) -> LLMResponse:
        raise NotImplementedError

    async def generate_structured(self, request: LLMRequest, schema: type[SchemaT]) -> LLMResponse:
        raise NotImplementedError

    async def embed(
        self,
        texts: list[str],
        model: str | None = None,
        *,
        output_dimensionality: int | None = None,
    ) -> EmbeddingResponse:
        dims = output_dimensionality or 768
        vecs: list[list[float]] = []
        for text in texts:
            v = [0.001] * dims
            if "telemetry" in text.lower() or "obsidian" in text.lower():
                v[0] = 1.0
            vecs.append(v)
        return EmbeddingResponse(
            provider=self.provider_name,
            model="gemini-embedding-001",
            embeddings=vecs,
            dimensions=dims,
        )

    async def health_check(self) -> ProviderHealth:
        return ProviderHealth(provider=self.provider_name, healthy=True)


@pytest.mark.integration
@pytest.mark.asyncio
async def test_live_postgres_knowledge_pipeline_hybrid_rrf_and_escalation(
    tmp_path: Path,
) -> None:
    knowledge_dir = tmp_path / "pg_knowledge"
    settings = Settings().model_copy(
        update={
            "llm_default_provider": "gemini",
            "memory_cloud_embeddings_enabled": True,
            "memory_embedding_dimensions": 768,
            "knowledge_dir": str(knowledge_dir),
        }
    )
    storage = KnowledgeStorage(knowledge_dir, max_bytes=settings.knowledge_max_bytes)
    reg = ProviderRegistry()
    reg.register(_PgKnowledgeEmbedProvider())
    engine = create_engine(settings.database_url)
    factory = create_session_factory(engine)

    user_a = uuid.uuid4()
    user_b = uuid.uuid4()
    try:
        async with factory() as db:
            db.add_all(
                [
                    User(id=user_a, email=f"pg-know-a-{user_a.hex[:8]}@example.com"),
                    User(id=user_b, email=f"pg-know-b-{user_b.hex[:8]}@example.com"),
                ]
            )
            await db.flush()
            db.add(UserPreference(user_id=user_a, data_sharing_opt_in=True))
            await db.commit()

            # Ingest internal doc (embedded in PGVECTOR(768))
            doc_int = await KnowledgeService.create_text_document(
                db,
                user_id=user_a,
                payload=CreateKnowledgeTextRequest(
                    title="Obsidian Telemetry Guide",
                    filename="telemetry.md",
                    content="# Telemetry\n\nObsidian telemetry traces every autonomous step.",
                    data_classification=DataClassification.INTERNAL,
                ),
                settings=settings,
                storage=storage,
                provider_registry=reg,
            )
            assert doc_int.indexing_status == "ready"

            # Ingest local_private doc (embedding=NULL, FTS searchable only)
            doc_priv = await KnowledgeService.create_text_document(
                db,
                user_id=user_a,
                payload=CreateKnowledgeTextRequest(
                    title="Offline Telemetry Notes",
                    filename="offline.txt",
                    content="Local telemetry stays strictly inside PostgreSQL FTS.",
                    data_classification=DataClassification.LOCAL_PRIVATE,
                ),
                settings=settings,
                storage=storage,
                provider_registry=reg,
            )
            assert doc_priv.indexing_status == "ready_lexical_only"

            # Hybrid RRF search returns both internal (vector+FTS) and local_private (FTS)
            search = await MemoryRetrievalService.search(
                db,
                user_id=user_a,
                query="telemetry",
                settings=settings,
                provider_registry=reg,
                user_data_sharing_opt_in=True,
                include_knowledge=True,
                limit=10,
            )
            assert search.retrieval_mode == "hybrid"
            hit_doc_ids = {h.document_id for h in search.hits}
            assert doc_int.id in hit_doc_ids
            assert doc_priv.id in hit_doc_ids

            # User B sees zero hits
            search_b = await MemoryRetrievalService.search(
                db,
                user_id=user_b,
                query="telemetry",
                settings=settings,
                provider_registry=reg,
                user_data_sharing_opt_in=True,
                include_knowledge=True,
                limit=10,
            )
            assert search_b.hits == []

            # Escalate internal -> local_private => PG vectors cleared transactionally
            await KnowledgeService.update_document(
                db,
                user_id=user_a,
                document_id=doc_int.id,
                payload=UpdateKnowledgeDocumentRequest(
                    data_classification=DataClassification.LOCAL_PRIVATE
                ),
            )
            chunk = await db.scalar(
                sa.select(DocumentChunk).where(DocumentChunk.document_id == doc_int.id)
            )
            assert chunk is not None
            assert chunk.embedding is None
            assert chunk.embedding_status == "skipped_policy"

            # Delete removes DB rows + disk file post-commit
            row = await db.scalar(
                sa.select(KnowledgeDocument).where(KnowledgeDocument.id == doc_int.id)
            )
            assert row is not None
            file_path = storage.resolve_contained_path(row.storage_key)
            assert file_path.exists()
            await KnowledgeService.delete_document(
                db,
                user_id=user_a,
                document_id=doc_int.id,
                storage=storage,
            )
            assert not file_path.exists()
    finally:
        async with factory() as db:
            await db.execute(sa.delete(User).where(User.id.in_([user_a, user_b])))
            await db.commit()
        await engine.dispose()
