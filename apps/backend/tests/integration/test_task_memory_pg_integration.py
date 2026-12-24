"""Live PostgreSQL 17 integration tests for M6-5 provenance, concurrent episodic capture & job."""

from __future__ import annotations

import asyncio
import uuid

import pytest
import sqlalchemy as sa

from atlas.api.deps import AuthContext
from atlas.auth.models import User
from atlas.conversations.models import Conversation
from atlas.core.config import Settings
from atlas.db.session import create_engine, create_session_factory
from atlas.knowledge.models import DocumentChunk, KnowledgeDocument
from atlas.memory.context import MemoryContextService
from atlas.memory.embedding import compute_content_hash
from atlas.memory.extraction import (
    ExtractedMemoryBatch,
    ExtractedMemoryCandidate,
    capture_task_episodic_memory,
)
from atlas.memory.models import Memory, TaskMemoryRetrieval
from atlas.providers.base import (
    EmbeddingResponse,
    LLMProvider,
    LLMRequest,
    LLMResponse,
    ProviderHealth,
    SchemaT,
    TokenUsage,
)
from atlas.providers.registry import ProviderRegistry
from atlas.rbac.permissions import PermissionCode
from atlas.tasks.models import Task
from atlas.tools.enums import DataClassification
from atlas.workers.jobs import extract_task_memories_job


class _PgExtractProvider(LLMProvider):
    provider_name = "gemini"
    deployment_scope = "cloud"

    async def generate(self, request: LLMRequest) -> LLMResponse:
        raise NotImplementedError

    async def generate_structured(
        self, request: LLMRequest, schema: type[SchemaT]
    ) -> LLMResponse:
        batch = ExtractedMemoryBatch(
            candidates=[
                ExtractedMemoryCandidate(
                    memory_type="procedural",
                    title="Verify PG17 backup before migration",
                    content="Always run snapshot verification prior to schema migrations.",
                    confidence=0.9,
                    tags=["postgres", "migration"],
                )
            ]
        )
        return LLMResponse(
            provider=self.provider_name,
            model="gemini-2.5-flash",
            content=batch.model_dump_json(),
            structured_output=batch,
            usage=TokenUsage(prompt_tokens=10, completion_tokens=15, total_tokens=25),
        )

    async def embed(
        self,
        texts: list[str],
        model: str | None = None,
        *,
        output_dimensionality: int | None = None,
    ) -> EmbeddingResponse:
        dims = output_dimensionality or 768
        return EmbeddingResponse(
            provider=self.provider_name,
            model="gemini-embedding-001",
            embeddings=[[0.05] * dims for _ in texts],
            dimensions=dims,
        )

    async def health_check(self) -> ProviderHealth:
        return ProviderHealth(provider=self.provider_name, healthy=True)


@pytest.mark.integration
@pytest.mark.asyncio
async def test_live_postgres_task_memory_provenance_concurrent_episodic_and_worker_job() -> None:
    settings = Settings().model_copy(
        update={
            "llm_default_provider": "gemini",
            "memory_cloud_embeddings_enabled": False,
        }
    )
    reg = ProviderRegistry()
    reg.register(_PgExtractProvider())
    engine = create_engine(settings.database_url)
    factory = create_session_factory(engine)
    user_id = uuid.uuid4()

    try:
        conv_id = uuid.uuid4()
        mem_id = uuid.uuid4()
        doc_id = uuid.uuid4()
        chunk_id = uuid.uuid4()
        task_id = uuid.uuid4()

        async with factory() as db:
            user = User(id=user_id, email=f"pg-m65-{user_id.hex[:8]}@example.com")
            db.add(user)
            await db.flush()
            db.add(
                Conversation(
                    id=conv_id,
                    user_id=user_id,
                    title="PG17 Migration Thread",
                    status="active",
                    data_classification="internal",
                )
            )
            await db.flush()
            db.add(
                Memory(
                    id=mem_id,
                    user_id=user_id,
                    memory_type="semantic",
                    status="active",
                    trust_level="verified",
                    data_classification="internal",
                    title="Migration note",
                    content="Check PostgreSQL migration locks before rollout.",
                    content_hash=compute_content_hash(
                        "Migration note", "Check PostgreSQL migration locks before rollout."
                    ),
                    source_type="conversation",
                    source_conversation_id=conv_id,
                    embedding_status="skipped_policy",
                )
            )
            db.add(
                KnowledgeDocument(
                    id=doc_id,
                    user_id=user_id,
                    title="PG17 Runbook",
                    filename="runbook.md",
                    media_type="text/markdown",
                    source_type="text",
                    data_classification="internal",
                    storage_key=f"{user_id}/{doc_id}.md",
                    sha256="c" * 64,
                    size_bytes=64,
                    indexing_status="ready_lexical_only",
                    chunk_count=1,
                )
            )
            await db.flush()
            db.add(
                DocumentChunk(
                    id=chunk_id,
                    document_id=doc_id,
                    user_id=user_id,
                    chunk_index=0,
                    content="PostgreSQL migration rollback procedure and lock safety.",
                    char_count=56,
                    sha256="d" * 64,
                    data_classification="internal",
                    embedding_status="skipped_policy",
                )
            )
            db.add(
                Task(
                    id=task_id,
                    user_id=user_id,
                    conversation_id=conv_id,
                    title="Run PostgreSQL migration",
                    objective="Run safe PostgreSQL migration checks",
                    status="completed",
                    data_classification="internal",
                    result_json={"summary": "Migration checks passed"},
                )
            )
            await db.commit()

        # 1) Retrieve & record task_memory_retrievals on live PG17.
        async with factory() as db:
            user_row = await db.scalar(sa.select(User).where(User.id == user_id))
            assert user_row is not None
            auth = AuthContext(
                user=user_row,
                session=None,
                roles=frozenset({"USER"}),
                permissions=frozenset(
                    {
                        PermissionCode.MEMORIES_READ_OWN.value,
                        PermissionCode.KNOWLEDGE_READ_OWN.value,
                    }
                ),
            )
            ctx = await MemoryContextService.retrieve_for_planning(
                db,
                user_id=user_id,
                auth=auth,
                objective="PostgreSQL migration locks",
                conversation_id=conv_id,
                available_agents=[{"memory_policy": {"read_scopes": ["semantic", "knowledge"]}}],
                data_classification=DataClassification.INTERNAL,
                provider_deployment_scope="cloud",
                execution_preferences={},
                settings=settings,
                provider_registry=reg,
            )
            assert ctx.degraded is False
            assert ctx.memory_xml is not None
            assert ctx.knowledge_xml is not None
            await MemoryContextService.record_task_retrievals(
                db,
                task_id=task_id,
                plan_id=None,
                user_id=user_id,
                context=ctx,
            )
            await db.commit()

        async with factory() as db:
            prov_rows = list(
                (
                    await db.scalars(
                        sa.select(TaskMemoryRetrieval).where(
                            TaskMemoryRetrieval.task_id == task_id
                        )
                    )
                ).all()
            )
            assert len(prov_rows) >= 2
            assert any(r.memory_id == mem_id for r in prov_rows)
            assert any(r.chunk_id == chunk_id for r in prov_rows)

        # 2) Concurrent episodic capture hits uq_memories_task_episodic idempotently.
        async def _capture_once() -> uuid.UUID:
            async with factory() as sess:
                row = await capture_task_episodic_memory(
                    sess, task_id=task_id, settings=settings, provider_registry=reg
                )
                assert row is not None
                return row.id

        ids = await asyncio.gather(_capture_once(), _capture_once())
        assert ids[0] == ids[1]

        async with factory() as db:
            ep_count = await db.scalar(
                sa.select(sa.func.count(Memory.id)).where(
                    Memory.user_id == user_id,
                    Memory.source_task_id == task_id,
                    Memory.memory_type == "episodic",
                    Memory.source_type == "task",
                )
            )
            assert ep_count == 1

        # 3) Worker extract_task_memories_job persists proposed memory with provenance.
        job_res = await extract_task_memories_job(
            {
                "settings": settings,
                "session_factory": factory,
                "provider_registry": reg,
            },
            str(task_id),
        )
        assert job_res["status"] == "completed"
        assert job_res["created_count"] == 1

        async with factory() as db:
            proposed = await db.scalar(
                sa.select(Memory).where(
                    Memory.user_id == user_id,
                    Memory.source_task_id == task_id,
                    Memory.status == "proposed",
                    Memory.trust_level == "inferred",
                )
            )
            assert proposed is not None
            assert proposed.source_conversation_id == conv_id
    finally:
        async with factory() as db:
            await db.execute(sa.delete(User).where(User.id == user_id))
            await db.commit()
        await engine.dispose()
