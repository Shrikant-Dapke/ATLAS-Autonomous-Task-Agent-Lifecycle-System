"""API, RBAC, own-scope isolation, filter & D-M5-9 idempotency tests for M5 Wave 1."""

from __future__ import annotations

import asyncio
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
import sqlalchemy as sa
from httpx import AsyncClient
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine

from atlas.api.deps import AuthContext
from atlas.approvals.models import Approval
from atlas.auth.models import User
from atlas.bridge.manager import BridgeConnectionManager
from atlas.core.config import Settings
from atlas.core.errors import ConflictError
from atlas.db.session import create_session_factory
from atlas.execution.models import Execution
from atlas.rbac.models import Permission, Role, RolePermission, UserRole
from atlas.rbac.permissions import PermissionCode, RoleName
from atlas.rbac.service import RBACService
from atlas.tasks.models import Task
from atlas.tasks.schemas import CreateTaskRequest
from atlas.tasks.service import TaskOrchestratorService
from atlas.tools.enums import ApprovalStatus, ExecutionStatus
from atlas.tools.registry import ToolRegistry


async def _register_user(client: AsyncClient, email: str) -> tuple[str, dict[str, str]]:
    res = await client.post(
        "/api/v1/auth/desktop/register",
        json={"email": email, "password": "StrongPassword123!", "device_name": "Wave1Box"},
        headers={"X-ATLAS-Desktop-Client": "electron-ipc"},
    )
    assert res.status_code == 201, res.text
    data = res.json()
    return data["user"]["id"], {
        "Authorization": f"Bearer {data['access_token']}",
        "X-ATLAS-Desktop-Client": "electron-ipc",
    }


async def _assign_role(engine: AsyncEngine, user_id: str, role_name: RoleName) -> None:
    factory = create_session_factory(engine)
    async with factory() as db:
        await RBACService.ensure_seeded(db)
        role = await db.scalar(sa.select(Role).where(Role.name == role_name.value))
        assert role is not None
        db.add(UserRole(user_id=uuid.UUID(user_id), role_id=role.id))
        await db.commit()


async def _replace_with_custom_role(
    engine: AsyncEngine, user_id: str, perm_codes: list[str]
) -> None:
    uid = uuid.UUID(user_id)
    factory = create_session_factory(engine)
    async with factory() as db:
        await RBACService.ensure_seeded(db)
        await db.execute(sa.delete(UserRole).where(UserRole.user_id == uid))
        role = Role(
            name=f"CUSTOM_{uuid.uuid4().hex[:8]}",
            description="Wave 1 custom role",
            is_system=False,
        )
        db.add(role)
        await db.flush()
        for code in perm_codes:
            perm = await db.scalar(sa.select(Permission).where(Permission.code == code))
            assert perm is not None, f"Missing permission {code}"
            db.add(RolePermission(role_id=role.id, permission_id=perm.id))
        db.add(UserRole(user_id=uid, role_id=role.id))
        await db.commit()


@pytest.mark.asyncio
async def test_dashboard_summary_api_auth_rbac_own_scope_and_expiry(
    app_client: AsyncClient, test_engine: AsyncEngine
) -> None:
    # 401 unauthenticated
    anon = await app_client.get("/api/v1/dashboard/summary")
    assert anon.status_code == 401

    owner_id, owner_hdr = await _register_user(app_client, "w1-owner@example.com")
    admin_id, admin_hdr = await _register_user(app_client, "w1-admin@example.com")
    await _assign_role(test_engine, admin_id, RoleName.SUPER_ADMIN)

    limited_id, limited_hdr = await _register_user(app_client, "w1-limited@example.com")
    await _replace_with_custom_role(
        test_engine, limited_id, [PermissionCode.TASKS_READ_OWN.value]
    )
    none_id, none_hdr = await _register_user(app_client, "w1-none@example.com")
    await _replace_with_custom_role(test_engine, none_id, [])

    # 403 without tasks:read:own
    forbidden = await app_client.get("/api/v1/dashboard/summary", headers=none_hdr)
    assert forbidden.status_code == 403

    # Custom role with only tasks:read:own receives null approvals/executions blocks
    limited = await app_client.get("/api/v1/dashboard/summary", headers=limited_hdr)
    assert limited.status_code == 200, limited.text
    limited_body = limited.json()
    assert limited_body["tasks"]["active_total"] == 0
    assert limited_body["approvals"] is None
    assert limited_body["executions"] is None

    # Seed owner task, execution, future pending approval, and overdue pending approval
    t_res = await app_client.post(
        "/api/v1/tasks",
        headers=owner_hdr,
        json={"objective": "Owner dashboard summary test task"},
    )
    assert t_res.status_code == 201
    factory = create_session_factory(test_engine)
    async with factory() as db:
        tool_rows = await ToolRegistry(bridge_manager=BridgeConnectionManager()).sync_to_db(db)
        tool_def = tool_rows[0]
        now = datetime.now(UTC)
        ex1 = Execution(
            user_id=uuid.UUID(owner_id),
            task_id=uuid.UUID(t_res.json()["id"]),
            tool_definition_id=tool_def.id,
            tool_name=tool_def.name,
            tool_version=tool_def.version,
            execution_location="sandbox_python",
            status=ExecutionStatus.AWAITING_APPROVAL.value,
            autonomy_level="assisted",
            data_classification="internal",
            risk_class="high",
            attempt=1,
            input_hash="1" * 64,
            input_ciphertext=b"cipher",
            input_key_version="derived:v1",
            input_redacted_json={},
            timeout_seconds=30,
        )
        ex2 = Execution(
            user_id=uuid.UUID(owner_id),
            tool_definition_id=tool_def.id,
            tool_name=tool_def.name,
            tool_version=tool_def.version,
            execution_location="sandbox_python",
            status=ExecutionStatus.AWAITING_APPROVAL.value,
            autonomy_level="assisted",
            data_classification="internal",
            risk_class="high",
            attempt=1,
            input_hash="2" * 64,
            input_ciphertext=b"cipher",
            input_key_version="derived:v1",
            input_redacted_json={},
            timeout_seconds=30,
        )
        db.add_all([ex1, ex2])
        await db.flush()
        db.add_all(
            [
                Approval(
                    execution_id=ex1.id,
                    user_id=uuid.UUID(owner_id),
                    request_sequence=1,
                    action_hash="3" * 64,
                    action_summary_json={},
                    risk_class="high",
                    status=ApprovalStatus.PENDING.value,
                    expires_at=now + timedelta(minutes=10),
                ),
                Approval(
                    execution_id=ex2.id,
                    user_id=uuid.UUID(owner_id),
                    request_sequence=1,
                    action_hash="4" * 64,
                    action_summary_json={},
                    risk_class="high",
                    status=ApprovalStatus.PENDING.value,
                    expires_at=now - timedelta(seconds=30),  # overdue unswept (F19)
                ),
            ]
        )
        await db.commit()

    owner_sum = await app_client.get("/api/v1/dashboard/summary", headers=owner_hdr)
    assert owner_sum.status_code == 200
    owner_body = owner_sum.json()
    assert owner_body["tasks"]["active_total"] == 1
    assert owner_body["approvals"]["pending_total"] == 1
    assert owner_body["approvals"]["next_expires_at"] is not None
    assert owner_body["executions"]["active_total"] == 2

    # SUPER_ADMIN still receives strictly own-scope zeros on /dashboard/summary
    admin_sum = await app_client.get("/api/v1/dashboard/summary", headers=admin_hdr)
    assert admin_sum.status_code == 200
    admin_body = admin_sum.json()
    assert admin_body["tasks"]["active_total"] == 0
    assert admin_body["approvals"]["pending_total"] == 0
    assert admin_body["approvals"]["next_expires_at"] is None
    assert admin_body["executions"]["active_total"] == 0


@pytest.mark.asyncio
async def test_executions_filters_task_id_tool_name_and_ownership_isolation(
    app_client: AsyncClient, test_engine: AsyncEngine
) -> None:
    user_a, hdr_a = await _register_user(app_client, "filter-a@example.com")
    user_b, hdr_b = await _register_user(app_client, "filter-b@example.com")
    await _assign_role(test_engine, user_b, RoleName.ADMIN)

    task_a1 = (
        await app_client.post(
            "/api/v1/tasks", headers=hdr_a, json={"objective": "First task for execution filters"}
        )
    ).json()["id"]
    task_a2 = (
        await app_client.post(
            "/api/v1/tasks", headers=hdr_a, json={"objective": "Second task for execution filters"}
        )
    ).json()["id"]

    factory = create_session_factory(test_engine)
    async with factory() as db:
        tool_rows = await ToolRegistry(bridge_manager=BridgeConnectionManager()).sync_to_db(db)
        by_name = {r.name: r for r in tool_rows}
        t_py = by_name["python.execute"]
        t_doc = by_name["doc.generate"]
        uid_a = uuid.UUID(user_a)
        uid_b = uuid.UUID(user_b)
        db.add_all(
            [
                Execution(
                    user_id=uid_a,
                    task_id=uuid.UUID(task_a1),
                    tool_definition_id=t_py.id,
                    tool_name=t_py.name,
                    tool_version=t_py.version,
                    execution_location="sandbox_python",
                    status=ExecutionStatus.FAILED.value,
                    autonomy_level="assisted",
                    data_classification="internal",
                    risk_class="medium",
                    attempt=1,
                    input_hash="a" * 64,
                    input_ciphertext=b"c",
                    input_key_version="derived:v1",
                    input_redacted_json={},
                    timeout_seconds=30,
                ),
                Execution(
                    user_id=uid_a,
                    task_id=uuid.UUID(task_a1),
                    tool_definition_id=t_doc.id,
                    tool_name=t_doc.name,
                    tool_version=t_doc.version,
                    execution_location="sandbox_python",
                    status=ExecutionStatus.COMPLETED.value,
                    autonomy_level="assisted",
                    data_classification="internal",
                    risk_class="low",
                    attempt=1,
                    input_hash="b" * 64,
                    input_ciphertext=None,
                    input_purged_at=datetime.now(UTC),
                    input_key_version="derived:v1",
                    input_redacted_json={},
                    timeout_seconds=30,
                ),
                Execution(
                    user_id=uid_a,
                    task_id=uuid.UUID(task_a2),
                    tool_definition_id=t_py.id,
                    tool_name=t_py.name,
                    tool_version=t_py.version,
                    execution_location="sandbox_python",
                    status=ExecutionStatus.COMPLETED.value,
                    autonomy_level="assisted",
                    data_classification="internal",
                    risk_class="medium",
                    attempt=1,
                    input_hash="c" * 64,
                    input_ciphertext=None,
                    input_purged_at=datetime.now(UTC),
                    input_key_version="derived:v1",
                    input_redacted_json={},
                    timeout_seconds=30,
                ),
                Execution(
                    user_id=uid_b,
                    tool_definition_id=t_py.id,
                    tool_name=t_py.name,
                    tool_version=t_py.version,
                    execution_location="sandbox_python",
                    status=ExecutionStatus.COMPLETED.value,
                    autonomy_level="assisted",
                    data_classification="internal",
                    risk_class="medium",
                    attempt=1,
                    input_hash="d" * 64,
                    input_ciphertext=None,
                    input_purged_at=datetime.now(UTC),
                    input_key_version="derived:v1",
                    input_redacted_json={},
                    timeout_seconds=30,
                ),
            ]
        )
        await db.commit()

    # task_id filter
    by_task = await app_client.get(f"/api/v1/executions?task_id={task_a1}", headers=hdr_a)
    assert by_task.status_code == 200
    assert by_task.json()["total"] == 2

    # tool_name filter
    by_tool = await app_client.get("/api/v1/executions?tool_name=doc.generate", headers=hdr_a)
    assert by_tool.status_code == 200
    assert by_tool.json()["total"] == 1
    assert by_tool.json()["items"][0]["tool_name"] == "doc.generate"

    # combined filter
    combo = await app_client.get(
        f"/api/v1/executions?task_id={task_a1}&tool_name=python.execute&status=failed",
        headers=hdr_a,
    )
    assert combo.status_code == 200
    assert combo.json()["total"] == 1

    # invalid UUID and blank tool_name -> 422
    bad_uuid = await app_client.get("/api/v1/executions?task_id=not-a-uuid", headers=hdr_a)
    assert bad_uuid.status_code == 422
    blank_tool = await app_client.get("/api/v1/executions?tool_name=%20%20", headers=hdr_a)
    assert blank_tool.status_code == 422

    # Non-admin cross-user task_id filter leaks zero rows
    user_c, hdr_c = await _register_user(app_client, "filter-c@example.com")
    cross = await app_client.get(f"/api/v1/executions?task_id={task_a1}", headers=hdr_c)
    assert cross.status_code == 200
    assert cross.json()["total"] == 0
    assert cross.json()["items"] == []

    # Admin passing explicit user_id=<self> sees own executions only (F5)
    admin_own = await app_client.get(
        f"/api/v1/executions?user_id={user_b}&tool_name=python.execute", headers=hdr_b
    )
    assert admin_own.status_code == 200
    assert admin_own.json()["total"] == 1
    assert admin_own.json()["items"][0]["user_id"] == user_b


@pytest.mark.asyncio
async def test_create_task_idempotency_fingerprint_and_conflicts_dm5_9(
    app_client: AsyncClient, test_engine: AsyncEngine
) -> None:
    _, hdr = await _register_user(app_client, "idem-dm59@example.com")

    base_payload: dict[str, Any] = {
        "objective": "Run quarterly report analysis",
        "title": "Q4 Report",
        "priority": 10,
        "autonomy_level": "assisted",
        "data_classification": "internal",
        "execution_preferences": {"provider": "mock", "local_only": False},
        "max_retries": 2,
        "max_replans": 1,
        "idempotency_key": "idem-dm59-key-1",
    }

    first = await app_client.post("/api/v1/tasks", headers=hdr, json=base_payload)
    assert first.status_code == 201, first.text
    task_id = first.json()["id"]

    # Exact retry & whitespace-padded objective/title return the same task
    retry = await app_client.post(
        "/api/v1/tasks",
        headers=hdr,
        json={
            **base_payload,
            "objective": "  Run quarterly report analysis  ",
            "title": "  Q4 Report  ",
        },
    )
    assert retry.status_code == 201
    assert retry.json()["id"] == task_id

    # Every mutated field must raise 409 IDEMPOTENCY_KEY_CONFLICT
    mutations: list[dict[str, Any]] = [
        {"objective": "Different objective text"},
        {"title": "Different Title"},
        {"priority": 20},
        {"autonomy_level": "supervised"},
        {"data_classification": "confidential"},
        {"execution_preferences": {"provider": "mock", "local_only": True}},
        {"max_retries": 3},
        {"max_replans": 2},
    ]
    for patch in mutations:
        bad = await app_client.post(
            "/api/v1/tasks", headers=hdr, json={**base_payload, **patch}
        )
        assert bad.status_code == 409, f"Expected 409 for patch {patch}, got {bad.status_code}"
        assert bad.json()["error"]["code"] == "IDEMPOTENCY_KEY_CONFLICT"

    # Whitespace-only objective fails validation
    blank = await app_client.post(
        "/api/v1/tasks", headers=hdr, json={"objective": "     "}
    )
    assert blank.status_code == 422

    # Concurrent matching retries -> single DB row, identical task ID
    match_payload = {**base_payload, "idempotency_key": "idem-concurrent-match"}
    r1, r2 = await asyncio.gather(
        app_client.post("/api/v1/tasks", headers=hdr, json=match_payload),
        app_client.post("/api/v1/tasks", headers=hdr, json=match_payload),
    )
    assert r1.status_code == 201 and r2.status_code == 201
    assert r1.json()["id"] == r2.json()["id"]

    # Concurrent mismatched retries -> exactly one 201 and one 409
    mismatch_key = "idem-concurrent-mismatch"
    m1, m2 = await asyncio.gather(
        app_client.post(
            "/api/v1/tasks",
            headers=hdr,
            json={**base_payload, "idempotency_key": mismatch_key, "priority": 1},
        ),
        app_client.post(
            "/api/v1/tasks",
            headers=hdr,
            json={**base_payload, "idempotency_key": mismatch_key, "priority": 2},
        ),
    )
    statuses = sorted([m1.status_code, m2.status_code])
    assert statuses == [201, 409]
    err_res = m1 if m1.status_code == 409 else m2
    assert err_res.json()["error"]["code"] == "IDEMPOTENCY_KEY_CONFLICT"

    factory = create_session_factory(test_engine)
    async with factory() as db:
        count_match = int(
            await db.scalar(
                sa.select(sa.func.count(Task.id)).where(
                    Task.idempotency_key == "idem-concurrent-match"
                )
            )
            or 0
        )
        count_mismatch = int(
            await db.scalar(
                sa.select(sa.func.count(Task.id)).where(Task.idempotency_key == mismatch_key)
            )
            or 0
        )
    assert count_match == 1
    assert count_mismatch == 1


@pytest.mark.asyncio
async def test_create_task_integrity_error_recovery_unit(
    test_engine: AsyncEngine,
    test_settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Deterministically verify IntegrityError rollback + re-query recovery path."""
    factory = create_session_factory(test_engine)
    async with factory() as db:
        user = User(email="idem-unit@example.com", email_verified=True, is_active=True)
        db.add(user)
        await db.commit()
        auth = AuthContext(user=user, session=None, roles=frozenset(), permissions=frozenset())

        existing = await TaskOrchestratorService.create_task(
            db,
            auth=auth,
            payload=CreateTaskRequest(
                objective="Deterministic race task",
                autonomy_level="assisted",
                idempotency_key="race-key-1",
            ),
            settings=test_settings,
        )

        # Force pre-check to miss once so create_task hits IntegrityError on flush/commit.
        original_scalar = db.scalar
        skipped_once = {"done": False}

        async def _stale_first_scalar(stmt: Any, *args: Any, **kwargs: Any) -> Any:
            if not skipped_once["done"] and "idempotency_key" in str(stmt):
                skipped_once["done"] = True
                return None
            return await original_scalar(stmt, *args, **kwargs)

        monkeypatch.setattr(db, "scalar", _stale_first_scalar)

        recovered = await TaskOrchestratorService.create_task(
            db,
            auth=auth,
            payload=CreateTaskRequest(
                objective="  Deterministic race task  ",
                autonomy_level="assisted",
                idempotency_key="race-key-1",
            ),
            settings=test_settings,
        )
        assert recovered.id == existing.id
        await db.refresh(user)

        # Same forced race with a different payload must raise ConflictError (409).
        skipped_once["done"] = False
        with pytest.raises(ConflictError) as exc_info:
            await TaskOrchestratorService.create_task(
                db,
                auth=auth,
                payload=CreateTaskRequest(
                    objective="Deterministic race task",
                    autonomy_level="autonomous",
                    idempotency_key="race-key-1",
                ),
                settings=test_settings,
            )
        assert exc_info.value.code == "IDEMPOTENCY_KEY_CONFLICT"
        await db.refresh(user)

        # Sanity: IntegrityError without idempotency_key is never swallowed.
        async def _boom_flush() -> None:
            raise IntegrityError("stmt", {}, Exception("boom"))

        monkeypatch.setattr(db, "flush", _boom_flush)
        with pytest.raises(IntegrityError):
            await TaskOrchestratorService.create_task(
                db,
                auth=auth,
                payload=CreateTaskRequest(
                    objective="No key task",
                    autonomy_level="assisted",
                ),
                settings=test_settings,
            )
