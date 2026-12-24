"""Live PostgreSQL 17 integration tests for pgvector HNSW, tsvector GIN, and hybrid RRF."""

from __future__ import annotations

import uuid

import pytest
import sqlalchemy as sa

from atlas.auth.models import User
from atlas.core.config import Settings
from atlas.db.session import create_engine, create_session_factory
from atlas.knowledge.models import DocumentChunk, KnowledgeDocument
from atlas.memory.embedding import compute_content_hash
from atlas.memory.models import Memory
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


class _PgEmbedProvider(LLMProvider):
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
            low = text.lower()
            if "kubernetes" in low or "deployment" in low:
                v[0] = 1.0
            if "postgres" in low or "database" in low:
                v[1] = 1.0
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
async def test_live_postgres_pgvector_hnsw_fts_hybrid_rrf_and_isolation() -> None:
    settings = Settings().model_copy(
        update={
            "llm_default_provider": "gemini",
            "memory_cloud_embeddings_enabled": True,
            "memory_embedding_dimensions": 768,
        }
    )
    reg = ProviderRegistry()
    reg.register(_PgEmbedProvider())
    engine = create_engine(settings.database_url)
    factory = create_session_factory(engine)

    user_a = uuid.uuid4()
    user_b = uuid.uuid4()
    try:
        k8s_vec = [0.001] * 768
        k8s_vec[0] = 1.0
        db_vec = [0.001] * 768
        db_vec[1] = 1.0

        async with factory() as db:
            db.add_all(
                [
                    User(id=user_a, email=f"pg-mem-a-{user_a.hex[:8]}@example.com"),
                    User(id=user_b, email=f"pg-mem-b-{user_b.hex[:8]}@example.com"),
                ]
            )
            await db.flush()

            mem_hybrid = Memory(
                id=uuid.uuid4(),
                user_id=user_a,
                memory_type="procedural",
                status="active",
                trust_level="verified",
                data_classification="internal",
                title="Cluster Rollout",
                content="Kubernetes deployment runbook uses rolling updates and readiness probes.",
                content_hash=compute_content_hash("Cluster Rollout", "k8s"),
                tags=["k8s"],
                metadata_json={},
                source_type="user",
                confidence=1.0,
                embedding=k8s_vec,
                embedding_provider="gemini",
                embedding_model="gemini-embedding-001",
                embedding_dimensions=768,
                embedding_status="ready",
            )
            mem_local = Memory(
                id=uuid.uuid4(),
                user_id=user_a,
                memory_type="semantic",
                status="active",
                trust_level="verified",
                data_classification="local_private",
                title="Private Cluster Notes",
                content="Local kubernetes cluster credentials stay strictly offline.",
                content_hash=compute_content_hash("Private Cluster Notes", "local"),
                tags=["local"],
                metadata_json={},
                source_type="user",
                confidence=1.0,
                embedding=None,
                embedding_status="skipped_policy",
            )
            mem_other_user = Memory(
                id=uuid.uuid4(),
                user_id=user_b,
                memory_type="semantic",
                status="active",
                trust_level="verified",
                data_classification="internal",
                title="User B Kubernetes",
                content="Kubernetes deployment belonging exclusively to user B.",
                content_hash=compute_content_hash("User B", "k8s"),
                tags=[],
                metadata_json={},
                source_type="user",
                confidence=1.0,
                embedding=k8s_vec,
                embedding_provider="gemini",
                embedding_model="gemini-embedding-001",
                embedding_dimensions=768,
                embedding_status="ready",
            )
            doc_a = KnowledgeDocument(
                id=uuid.uuid4(),
                user_id=user_a,
                title="PG Vector Guide",
                filename="pgvector.md",
                media_type="text/markdown",
                source_type="text",
                storage_key=f"{user_a}/pgvector.md",
                sha256="pgsha",
                size_bytes=64,
                indexing_status="ready",
                chunk_count=1,
                tags=[],
                metadata_json={},
            )
            db.add_all([mem_hybrid, mem_local, mem_other_user, doc_a])
            await db.flush()

            chunk_a = DocumentChunk(
                id=uuid.uuid4(),
                document_id=doc_a.id,
                user_id=user_a,
                chunk_index=0,
                content="Postgres database indexing uses HNSW cosine ops and kubernetes sidecars.",
                char_count=72,
                sha256="csha",
                data_classification="internal",
                metadata_json={},
                embedding=db_vec,
                embedding_provider="gemini",
                embedding_model="gemini-embedding-001",
                embedding_dimensions=768,
                embedding_status="ready",
            )
            db.add(chunk_a)
            await db.commit()

            # 1. Hybrid RRF search across memories + knowledge chunks
            res = await MemoryRetrievalService.search(
                db,
                user_id=user_a,
                query="kubernetes",
                settings=settings,
                provider_registry=reg,
                user_data_sharing_opt_in=True,
                include_knowledge=True,
                limit=10,
            )
            assert res.retrieval_mode == "hybrid"
            hit_ids = {h.id for h in res.hits}
            assert mem_hybrid.id in hit_ids
            assert mem_local.id in hit_ids  # surfaced via PostgreSQL FTS despite embedding=NULL
            assert chunk_a.id in hit_ids
            assert mem_other_user.id not in hit_ids  # strict SQL tenant isolation
            assert res.hits[0].id == mem_hybrid.id  # dual vector+FTS match ranks #1 via RRF

            # 2. Local-only classification search MUST skip cloud embedding and use FTS
            local_res = await MemoryRetrievalService.search(
                db,
                user_id=user_a,
                query="kubernetes",
                settings=settings,
                provider_registry=reg,
                user_data_sharing_opt_in=True,
                data_classifications=[DataClassification.LOCAL_PRIVATE],
                limit=10,
            )
            assert local_res.retrieval_mode == "lexical_only"
            assert local_res.embedding_status == "skipped_policy"
            assert [h.id for h in local_res.hits] == [mem_local.id]
    finally:
        async with factory() as db:
            await db.execute(sa.delete(User).where(User.id.in_([user_a, user_b])))
            await db.commit()
        await engine.dispose()


@pytest.mark.integration
@pytest.mark.asyncio
async def test_live_postgres_lexical_or_fallback_and_noise_guardrails() -> None:
    settings = Settings().model_copy(
        update={
            "llm_default_provider": "mock",
            "memory_cloud_embeddings_enabled": False,
        }
    )
    reg = ProviderRegistry()
    engine = create_engine(settings.database_url)
    factory = create_session_factory(engine)

    user_a = uuid.uuid4()
    user_b = uuid.uuid4()
    try:
        async with factory() as db:
            db.add_all(
                [
                    User(id=user_a, email=f"pg-or-a-{user_a.hex[:8]}@example.com"),
                    User(id=user_b, email=f"pg-or-b-{user_b.hex[:8]}@example.com"),
                ]
            )
            await db.flush()

            mem_relevant = Memory(
                id=uuid.uuid4(),
                user_id=user_a,
                memory_type="procedural",
                status="active",
                trust_level="verified",
                data_classification="internal",
                title="Release checklist policy",
                content=(
                    "Always verify canary metrics and rollback readiness "
                    "before promotion."
                ),
                content_hash=compute_content_hash("Release checklist policy", "rel-a"),
                tags=["release"],
                metadata_json={},
                source_type="user",
                confidence=1.0,
                embedding=None,
                embedding_status="skipped_policy",
            )
            mem_noise = Memory(
                id=uuid.uuid4(),
                user_id=user_a,
                memory_type="semantic",
                status="active",
                trust_level="verified",
                data_classification="internal",
                title="Weekly lunch menu",
                content="Prepare Friday team lunch options.",
                content_hash=compute_content_hash("Weekly lunch menu", "noise"),
                tags=["social"],
                metadata_json={},
                source_type="user",
                confidence=1.0,
                embedding=None,
                embedding_status="skipped_policy",
            )
            mem_foreign = Memory(
                id=uuid.uuid4(),
                user_id=user_b,
                memory_type="procedural",
                status="active",
                trust_level="verified",
                data_classification="internal",
                title="Foreign release checklist policy",
                content=(
                    "Always verify canary metrics and rollback readiness "
                    "before promotion."
                ),
                content_hash=compute_content_hash("Foreign release", "rel-b"),
                tags=["release"],
                metadata_json={},
                source_type="user",
                confidence=1.0,
                embedding=None,
                embedding_status="skipped_policy",
            )
            doc_a = KnowledgeDocument(
                id=uuid.uuid4(),
                user_id=user_a,
                title="Canary Rollout Runbook",
                filename="canary.md",
                media_type="text/markdown",
                source_type="text",
                storage_key=f"{user_a}/canary.md",
                sha256="pgorsha",
                size_bytes=80,
                indexing_status="ready_lexical_only",
                chunk_count=1,
                tags=[],
                metadata_json={},
            )
            db.add_all([mem_relevant, mem_noise, mem_foreign, doc_a])
            await db.flush()

            chunk_relevant = DocumentChunk(
                id=uuid.uuid4(),
                document_id=doc_a.id,
                user_id=user_a,
                chunk_index=0,
                content=(
                    "Canary soak verification checklist for production rollout "
                    "and rollback readiness."
                ),
                char_count=81,
                sha256="pgorchunksha",
                data_classification="internal",
                metadata_json={},
                embedding=None,
                embedding_status="skipped_policy",
            )
            db.add(chunk_relevant)
            await db.commit()

            # 1. Extra-word natural-language query misses Tier 1 AND ("tonight" absent)
            #    and recovers relevant memory + chunk via Tier 2 OR fallback.
            fallback_res = await MemoryRetrievalService.search(
                db,
                user_id=user_a,
                query=(
                    "Prepare tonight production release checklist with "
                    "canary metrics and rollback"
                ),
                settings=settings,
                provider_registry=reg,
                user_data_sharing_opt_in=False,
                include_knowledge=True,
                limit=10,
            )
            assert fallback_res.retrieval_mode == "lexical_only"
            hit_ids = {h.id for h in fallback_res.hits}
            assert mem_relevant.id in hit_ids
            assert chunk_relevant.id in hit_ids
            assert mem_noise.id not in hit_ids  # rejected: only 1 of 8 terms matched
            assert mem_foreign.id not in hit_ids  # strict tenant isolation

            fallback_mem_hit = next(
                h for h in fallback_res.hits if h.id == mem_relevant.id
            )
            assert fallback_mem_hit.lexical_score is not None

            # 2. Exact Tier 1 AND match ranks higher than discounted Tier 2 OR score.
            exact_res = await MemoryRetrievalService.search(
                db,
                user_id=user_a,
                query="canary metrics rollback",
                settings=settings,
                provider_registry=reg,
                user_data_sharing_opt_in=False,
                include_knowledge=False,
                limit=10,
            )
            exact_mem_hit = next(h for h in exact_res.hits if h.id == mem_relevant.id)
            assert exact_mem_hit.lexical_score is not None
            assert exact_mem_hit.lexical_score > fallback_mem_hit.lexical_score

            # 3. Malicious / operator-heavy input executes safely without tsquery or SQL errors.
            inj_res = await MemoryRetrievalService.search(
                db,
                user_id=user_a,
                query="canary | (release & !admin); DROP TABLE memories;--",
                settings=settings,
                provider_registry=reg,
                user_data_sharing_opt_in=False,
                include_knowledge=True,
                limit=10,
            )
            assert inj_res.retrieval_mode == "lexical_only"
            assert mem_relevant.id in {h.id for h in inj_res.hits}
            assert mem_foreign.id not in {h.id for h in inj_res.hits}
    finally:
        async with factory() as db:
            await db.execute(sa.delete(User).where(User.id.in_([user_a, user_b])))
            await db.commit()
        await engine.dispose()
