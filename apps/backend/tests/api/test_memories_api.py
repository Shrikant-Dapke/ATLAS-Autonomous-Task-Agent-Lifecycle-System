"""API tests for M6 /api/v1/memories CRUD, proposal governance, RBAC, F6 isolation, and GDPR."""

from __future__ import annotations

import uuid
from pathlib import Path

import pytest
import sqlalchemy as sa
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncEngine

from atlas.conversations.models import Conversation, ConversationMessage
from atlas.db.session import create_session_factory
from atlas.knowledge.models import DocumentChunk, KnowledgeDocument
from atlas.memory.models import Memory
from atlas.memory.service import MemoryService
from atlas.providers.base import (
    EmbeddingResponse,
    LLMProvider,
    LLMRequest,
    LLMResponse,
    ProviderHealth,
    SchemaT,
)
from atlas.providers.errors import ProviderUnavailableError
from atlas.providers.registry import ProviderRegistry
from atlas.rbac.models import Permission, Role, RolePermission, UserRole
from atlas.rbac.permissions import PermissionCode, RoleName
from atlas.rbac.service import RBACService
from atlas.tools.enums import DataClassification


class _DeterministicEmbedProvider(LLMProvider):
    provider_name = "gemini"
    deployment_scope = "cloud"

    def __init__(self, *, fail: bool = False) -> None:
        self.fail = fail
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
        if self.fail:
            raise ProviderUnavailableError("gemini", "provider down")
        dims = output_dimensionality or 768
        vectors: list[list[float]] = []
        for text in texts:
            vec = [0.01] * dims
            lower = text.lower()
            if "python" in lower or "fastapi" in lower:
                vec[0] = 1.0
            if "budget" in lower or "finance" in lower:
                vec[1] = 1.0
            vectors.append(vec)
        return EmbeddingResponse(
            provider=self.provider_name,
            model="gemini-embedding-001",
            embeddings=vectors,
            dimensions=dims,
        )

    async def health_check(self) -> ProviderHealth:
        return ProviderHealth(provider=self.provider_name, healthy=not self.fail)


def _wire_provider(client: AsyncClient, provider: LLMProvider) -> None:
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
) -> tuple[str, dict[str, str]]:
    res = await client.post(
        "/api/v1/auth/register",
        json={"email": email, "password": password, "full_name": email.split("@")[0]},
    )
    assert res.status_code == 201, res.text
    token = res.json()["access_token"]
    user_id = res.json()["user"]["id"]
    return user_id, {"Authorization": f"Bearer {token}"}


async def _grant_role(engine: AsyncEngine, user_id: str, role_name: RoleName) -> None:
    factory = create_session_factory(engine)
    async with factory() as db:
        await RBACService.ensure_seeded(db)
        role = await db.scalar(sa.select(Role).where(Role.name == role_name.value))
        assert role is not None
        db.add(UserRole(user_id=uuid.UUID(user_id), role_id=role.id))
        await db.commit()


@pytest.mark.asyncio
async def test_memory_crud_privacy_escalation_and_secret_scrub(app_client: AsyncClient) -> None:
    spy = _DeterministicEmbedProvider()
    _wire_provider(app_client, spy)
    _, headers = await _register_and_auth(app_client, "mem-owner@example.com")

    # Opt in to cloud context sharing so internal memories receive 768-dim vectors.
    pref_res = await app_client.patch(
        "/api/v1/users/me/preferences",
        headers=headers,
        json={"data_sharing_opt_in": True},
    )
    assert pref_res.status_code == 200

    # Create internal memory with inline secret -> scrubbed + embedded (no raw vector returned!)
    create_res = await app_client.post(
        "/api/v1/memories",
        headers=headers,
        json={
            "memory_type": "semantic",
            "title": "Python API Note",
            "content": "Prefer FastAPI async endpoints; never store api_key=secretvalue987654",
            "data_classification": "internal",
            "tags": ["Python", "python", "FastAPI"],
        },
    )
    assert create_res.status_code == 201, create_res.text
    mem = create_res.json()
    assert "embedding" not in mem
    assert mem["has_embedding"] is True
    assert mem["embedding_dimensions"] == 768
    assert mem["embedding_model"] == "gemini-embedding-001"
    assert mem["embedding_status"] == "ready"
    assert mem["trust_level"] == "verified"
    assert mem["status"] == "active"
    assert mem["tags"] == ["python", "fastapi"]
    assert "secretvalue987654" not in mem["content"]
    assert "[REDACTED]" in mem["content"]
    assert mem["metadata"]["secrets_redacted"] is True

    # Search uses hybrid mode with RRF
    search_res = await app_client.post(
        "/api/v1/memories/search",
        headers=headers,
        json={"query": "python fastapi", "limit": 5},
    )
    assert search_res.status_code == 200, search_res.text
    sdata = search_res.json()
    assert sdata["retrieval_mode"] == "hybrid"
    assert sdata["hits"][0]["id"] == mem["id"]
    assert sdata["hits"][0]["vector_score"] is not None
    assert sdata["hits"][0]["rrf_score"] > 0

    # Escalate classification internal -> local_private => embedding MUST be purged immediately
    esc_res = await app_client.patch(
        f"/api/v1/memories/{mem['id']}",
        headers=headers,
        json={"data_classification": "local_private"},
    )
    assert esc_res.status_code == 200, esc_res.text
    esc = esc_res.json()
    assert esc["data_classification"] == "local_private"
    assert esc["has_embedding"] is False
    assert esc["embedding_status"] == "skipped_policy"
    assert esc["embedding_model"] is None

    # Searching strictly local_private never calls cloud provider and degrades to lexical_only
    calls_before = spy.calls
    local_search = await app_client.post(
        "/api/v1/memories/search",
        headers=headers,
        json={"query": "fastapi", "data_classifications": ["local_private"]},
    )
    assert local_search.status_code == 200
    assert spy.calls == calls_before
    assert local_search.json()["retrieval_mode"] == "lexical_only"
    assert local_search.json()["hits"][0]["id"] == mem["id"]

    # Delete hard-removes memory
    del_res = await app_client.delete(f"/api/v1/memories/{mem['id']}", headers=headers)
    assert del_res.status_code == 200
    assert del_res.json()["status"] == "deleted"
    assert (
        await app_client.get(f"/api/v1/memories/{mem['id']}", headers=headers)
    ).status_code == 404


@pytest.mark.asyncio
async def test_proposed_memory_workflow_and_no_auto_injection(
    app_client: AsyncClient, test_engine: AsyncEngine
) -> None:
    _wire_provider(app_client, _DeterministicEmbedProvider())
    user_id, headers = await _register_and_auth(app_client, "reviewer@example.com")
    await app_client.patch(
        "/api/v1/users/me/preferences",
        headers=headers,
        json={"data_sharing_opt_in": True},
    )

    factory = create_session_factory(test_engine)
    async with factory() as db:
        prop1 = await MemoryService.create_proposed_memory(
            db,
            user_id=uuid.UUID(user_id),
            memory_type="preference",
            title="Report Style",
            content="Always include executive budget summary tables.",
            data_classification=DataClassification.INTERNAL,
        )
        prop2 = await MemoryService.create_proposed_memory(
            db,
            user_id=uuid.UUID(user_id),
            memory_type="semantic",
            title="Bad Inference",
            content="User wants random fictional budget figures.",
            data_classification=DataClassification.INTERNAL,
        )
        await db.commit()
        p1_id, p2_id = str(prop1.id), str(prop2.id)

    # Proposed memories are NEVER returned by search
    pre_search = await app_client.post(
        "/api/v1/memories/search",
        headers=headers,
        json={"query": "budget"},
    )
    assert pre_search.status_code == 200
    assert pre_search.json()["hits"] == []

    # PATCH cannot bypass approve workflow
    bypass = await app_client.patch(
        f"/api/v1/memories/{p1_id}",
        headers=headers,
        json={"status": "active"},
    )
    assert bypass.status_code == 409

    # Approve p1 -> becomes active, verified, and embedded
    approved = await app_client.post(f"/api/v1/memories/{p1_id}/approve", headers=headers)
    assert approved.status_code == 200, approved.text
    assert approved.json()["status"] == "active"
    assert approved.json()["trust_level"] == "verified"
    assert approved.json()["has_embedding"] is True

    # Reject p2 -> rejected and non-editable
    rejected = await app_client.post(f"/api/v1/memories/{p2_id}/reject", headers=headers)
    assert rejected.status_code == 200
    assert rejected.json()["status"] == "rejected"
    assert (
        await app_client.patch(
            f"/api/v1/memories/{p2_id}",
            headers=headers,
            json={"content": "Should fail"},
        )
    ).status_code == 409

    # Search now returns ONLY approved p1
    post_search = await app_client.post(
        "/api/v1/memories/search",
        headers=headers,
        json={"query": "budget"},
    )
    assert post_search.status_code == 200
    hit_ids = [h["id"] for h in post_search.json()["hits"]]
    assert hit_ids == [p1_id]


@pytest.mark.asyncio
async def test_cross_tenant_isolation_including_admin_and_super_admin(
    app_client: AsyncClient, test_engine: AsyncEngine
) -> None:
    _wire_provider(app_client, _DeterministicEmbedProvider())
    _, owner_headers = await _register_and_auth(app_client, "alice@example.com")
    _, bob_headers = await _register_and_auth(app_client, "bob@example.com")
    admin_id, admin_headers = await _register_and_auth(app_client, "admin@example.com")
    sa_id, sa_headers = await _register_and_auth(app_client, "sa@example.com")
    await _grant_role(test_engine, admin_id, RoleName.ADMIN)
    await _grant_role(test_engine, sa_id, RoleName.SUPER_ADMIN)

    created = await app_client.post(
        "/api/v1/memories",
        headers=owner_headers,
        json={"memory_type": "semantic", "content": "Alice private roadmap secret project"},
    )
    assert created.status_code == 201
    mem_id = created.json()["id"]

    # Every other user — including ADMIN and SUPER_ADMIN — receives 404 (F6) and zero search hits
    for other_headers in (bob_headers, admin_headers, sa_headers):
        assert (
            await app_client.get(f"/api/v1/memories/{mem_id}", headers=other_headers)
        ).status_code == 404
        assert (
            await app_client.patch(
                f"/api/v1/memories/{mem_id}",
                headers=other_headers,
                json={"content": "tamper"},
            )
        ).status_code == 404
        assert (
            await app_client.delete(f"/api/v1/memories/{mem_id}", headers=other_headers)
        ).status_code == 404
        search = await app_client.post(
            "/api/v1/memories/search",
            headers=other_headers,
            json={"query": "Alice roadmap secret"},
        )
        assert search.status_code == 200
        assert search.json()["hits"] == []


@pytest.mark.asyncio
async def test_include_knowledge_requires_knowledge_read_permission(
    app_client: AsyncClient, test_engine: AsyncEngine
) -> None:
    _wire_provider(app_client, _DeterministicEmbedProvider())
    user_id, headers = await _register_and_auth(app_client, "limited-mem@example.com")

    # Replace user's role permissions with a custom role having memories:read:own ONLY
    factory = create_session_factory(test_engine)
    async with factory() as db:
        await RBACService.ensure_seeded(db)
        await db.execute(sa.delete(UserRole).where(UserRole.user_id == uuid.UUID(user_id)))
        custom_role = Role(id=uuid.uuid4(), name="MEM_ONLY", description="test", is_system=False)
        db.add(custom_role)
        await db.flush()
        perm = await db.scalar(
            sa.select(Permission).where(Permission.code == PermissionCode.MEMORIES_READ_OWN.value)
        )
        assert perm is not None
        db.add(RolePermission(role_id=custom_role.id, permission_id=perm.id))
        db.add(UserRole(user_id=uuid.UUID(user_id), role_id=custom_role.id))
        await db.commit()

    denied = await app_client.post(
        "/api/v1/memories/search",
        headers=headers,
        json={"query": "architecture", "include_knowledge": True},
    )
    assert denied.status_code == 403


@pytest.mark.asyncio
async def test_gdpr_self_delete_and_admin_delete_purge_m6_data_and_files(
    app_client: AsyncClient, test_engine: AsyncEngine
) -> None:
    _wire_provider(app_client, _DeterministicEmbedProvider())
    app = app_client._transport.app  # type: ignore[attr-defined]
    knowledge_dir = Path(app.state.settings.knowledge_dir)
    knowledge_dir.mkdir(parents=True, exist_ok=True)

    async def _seed_user_m6(uid_str: str) -> Path:
        uid = uuid.UUID(uid_str)
        user_file = knowledge_dir / uid_str / "secret-doc.txt"
        user_file.parent.mkdir(parents=True, exist_ok=True)
        user_file.write_text("confidential knowledge", encoding="utf-8")

        factory = create_session_factory(test_engine)
        async with factory() as db:
            conv = Conversation(id=uuid.uuid4(), user_id=uid, title="Chat", metadata_json={})
            doc = KnowledgeDocument(
                id=uuid.uuid4(),
                user_id=uid,
                title="Secret Doc",
                filename="secret-doc.txt",
                media_type="text/plain",
                source_type="text",
                storage_key=f"{uid_str}/secret-doc.txt",
                sha256="abc",
                size_bytes=22,
                indexing_status="ready_lexical_only",
                chunk_count=1,
                tags=[],
                metadata_json={},
            )
            db.add_all([conv, doc])
            await db.flush()
            db.add(
                ConversationMessage(
                    id=uuid.uuid4(),
                    conversation_id=conv.id,
                    user_id=uid,
                    sequence=1,
                    role="user",
                    content="hello",
                    metadata_json={},
                )
            )
            db.add(
                DocumentChunk(
                    id=uuid.uuid4(),
                    document_id=doc.id,
                    user_id=uid,
                    chunk_index=0,
                    content="chunk text",
                    char_count=10,
                    sha256="def",
                    data_classification="internal",
                    metadata_json={},
                    embedding_status="skipped_policy",
                )
            )
            db.add(
                Memory(
                    id=uuid.uuid4(),
                    user_id=uid,
                    memory_type="semantic",
                    status="active",
                    trust_level="verified",
                    data_classification="internal",
                    content="User memory to purge",
                    content_hash="h",
                    tags=[],
                    metadata_json={},
                    source_type="user",
                    confidence=1.0,
                    embedding_status="skipped_policy",
                )
            )
            await db.commit()
        return user_file

    # 1. Self-service immediate delete (preserving cookie-backed CSRF protection)
    self_id, self_headers = await _register_and_auth(app_client, "gdpr-self@example.com")
    csrf_token = app_client.cookies.get("atlas_csrf_token", "")
    self_file = await _seed_user_m6(self_id)
    del_self = await app_client.post(
        "/api/v1/users/me/delete",
        headers={**self_headers, "X-CSRF-Token": csrf_token},
        json={
            "password": "StrongPass123!",
            "confirmation": "DELETE MY ACCOUNT",
            "immediate": True,
        },
    )
    assert del_self.status_code == 200, del_self.text
    assert not self_file.exists()

    # 2. Admin delete user
    target_id, _ = await _register_and_auth(app_client, "gdpr-target@example.com")
    target_file = await _seed_user_m6(target_id)
    sa_id, sa_headers = await _register_and_auth(app_client, "gdpr-sa@example.com")
    await _grant_role(test_engine, sa_id, RoleName.SUPER_ADMIN)
    del_admin = await app_client.delete(f"/api/v1/admin/users/{target_id}", headers=sa_headers)
    assert del_admin.status_code == 200, del_admin.text
    assert not target_file.exists()

    factory = create_session_factory(test_engine)
    async with factory() as db:
        for uid_str in (self_id, target_id):
            uid = uuid.UUID(uid_str)
            for model in (
                Memory,
                Conversation,
                ConversationMessage,
                KnowledgeDocument,
                DocumentChunk,
            ):
                count = await db.scalar(
                    sa.select(sa.func.count(model.id)).where(model.user_id == uid)
                )
                assert count == 0
