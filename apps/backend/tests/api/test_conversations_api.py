"""API tests for M6 /api/v1/conversations, sequencing, CSRF, isolation, and task links."""

from __future__ import annotations

import uuid

import pytest
import sqlalchemy as sa
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncEngine

from atlas.audit.models import AuditLog
from atlas.conversations.models import ConversationMessage
from atlas.db.session import create_session_factory
from atlas.memory.models import Memory
from atlas.rbac.models import Role, UserRole
from atlas.rbac.permissions import RoleName
from atlas.rbac.service import RBACService
from atlas.tasks.models import Task


async def _register_user(
    client: AsyncClient, email: str, password: str = "StrongPass123!"
) -> tuple[str, dict[str, str], dict[str, str]]:
    client.cookies.clear()
    res = await client.post(
        "/api/v1/auth/register",
        json={"email": email, "password": password, "full_name": email.split("@")[0]},
    )
    assert res.status_code == 201, res.text
    token = res.json()["access_token"]
    user_id = res.json()["user"]["id"]
    cookie_map = dict(client.cookies.items())
    client.cookies.clear()
    cookie_header = "; ".join(f"{k}={v}" for k, v in cookie_map.items())
    csrf = cookie_map.get("atlas_csrf_token", "")
    headers = {
        "Authorization": f"Bearer {token}",
        "X-CSRF-Token": csrf,
        "Cookie": cookie_header,
    }
    no_csrf_headers = {
        "Authorization": f"Bearer {token}",
        "Cookie": cookie_header,
    }
    return user_id, headers, no_csrf_headers


async def _grant_role(engine: AsyncEngine, user_id: str, role_name: RoleName) -> None:
    factory = create_session_factory(engine)
    async with factory() as db:
        await RBACService.ensure_seeded(db)
        role = await db.scalar(sa.select(Role).where(Role.name == role_name.value))
        assert role is not None
        db.add(UserRole(user_id=uuid.UUID(user_id), role_id=role.id))
        await db.commit()


@pytest.mark.asyncio
async def test_conversation_crud_headers_csrf_and_audit_privacy(
    app_client: AsyncClient,
) -> None:
    app = app_client._transport.app  # type: ignore[attr-defined]
    engine: AsyncEngine = app.state.db_engine
    _, headers, no_csrf_headers = await _register_user(app_client, "conv-owner@example.com")

    # Cookie present without X-CSRF-Token must fail closed on POST /conversations.
    csrf_fail = await app_client.post(
        "/api/v1/conversations",
        json={"title": "Blocked thread"},
        headers=no_csrf_headers,
    )
    assert csrf_fail.status_code == 403
    assert csrf_fail.json()["error"]["code"] == "CSRF_VALIDATION_FAILED"

    # Create succeeds with CSRF header and returns Cache-Control: no-store.
    created_res = await app_client.post(
        "/api/v1/conversations",
        json={
            "title": "Architecture Planning",
            "data_classification": "local_private",
            "metadata": {"source": "api-test"},
        },
        headers=headers,
    )
    assert created_res.status_code == 201, created_res.text
    assert created_res.headers.get("cache-control") == "no-store"
    assert created_res.headers.get("pragma") == "no-cache"
    conv = created_res.json()
    conv_id = conv["id"]
    assert conv["status"] == "active"
    assert conv["data_classification"] == "local_private"
    assert conv["message_count"] == 0
    assert conv["linked_task_count"] == 0
    assert conv["last_message_at"] is None

    # Create second conversation to test filtering and literal LIKE escaping.
    res_two = await app_client.post(
        "/api/v1/conversations",
        json={"title": "100% Release Notes_v2", "data_classification": "internal"},
        headers=headers,
    )
    assert res_two.status_code == 201, res_two.text

    list_all = await app_client.get("/api/v1/conversations", headers=headers)
    assert list_all.status_code == 200
    assert list_all.headers.get("cache-control") == "no-store"
    assert list_all.json()["total"] == 2

    list_private = await app_client.get(
        "/api/v1/conversations?data_classification=local_private",
        headers=headers,
    )
    assert list_private.status_code == 200
    assert [item["id"] for item in list_private.json()["items"]] == [conv_id]

    list_escaped = await app_client.get(
        "/api/v1/conversations?q=100%25",
        headers=headers,
    )
    assert list_escaped.status_code == 200
    assert list_escaped.json()["total"] == 1
    assert list_escaped.json()["items"][0]["title"] == "100% Release Notes_v2"

    # Append messages (user, assistant, system) and verify CSRF enforcement.
    msg_csrf_fail = await app_client.post(
        f"/api/v1/conversations/{conv_id}/messages",
        json={"role": "user", "content": "Secret phrase alpha-9988"},
        headers=no_csrf_headers,
    )
    assert msg_csrf_fail.status_code == 403
    assert msg_csrf_fail.json()["error"]["code"] == "CSRF_VALIDATION_FAILED"

    secret_text = "ULTRA_SENSITIVE_CONVERSATION_BODY_TOKEN_42"
    m1 = await app_client.post(
        f"/api/v1/conversations/{conv_id}/messages",
        json={"role": "user", "content": secret_text},
        headers=headers,
    )
    m2 = await app_client.post(
        f"/api/v1/conversations/{conv_id}/messages",
        json={"role": "assistant", "content": "Acknowledged."},
        headers=headers,
    )
    m3 = await app_client.post(
        f"/api/v1/conversations/{conv_id}/messages",
        json={"role": "system", "content": "Context marker"},
        headers=headers,
    )
    assert m1.status_code == 201 and m1.json()["sequence"] == 1
    assert m2.status_code == 201 and m2.json()["sequence"] == 2
    assert m3.status_code == 201 and m3.json()["sequence"] == 3

    # Verify strict ascending order and after_sequence filtering.
    msgs_all = await app_client.get(
        f"/api/v1/conversations/{conv_id}/messages",
        headers=headers,
    )
    assert msgs_all.status_code == 200
    assert [m["sequence"] for m in msgs_all.json()["items"]] == [1, 2, 3]

    msgs_after = await app_client.get(
        f"/api/v1/conversations/{conv_id}/messages?after_sequence=1",
        headers=headers,
    )
    assert msgs_after.status_code == 200
    assert [m["sequence"] for m in msgs_after.json()["items"]] == [2, 3]

    # Verify GET reflects updated counts and last_message_at.
    detail = await app_client.get(
        f"/api/v1/conversations/{conv_id}",
        headers=headers,
    )
    assert detail.status_code == 200
    assert detail.json()["message_count"] == 3
    assert detail.json()["last_message_at"] is not None

    # Audit logs must never contain raw conversation message content.
    factory = create_session_factory(engine)
    async with factory() as db:
        entries = list(
            (
                await db.scalars(
                    sa.select(AuditLog).where(AuditLog.action == "conversation.message_created")
                )
            ).all()
        )
        assert len(entries) == 3
        for entry in entries:
            assert secret_text not in str(entry.metadata_json)
            assert "content_length" in (entry.metadata_json or {})

    # PATCH requires CSRF; archive rejects appends; unarchive restores appends.
    patch_csrf_fail = await app_client.patch(
        f"/api/v1/conversations/{conv_id}",
        json={"status": "archived"},
        headers=no_csrf_headers,
    )
    assert patch_csrf_fail.status_code == 403
    assert patch_csrf_fail.json()["error"]["code"] == "CSRF_VALIDATION_FAILED"

    archived = await app_client.patch(
        f"/api/v1/conversations/{conv_id}",
        json={"title": "Architecture Planning (Done)", "status": "archived"},
        headers=headers,
    )
    assert archived.status_code == 200
    assert archived.json()["status"] == "archived"

    blocked_append = await app_client.post(
        f"/api/v1/conversations/{conv_id}/messages",
        json={"role": "user", "content": "Should be rejected"},
        headers=headers,
    )
    assert blocked_append.status_code == 409
    assert blocked_append.json()["error"]["code"] == "CONVERSATION_ARCHIVED"

    blocked_task = await app_client.post(
        "/api/v1/tasks",
        json={
            "objective": "Link task to archived conversation",
            "conversation_id": conv_id,
        },
        headers=headers,
    )
    assert blocked_task.status_code == 409
    assert blocked_task.json()["error"]["code"] == "CONVERSATION_ARCHIVED"

    reopened = await app_client.patch(
        f"/api/v1/conversations/{conv_id}",
        json={"status": "active"},
        headers=headers,
    )
    assert reopened.status_code == 200
    assert reopened.json()["status"] == "active"

    # DELETE requires CSRF.
    del_csrf_fail = await app_client.delete(
        f"/api/v1/conversations/{conv_id}",
        headers=no_csrf_headers,
    )
    assert del_csrf_fail.status_code == 403
    assert del_csrf_fail.json()["error"]["code"] == "CSRF_VALIDATION_FAILED"

    del_ok = await app_client.delete(
        f"/api/v1/conversations/{conv_id}",
        headers=headers,
    )
    assert del_ok.status_code == 200
    assert del_ok.json() == {"deleted": True, "conversation_id": conv_id}

    gone = await app_client.get(
        f"/api/v1/conversations/{conv_id}",
        headers=headers,
    )
    assert gone.status_code == 404
    assert gone.json()["error"]["code"] == "CONVERSATION_NOT_FOUND"


@pytest.mark.asyncio
async def test_conversation_task_memory_linking_and_delete_set_null(
    app_client: AsyncClient,
) -> None:
    app = app_client._transport.app  # type: ignore[attr-defined]
    engine: AsyncEngine = app.state.db_engine

    _, h_a, _ = await _register_user(app_client, "link-a@example.com")
    _, h_b, _ = await _register_user(app_client, "link-b@example.com")

    conv_res = await app_client.post(
        "/api/v1/conversations",
        json={"title": "Release Ops Thread"},
        headers=h_a,
    )
    assert conv_res.status_code == 201
    conv_id = conv_res.json()["id"]

    # Task B created by user B cannot link to user A's conversation (F6 404).
    foreign_link = await app_client.post(
        "/api/v1/tasks",
        json={"objective": "Attempt foreign conversation link", "conversation_id": conv_id},
        headers=h_b,
    )
    assert foreign_link.status_code == 404
    assert foreign_link.json()["error"]["code"] == "CONVERSATION_NOT_FOUND"

    # Task A created by user A links cleanly.
    task_a_res = await app_client.post(
        "/api/v1/tasks",
        json={"objective": "Deploy release candidate safely", "conversation_id": conv_id},
        headers=h_a,
    )
    assert task_a_res.status_code == 201, task_a_res.text
    task_a_id = task_a_res.json()["id"]
    assert task_a_res.json()["conversation_id"] == conv_id

    # Task B created by user B cannot be linked from user A's message (F6 404).
    task_b_res = await app_client.post(
        "/api/v1/tasks",
        json={"objective": "User B private task"},
        headers=h_b,
    )
    assert task_b_res.status_code == 201
    task_b_id = task_b_res.json()["id"]

    bad_msg_task = await app_client.post(
        f"/api/v1/conversations/{conv_id}/messages",
        json={"role": "assistant", "content": "Linking wrong task", "linked_task_id": task_b_id},
        headers=h_a,
    )
    assert bad_msg_task.status_code == 404
    assert bad_msg_task.json()["error"]["code"] == "TASK_NOT_FOUND"

    # Linking user A's own task succeeds.
    good_msg = await app_client.post(
        f"/api/v1/conversations/{conv_id}/messages",
        json={"role": "assistant", "content": "Created task.", "linked_task_id": task_a_id},
        headers=h_a,
    )
    assert good_msg.status_code == 201
    assert good_msg.json()["linked_task_id"] == task_a_id

    # GET /api/v1/tasks?conversation_id=<id> returns only linked task.
    tasks_filtered = await app_client.get(
        f"/api/v1/tasks?conversation_id={conv_id}",
        headers=h_a,
    )
    assert tasks_filtered.status_code == 200
    assert [t["id"] for t in tasks_filtered.json()["items"]] == [task_a_id]

    detail = await app_client.get(f"/api/v1/conversations/{conv_id}", headers=h_a)
    assert detail.json()["linked_task_count"] == 1
    assert detail.json()["message_count"] == 1

    # Conversation-scoped memory retrieval integration.
    mem_res = await app_client.post(
        "/api/v1/memories",
        json={
            "memory_type": "conversational",
            "title": "Rollout note",
            "content": "Always run canary checks before promoting release candidate.",
            "source_conversation_id": conv_id,
            "data_classification": "internal",
        },
        headers=h_a,
    )
    assert mem_res.status_code == 201, mem_res.text
    mem_id = mem_res.json()["id"]

    other_mem = await app_client.post(
        "/api/v1/memories",
        json={
            "memory_type": "semantic",
            "title": "Unrelated canary",
            "content": "Canary checks for unrelated service.",
            "data_classification": "internal",
        },
        headers=h_a,
    )
    assert other_mem.status_code == 201

    search_res = await app_client.post(
        "/api/v1/memories/search",
        json={"query": "canary checks", "source_conversation_id": conv_id},
        headers=h_a,
    )
    assert search_res.status_code == 200
    assert [hit["id"] for hit in search_res.json()["hits"]] == [mem_id]

    # Deleting the conversation preserves task & memory with NULL FK and removes messages.
    del_res = await app_client.delete(
        f"/api/v1/conversations/{conv_id}",
        headers=h_a,
    )
    assert del_res.status_code == 200

    factory = create_session_factory(engine)
    async with factory() as db:
        task_row = await db.scalar(sa.select(Task).where(Task.id == uuid.UUID(task_a_id)))
        assert task_row is not None
        assert task_row.conversation_id is None

        mem_row = await db.scalar(sa.select(Memory).where(Memory.id == uuid.UUID(mem_id)))
        assert mem_row is not None
        assert mem_row.source_conversation_id is None

        remaining_msgs = await db.scalar(
            sa.select(sa.func.count(ConversationMessage.id)).where(
                ConversationMessage.conversation_id == uuid.UUID(conv_id)
            )
        )
        assert remaining_msgs == 0


@pytest.mark.asyncio
async def test_conversation_cross_tenant_isolation_and_validation(
    app_client: AsyncClient,
) -> None:
    app = app_client._transport.app  # type: ignore[attr-defined]
    engine: AsyncEngine = app.state.db_engine

    _, h_owner, _ = await _register_user(app_client, "iso-owner@example.com")
    _, h_user, _ = await _register_user(app_client, "iso-user@example.com")
    admin_id, h_admin, _ = await _register_user(app_client, "iso-admin@example.com")
    super_id, h_super, _ = await _register_user(app_client, "iso-super@example.com")
    await _grant_role(engine, admin_id, RoleName.ADMIN)
    await _grant_role(engine, super_id, RoleName.SUPER_ADMIN)

    # Validation checks (422).
    for bad_payload in (
        {"title": "   "},
        {"title": "Valid", "metadata": {"blob": "x" * 17_000}},
    ):
        bad = await app_client.post(
            "/api/v1/conversations",
            json=bad_payload,
            headers=h_owner,
        )
        assert bad.status_code == 422, bad.text

    created = await app_client.post(
        "/api/v1/conversations",
        json={"title": "Private Thread"},
        headers=h_owner,
    )
    assert created.status_code == 201
    conv_id = created.json()["id"]

    for bad_msg in (
        {"role": "user", "content": "   "},
        {"role": "tool", "content": "invalid role"},
    ):
        bad = await app_client.post(
            f"/api/v1/conversations/{conv_id}/messages",
            json=bad_msg,
            headers=h_owner,
        )
        assert bad.status_code == 422, bad.text

    # USER, ADMIN, and SUPER_ADMIN must all get identical F6 404 on foreign conversations.
    for other_headers in (h_user, h_admin, h_super):
        listed = await app_client.get("/api/v1/conversations", headers=other_headers)
        assert listed.status_code == 200
        assert listed.json()["total"] == 0

        for method, url, body in (
            ("GET", f"/api/v1/conversations/{conv_id}", None),
            ("PATCH", f"/api/v1/conversations/{conv_id}", {"title": "Hijacked"}),
            ("DELETE", f"/api/v1/conversations/{conv_id}", None),
            ("GET", f"/api/v1/conversations/{conv_id}/messages", None),
            (
                "POST",
                f"/api/v1/conversations/{conv_id}/messages",
                {"role": "user", "content": "Injected"},
            ),
        ):
            res = await app_client.request(method, url, json=body, headers=other_headers)
            assert res.status_code == 404, (method, url, res.text)
            assert res.json()["error"]["code"] == "CONVERSATION_NOT_FOUND"
