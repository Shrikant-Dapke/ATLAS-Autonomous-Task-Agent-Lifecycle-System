"""API tests for M6 /api/v1/knowledge endpoints, CSRF, artifacts, privacy, and isolation."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime
from pathlib import Path

import pytest
import sqlalchemy as sa
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncEngine

from atlas.db.session import create_session_factory
from atlas.execution.artifacts import ArtifactStore
from atlas.execution.models import Execution
from atlas.knowledge.models import DocumentChunk, KnowledgeDocument
from atlas.knowledge.service import KnowledgeService
from atlas.knowledge.storage import KnowledgeStorage
from atlas.providers.base import (
    EmbeddingResponse,
    LLMProvider,
    LLMRequest,
    LLMResponse,
    ProviderHealth,
    SchemaT,
)
from atlas.providers.registry import ProviderRegistry
from atlas.rbac.models import Role, UserRole
from atlas.rbac.permissions import RoleName
from atlas.rbac.service import RBACService
from atlas.tools.base import ToolArtifactPayload
from atlas.tools.models import ToolDefinitionRecord


class _SpyKnowledgeEmbedProvider(LLMProvider):
    provider_name = "gemini"
    deployment_scope = "cloud"

    def __init__(self) -> None:
        self.calls = 0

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
        self.calls += 1
        dims = output_dimensionality or 768
        vecs: list[list[float]] = []
        for text in texts:
            v = [0.01] * dims
            if "runbook" in text.lower() or "deploy" in text.lower():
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


def _wire_knowledge_env(client: AsyncClient, provider: LLMProvider) -> None:
    app = client._transport.app  # type: ignore[attr-defined]
    app.state.settings = app.state.settings.model_copy(
        update={
            "llm_default_provider": "gemini",
            "memory_cloud_embeddings_enabled": True,
            "memory_embedding_dimensions": 768,
        }
    )
    reg = ProviderRegistry()
    reg.register(provider)
    app.state.provider_registry = reg


async def _register_and_auth(
    client: AsyncClient, email: str, password: str = "StrongPass123!"
) -> tuple[str, dict[str, str], str]:
    res = await client.post(
        "/api/v1/auth/register",
        json={"email": email, "password": password, "full_name": email.split("@")[0]},
    )
    assert res.status_code == 201, res.text
    token = res.json()["access_token"]
    user_id = res.json()["user"]["id"]
    csrf = client.cookies.get("atlas_csrf_token", "")
    headers = {"Authorization": f"Bearer {token}", "X-CSRF-Token": csrf}
    return user_id, headers, csrf


async def _grant_role(engine: AsyncEngine, user_id: str, role_name: RoleName) -> None:
    factory = create_session_factory(engine)
    async with factory() as db:
        await RBACService.ensure_seeded(db)
        role = await db.scalar(sa.select(Role).where(Role.name == role_name.value))
        assert role is not None
        db.add(UserRole(user_id=uuid.UUID(user_id), role_id=role.id))
        await db.commit()


@pytest.mark.asyncio
async def test_knowledge_text_upload_csrf_escalation_reindex_and_delete(
    app_client: AsyncClient,
) -> None:
    spy = _SpyKnowledgeEmbedProvider()
    _wire_knowledge_env(app_client, spy)
    app = app_client._transport.app  # type: ignore[attr-defined]
    knowledge_dir = Path(app.state.settings.knowledge_dir)
    _, headers, _ = await _register_and_auth(app_client, "know-owner@example.com")

    # Opt in so internal docs receive 768-dim vectors.
    assert (
        await app_client.patch(
            "/api/v1/users/me/preferences",
            headers=headers,
            json={"data_sharing_opt_in": True},
        )
    ).status_code == 200

    # 1. Text ingest via JSON (inline indexed) + no-store cache header
    res = await app_client.post(
        "/api/v1/knowledge/documents",
        headers=headers,
        json={
            "title": "Deploy Runbook",
            "filename": "deploy.md",
            "content": "# Deploy\n\nRun blue-green rollout with api_key=leaksecret999999.",
            "data_classification": "internal",
            "tags": ["Ops", "deploy"],
        },
    )
    assert res.status_code == 201, res.text
    assert res.headers.get("cache-control") == "no-store"
    doc = res.json()
    assert doc["indexing_status"] == "ready"
    assert doc["chunk_count"] >= 1
    assert doc["tags"] == ["ops", "deploy"]

    chunks_res = await app_client.get(
        f"/api/v1/knowledge/documents/{doc['id']}/chunks",
        headers=headers,
    )
    assert chunks_res.status_code == 200
    chunk = chunks_res.json()["items"][0]
    assert "embedding" not in chunk
    assert chunk["has_embedding"] is True
    assert chunk["embedding_dimensions"] == 768
    assert "leaksecret999999" not in chunk["content"]
    assert "[REDACTED]" in chunk["content"]

    # 2. Multipart upload MUST enforce CSRF when auth cookie is present
    bearer_only = {"Authorization": headers["Authorization"]}
    csrf_fail = await app_client.post(
        "/api/v1/knowledge/documents/upload",
        headers=bearer_only,
        files={"file": ("notes.txt", b"Runbook notes", "text/plain")},
    )
    assert csrf_fail.status_code == 403
    assert csrf_fail.json()["error"]["code"] == "CSRF_VALIDATION_FAILED"

    # Valid CSRF + local_private MUST skip cloud embeddings
    calls_before = spy.calls
    upload_ok = await app_client.post(
        "/api/v1/knowledge/documents/upload",
        headers=headers,
        files={"file": ("../../evil/local.txt", b"Offline runbook notes", "text/plain")},
        data={"title": "Local Notes", "data_classification": "local_private", "tags": "local,ops"},
    )
    assert upload_ok.status_code == 201, upload_ok.text
    local_doc = upload_ok.json()
    assert spy.calls == calls_before
    assert local_doc["filename"] == "local.txt"
    assert local_doc["indexing_status"] == "ready_lexical_only"

    # 3. Escalating internal -> confidential purges chunk embeddings immediately
    esc_res = await app_client.patch(
        f"/api/v1/knowledge/documents/{doc['id']}",
        headers=headers,
        json={"data_classification": "confidential"},
    )
    assert esc_res.status_code == 200
    assert esc_res.json()["indexing_status"] == "ready_lexical_only"
    esc_chunks = await app_client.get(
        f"/api/v1/knowledge/documents/{doc['id']}/chunks",
        headers=headers,
    )
    assert esc_chunks.json()["items"][0]["has_embedding"] is False
    assert esc_chunks.json()["items"][0]["embedding_status"] == "skipped_policy"

    # 4. Reindex runs cleanly and respects new confidential policy (zero cloud calls)
    calls_before_reindex = spy.calls
    reindex_res = await app_client.post(
        f"/api/v1/knowledge/documents/{doc['id']}/reindex",
        headers=headers,
    )
    assert reindex_res.status_code == 200
    assert spy.calls == calls_before_reindex
    assert reindex_res.json()["indexing_status"] == "ready_lexical_only"

    # 5. Delete removes DB row + post-commit disk file
    stored_files = list(knowledge_dir.rglob(f"{doc['id']}_deploy.md"))
    assert len(stored_files) == 1
    del_res = await app_client.delete(
        f"/api/v1/knowledge/documents/{doc['id']}",
        headers=headers,
    )
    assert del_res.status_code == 200
    assert not stored_files[0].exists()
    assert (
        await app_client.get(f"/api/v1/knowledge/documents/{doc['id']}", headers=headers)
    ).status_code == 404


@pytest.mark.asyncio
async def test_knowledge_from_artifact_and_tamper_detection(
    app_client: AsyncClient, test_engine: AsyncEngine
) -> None:
    _wire_knowledge_env(app_client, _SpyKnowledgeEmbedProvider())
    app = app_client._transport.app  # type: ignore[attr-defined]
    uid_str, headers, _ = await _register_and_auth(app_client, "art-owner@example.com")
    _, other_headers, _ = await _register_and_auth(app_client, "art-other@example.com")

    uid = uuid.UUID(uid_str)
    factory = create_session_factory(test_engine)
    artifact_store = ArtifactStore(app.state.settings.artifacts_dir)
    async with factory() as db:
        tool = ToolDefinitionRecord(
            id=uuid.uuid4(),
            name="doc.generate",
            version="1.0.0",
            display_name="Doc Gen",
            description="Generate docs",
            category="document",
            input_schema={},
            output_schema={},
            schema_hash="h",
            default_risk_class="low",
            allowed_targets=["sandbox_python"],
            default_target="sandbox_python",
            required_permissions=["tools:execute"],
            timeout_seconds=30,
            max_timeout_seconds=60,
            max_output_bytes=65536,
        )
        execution = Execution(
            id=uuid.uuid4(),
            user_id=uid,
            tool_definition_id=tool.id,
            tool_name="doc.generate",
            tool_version="1.0.0",
            execution_location="sandbox_python",
            status="completed",
            autonomy_level="assisted",
            data_classification="internal",
            risk_class="low",
            attempt=1,
            input_hash="ih",
            input_key_version="v1",
            input_redacted_json={},
            input_purged_at=datetime.now(UTC),
            timeout_seconds=30,
        )
        db.add_all([tool, execution])
        await db.flush()
        saved = await artifact_store.save_artifacts(
            db,
            execution_id=execution.id,
            user_id=uid,
            payloads=[
                ToolArtifactPayload(
                    filename="report.md",
                    media_type="text/markdown",
                    content_bytes=b"# Analysis Report\n\nAll deployment metrics are healthy.",
                )
            ],
        )
        await db.commit()
        art_id = str(saved[0].id)

    # Foreign user gets 404 (F6)
    foreign_res = await app_client.post(
        f"/api/v1/knowledge/documents/from-artifact/{art_id}",
        headers=other_headers,
        json={"data_classification": "internal"},
    )
    assert foreign_res.status_code == 404

    # Clear shared client cookie jar so owner uses Bearer auth cleanly without cookie clobbering
    app_client.cookies.clear()

    # Owner ingests artifact successfully
    ing_res = await app_client.post(
        f"/api/v1/knowledge/documents/from-artifact/{art_id}",
        headers=headers,
        json={"title": "Saved Report", "data_classification": "internal"},
    )
    assert ing_res.status_code == 201, ing_res.text
    doc = ing_res.json()
    assert doc["source_type"] == "execution_artifact"
    assert doc["source_artifact_id"] == art_id
    assert doc["chunk_count"] == 1

    # Tampered knowledge file causes index_document to fail closed with DOCUMENT_INTEGRITY_ERROR
    knowledge_storage = KnowledgeStorage(app.state.settings.knowledge_dir)
    async with factory() as db:
        row = await db.scalar(
            sa.select(KnowledgeDocument).where(KnowledgeDocument.id == uuid.UUID(doc["id"]))
        )
        assert row is not None
        path = knowledge_storage.resolve_contained_path(row.storage_key)
        path.write_bytes(b"TAMPERED BY ATTACKER")
        indexed = await KnowledgeService.index_document(
            db,
            document_id=row.id,
            settings=app.state.settings,
            provider_registry=app.state.provider_registry,
            storage=knowledge_storage,
        )
        assert indexed is not None
        assert indexed.indexing_status == "failed"
        assert "SHA-256" in (indexed.error_message or "")


@pytest.mark.asyncio
async def test_knowledge_enqueue_hook_and_cross_tenant_isolation(
    app_client: AsyncClient, test_engine: AsyncEngine
) -> None:
    _wire_knowledge_env(app_client, _SpyKnowledgeEmbedProvider())
    app = app_client._transport.app  # type: ignore[attr-defined]
    enqueued: list[uuid.UUID] = []

    async def _fake_enqueue(doc_id: uuid.UUID) -> None:
        enqueued.append(doc_id)

    app.state.enqueue_knowledge_index = _fake_enqueue
    _, owner_headers, _ = await _register_and_auth(app_client, "doc-alice@example.com")
    _, bob_headers, _ = await _register_and_auth(app_client, "doc-bob@example.com")
    admin_id, admin_headers, _ = await _register_and_auth(app_client, "doc-admin@example.com")
    sa_id, sa_headers, _ = await _register_and_auth(app_client, "doc-sa@example.com")
    await _grant_role(test_engine, admin_id, RoleName.ADMIN)
    await _grant_role(test_engine, sa_id, RoleName.SUPER_ADMIN)
    app_client.cookies.clear()

    res = await app_client.post(
        "/api/v1/knowledge/documents",
        headers=owner_headers,
        json={"title": "Alice Spec", "filename": "spec.md", "content": "Confidential blueprint"},
    )
    assert res.status_code == 201
    doc_id = res.json()["id"]
    assert res.json()["indexing_status"] == "pending"
    assert enqueued == [uuid.UUID(doc_id)]

    # Cross-tenant isolation across USER, ADMIN, and SUPER_ADMIN (F6 404)
    for other_h in (bob_headers, admin_headers, sa_headers):
        assert (
            await app_client.get(f"/api/v1/knowledge/documents/{doc_id}", headers=other_h)
        ).status_code == 404
        assert (
            await app_client.get(f"/api/v1/knowledge/documents/{doc_id}/chunks", headers=other_h)
        ).status_code == 404
        assert (
            await app_client.patch(
                f"/api/v1/knowledge/documents/{doc_id}",
                headers=other_h,
                json={"title": "hijack"},
            )
        ).status_code == 404
        assert (
            await app_client.post(
                f"/api/v1/knowledge/documents/{doc_id}/reindex", headers=other_h
            )
        ).status_code == 404
        assert (
            await app_client.delete(f"/api/v1/knowledge/documents/{doc_id}", headers=other_h)
        ).status_code == 404

    factory = create_session_factory(test_engine)
    async with factory() as db:
        cnt = await db.scalar(sa.select(sa.func.count(DocumentChunk.id)))
        assert cnt == 0
