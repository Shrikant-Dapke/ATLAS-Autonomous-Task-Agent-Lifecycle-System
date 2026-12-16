"""Unit tests for M3-B Execution Runtime, ciphertext recovery, dispatch rechecks, and retry."""

from __future__ import annotations

import base64
import hashlib
import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import fakeredis.aioredis
import pytest
import sqlalchemy as sa
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from sqlalchemy.ext.asyncio import AsyncSession

from atlas.api.deps import AuthContext
from atlas.approvals.models import Approval
from atlas.approvals.service import ApprovalService
from atlas.auth.models import User, UserSession
from atlas.bridge.manager import BridgeConnectionManager
from atlas.bridge.service import BridgeService
from atlas.core.config import Settings
from atlas.core.errors import AuthorizationError, ConflictError
from atlas.execution.artifacts import ArtifactStore
from atlas.execution.schemas import CreateExecutionRequest
from atlas.execution.service import ExecutionRuntimeService
from atlas.rbac.permissions import ROLE_PERMISSIONS, RoleName
from atlas.rbac.service import RBACService
from atlas.sandbox.driver import FakeSandboxDriver
from atlas.sandbox.models import SandboxArtifact, SandboxResult
from atlas.tools.enums import DataClassification, ExecutionTarget, WorkspaceAccessMode
from atlas.tools.registry import ToolRegistry


def _auth(user: User, role: RoleName = RoleName.USER) -> AuthContext:
    session = UserSession(
        id=uuid.uuid4(),
        user_id=user.id,
        family_id=uuid.uuid4(),
        refresh_token_hash=f"rt-{uuid.uuid4()}",
        expires_at=datetime.now(UTC) + timedelta(days=1),
    )
    return AuthContext(
        user=user,
        session=session,
        roles=frozenset({role.value}),
        permissions=frozenset(p.value for p in ROLE_PERMISSIONS[role]),
    )


@pytest.mark.asyncio
async def test_execution_allow_lifecycle_encrypt_dispatch_artifact_and_purge(
    db_session: AsyncSession,
    fake_redis: fakeredis.aioredis.FakeRedis,
    test_settings: Settings,
    tmp_path: Path,
) -> None:
    owner = User(id=uuid.uuid4(), email="exec-allow@example.com")
    db_session.add(owner)
    await RBACService.assign_default_user_role(db_session, owner.id)
    await db_session.commit()
    auth = _auth(owner)

    artifact_bytes = b"# Report\n\nHello\n"

    def _sbx_handler(spec: Any) -> SandboxResult:
        return SandboxResult(
            exit_code=0,
            stdout="",
            stderr="",
            structured_result={
                "filename": "report.md",
                "format": "markdown",
                "size_bytes": len(artifact_bytes),
                "artifacts": ["report.md"],
            },
            artifacts=[
                SandboxArtifact(
                    filename="report.md",
                    media_type="text/markdown",
                    content_bytes=artifact_bytes,
                    sha256=hashlib.sha256(artifact_bytes).hexdigest(),
                )
            ],
        )

    fake_sbx = FakeSandboxDriver(test_settings, handler=_sbx_handler)
    bridge_mgr = BridgeConnectionManager()
    registry = ToolRegistry(sandbox_driver=fake_sbx, bridge_manager=bridge_mgr)
    artifact_store = ArtifactStore(tmp_path / "artifacts")

    enqueued: list[uuid.UUID] = []

    async def _enqueue(exec_id: uuid.UUID) -> None:
        enqueued.append(exec_id)

    ex = await ExecutionRuntimeService.submit_execution(
        db_session,
        auth=auth,
        payload=CreateExecutionRequest(
            tool_name="doc.generate",
            arguments={
                "title": "Status",
                "format": "markdown",
                "sections": [{"heading": "Summary", "body": "Bearer super_secret_token_abc"}],
            },
            autonomy_level="assisted",
            idempotency_key="idem-doc-1",
        ),
        settings=test_settings,
        registry=registry,
        bridge_manager=bridge_mgr,
        redis=fake_redis,
        enqueue_fn=_enqueue,
    )
    assert ex.status == "queued"
    assert enqueued == [ex.id]
    assert ex.input_ciphertext is not None
    assert "super_secret_token_abc" not in str(ex.input_redacted_json)

    # Idempotent replay returns exact execution; conflicting payload returns 409
    same = await ExecutionRuntimeService.submit_execution(
        db_session,
        auth=auth,
        payload=CreateExecutionRequest(
            tool_name="doc.generate",
            arguments={
                "title": "Status",
                "format": "markdown",
                "sections": [{"heading": "Summary", "body": "Bearer super_secret_token_abc"}],
            },
            idempotency_key="idem-doc-1",
        ),
        settings=test_settings,
        registry=registry,
        bridge_manager=bridge_mgr,
    )
    assert same.id == ex.id

    with pytest.raises(ConflictError) as idem_err:
        await ExecutionRuntimeService.submit_execution(
            db_session,
            auth=auth,
            payload=CreateExecutionRequest(
                tool_name="doc.generate",
                arguments={
                    "title": "Different",
                    "format": "markdown",
                    "sections": [{"heading": "X", "body": "Y"}],
                },
                idempotency_key="idem-doc-1",
            ),
            settings=test_settings,
            registry=registry,
            bridge_manager=bridge_mgr,
        )
    assert idem_err.value.code == "IDEMPOTENCY_KEY_CONFLICT"

    # Dispatch runs encrypted input, saves artifact, validates output, and purges ciphertext
    done = await ExecutionRuntimeService.dispatch_execution(
        db_session,
        execution_id=ex.id,
        settings=test_settings,
        registry=registry,
        bridge_manager=bridge_mgr,
        artifact_store=artifact_store,
        redis=fake_redis,
    )
    assert done.status == "completed"
    assert done.input_ciphertext is None
    assert done.input_purged_at is not None

    _, invocations, artifacts, policies, _ = await ExecutionRuntimeService.get_execution_detail(
        db_session, execution_id=ex.id, auth=auth
    )
    assert len(invocations) == 1 and invocations[0].status == "completed"
    assert len(artifacts) == 1
    assert artifact_store.read_artifact_bytes(artifacts[0]) == artifact_bytes
    assert len(policies) == 2  # submission + pre_dispatch


@pytest.mark.asyncio
async def test_execution_approval_gate_dispatch_revocation_and_offline_local_fail_closed(
    db_session: AsyncSession,
    fake_redis: fakeredis.aioredis.FakeRedis,
    test_settings: Settings,
    tmp_path: Path,
) -> None:
    owner = User(id=uuid.uuid4(), email="exec-app@example.com")
    other = User(id=uuid.uuid4(), email="exec-other@example.com")
    db_session.add_all([owner, other])
    await RBACService.assign_default_user_role(db_session, owner.id)
    await RBACService.assign_default_user_role(db_session, other.id)
    await db_session.commit()
    owner_auth = _auth(owner)

    fake_sbx = FakeSandboxDriver(
        test_settings,
        handler=lambda _spec: SandboxResult(
            exit_code=0,
            stdout="",
            stderr="",
            structured_result={"exit_code": 0, "stdout": "ok\n", "stderr": "", "artifacts": []},
        ),
    )
    bridge_mgr = BridgeConnectionManager()
    registry = ToolRegistry(sandbox_driver=fake_sbx, bridge_manager=bridge_mgr)
    artifact_store = ArtifactStore(tmp_path / "artifacts")

    # 1. Medium-risk python.execute under 'assisted' stops at awaiting_approval
    ex = await ExecutionRuntimeService.submit_execution(
        db_session,
        auth=owner_auth,
        payload=CreateExecutionRequest(
            tool_name="python.execute",
            arguments={"code": "print('ok')"},
            autonomy_level="assisted",
        ),
        settings=test_settings,
        registry=registry,
        bridge_manager=bridge_mgr,
    )
    assert ex.status == "awaiting_approval"

    approval = await db_session.scalar(
        sa.select(Approval).where(Approval.execution_id == ex.id)
    )
    assert approval is not None and approval.status == "pending"

    await ApprovalService.approve(db_session, approval_id=approval.id, auth=owner_auth)

    # Disabling tool BETWEEN approval and dispatch causes fail-closed DENY at dispatch time
    await ToolRegistry.set_tool_enabled(
        db_session, name="python.execute", version="1.0.0", is_enabled=False
    )
    await db_session.commit()
    denied = await ExecutionRuntimeService.dispatch_execution(
        db_session,
        execution_id=ex.id,
        settings=test_settings,
        registry=registry,
        bridge_manager=bridge_mgr,
        artifact_store=artifact_store,
    )
    assert denied.status == "denied"
    assert len(fake_sbx.recorded_specs) == 0

    # 2. Local execution fails explicitly with LOCAL_DEVICE_OFFLINE when device disconnected
    pub_b64 = base64.b64encode(
        Ed25519PrivateKey.generate().public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)
    ).decode("ascii")
    device = await BridgeService.enroll_device(
        db_session,
        user_id=owner.id,
        name="Laptop",
        platform="windows",
        public_key=pub_b64,
    )
    ws = await BridgeService.register_workspace(
        db_session,
        user_id=owner.id,
        device_id=device.id,
        label="Repo",
        root_path_hash="a" * 64,
        display_path="D:/repo",
        access_mode=WorkspaceAccessMode.READ_ONLY,
    )
    await db_session.commit()

    # Cross-user device access attempt fails with 403
    with pytest.raises(AuthorizationError):
        await ExecutionRuntimeService.submit_execution(
            db_session,
            auth=_auth(other),
            payload=CreateExecutionRequest(
                tool_name="fs.read",
                arguments={"operation": "list_dir", "relative_path": "."},
                execution_target=ExecutionTarget.LOCAL_DESKTOP,
                device_id=device.id,
                workspace_id=ws.id,
                data_classification=DataClassification.LOCAL_PRIVATE,
            ),
            settings=test_settings,
            registry=registry,
            bridge_manager=bridge_mgr,
        )

    local_ex = await ExecutionRuntimeService.submit_execution(
        db_session,
        auth=owner_auth,
        payload=CreateExecutionRequest(
            tool_name="fs.read",
            arguments={"operation": "list_dir", "relative_path": "."},
            execution_target=ExecutionTarget.LOCAL_DESKTOP,
            device_id=device.id,
            workspace_id=ws.id,
            autonomy_level="assisted",
            data_classification=DataClassification.LOCAL_PRIVATE,
        ),
        settings=test_settings,
        registry=registry,
        bridge_manager=bridge_mgr,
        redis=fake_redis,
    )
    assert local_ex.status == "queued"

    failed_offline = await ExecutionRuntimeService.dispatch_execution(
        db_session,
        execution_id=local_ex.id,
        settings=test_settings,
        registry=registry,
        bridge_manager=bridge_mgr,
        artifact_store=artifact_store,
        redis=fake_redis,
    )
    assert failed_offline.status == "failed"
    assert failed_offline.error_json is not None
    assert failed_offline.error_json["code"] == "LOCAL_DEVICE_OFFLINE"

    # Retrying after failure increments attempt and re-evaluates policy cleanly
    retried = await ExecutionRuntimeService.retry_execution(
        db_session,
        execution_id=local_ex.id,
        auth=owner_auth,
        settings=test_settings,
        registry=registry,
        bridge_manager=bridge_mgr,
        redis=fake_redis,
    )
    assert retried.attempt == 2
    assert retried.status == "queued"
