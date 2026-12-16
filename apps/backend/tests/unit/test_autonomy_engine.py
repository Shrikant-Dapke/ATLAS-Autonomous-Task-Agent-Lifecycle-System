"""Unit tests for M3-C Autonomy & Risk Engine (10-step evaluation and persistence)."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from atlas.api.deps import AuthContext
from atlas.auth.models import User, UserSession
from atlas.autonomy.engine import AutonomyPolicyEngine
from atlas.autonomy.models import PolicyDecisionRecord
from atlas.autonomy.schemas import PolicyEvaluationRequest
from atlas.bridge.models import Device, UserWorkspace
from atlas.core.config import Settings
from atlas.execution.models import Execution
from atlas.rbac.permissions import ROLE_PERMISSIONS, RoleName
from atlas.tools.catalog.definitions import BUILTIN_TOOL_DEFINITION_MAP
from atlas.tools.enums import (
    DataClassification,
    DeviceStatus,
    ExecutionTarget,
    PolicyDecisionType,
    RiskClass,
    WorkspaceAccessMode,
)
from atlas.tools.models import ToolDefinitionRecord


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


def _req(
    *,
    auth: AuthContext,
    tool_key: tuple[str, str] = ("web.search", "1.0.0"),
    tool_is_enabled: bool = True,
    arguments: dict[str, Any] | None = None,
    requested_target: ExecutionTarget | None = None,
    device: Device | None = None,
    workspace: UserWorkspace | None = None,
    autonomy_level: str = "assisted",
    data_classification: DataClassification = DataClassification.INTERNAL,
    timeout_seconds: int = 15,
    active_executions_count: int = 0,
    hourly_executions_count: int = 0,
) -> PolicyEvaluationRequest:
    return PolicyEvaluationRequest(
        execution_id=uuid.uuid4(),
        auth=auth,
        tool=BUILTIN_TOOL_DEFINITION_MAP[tool_key],
        tool_is_enabled=tool_is_enabled,
        arguments=arguments or {"query": "atlas", "secret_token": "raw-secret-123"},
        input_hash="a" * 64,
        requested_target=requested_target,
        device=device,
        device_is_online=bool(device and device.status == "online"),
        workspace=workspace,
        autonomy_level=autonomy_level,  # type: ignore[arg-type]
        data_classification=data_classification,
        timeout_seconds=timeout_seconds,
        active_executions_count=active_executions_count,
        hourly_executions_count=hourly_executions_count,
    )


def test_autonomy_matrix_risk_escalation_and_prohibited_tools() -> None:
    settings = Settings(app_env="test")
    user = User(id=uuid.uuid4(), email="policy@example.com")
    auth = _auth(user)

    # Assisted + Low risk -> ALLOW
    res_low = AutonomyPolicyEngine.evaluate(
        _req(auth=auth, tool_key=("web.search", "1.0.0"), autonomy_level="assisted"),
        settings,
    )
    assert res_low.decision == PolicyDecisionType.ALLOW
    assert res_low.risk_class == RiskClass.LOW
    assert "raw-secret-123" not in str(res_low.context_snapshot)

    # Supervised + Low risk -> REQUIRE_APPROVAL
    res_sup = AutonomyPolicyEngine.evaluate(
        _req(auth=auth, tool_key=("web.search", "1.0.0"), autonomy_level="supervised"),
        settings,
    )
    assert res_sup.decision == PolicyDecisionType.REQUIRE_APPROVAL

    # Assisted + Medium risk (python.execute) -> REQUIRE_APPROVAL
    res_py_assisted = AutonomyPolicyEngine.evaluate(
        _req(
            auth=auth,
            tool_key=("python.execute", "1.0.0"),
            arguments={"code": "print(1)"},
            autonomy_level="assisted",
        ),
        settings,
    )
    assert res_py_assisted.decision == PolicyDecisionType.REQUIRE_APPROVAL
    assert res_py_assisted.risk_class == RiskClass.MEDIUM

    # Autonomous + Medium risk (python.execute safe) -> ALLOW
    res_py_auto = AutonomyPolicyEngine.evaluate(
        _req(
            auth=auth,
            tool_key=("python.execute", "1.0.0"),
            arguments={"code": "print(1)"},
            autonomy_level="autonomous",
        ),
        settings,
    )
    assert res_py_auto.decision == PolicyDecisionType.ALLOW

    # Autonomous + escalated python script (subprocess) -> High -> REQUIRE_APPROVAL
    res_py_esc = AutonomyPolicyEngine.evaluate(
        _req(
            auth=auth,
            tool_key=("python.execute", "1.0.0"),
            arguments={"code": "import subprocess; subprocess.run(['id'])"},
            autonomy_level="autonomous",
        ),
        settings,
    )
    assert res_py_esc.risk_class == RiskClass.HIGH
    assert res_py_esc.decision == PolicyDecisionType.REQUIRE_APPROVAL

    # Prohibited autonomous tool (terminal.execute) NEVER auto-allows even in autonomous mode
    res_term = AutonomyPolicyEngine.evaluate(
        _req(
            auth=auth,
            tool_key=("terminal.execute", "1.0.0"),
            arguments={"command": "ls -la"},
            autonomy_level="autonomous",
        ),
        settings,
    )
    assert res_term.decision == PolicyDecisionType.REQUIRE_APPROVAL
    assert "PROHIBITED_AUTONOMOUS_TOOL" in res_term.reason_codes

    # Critical risk (destructive terminal command) -> DENY
    res_crit = AutonomyPolicyEngine.evaluate(
        _req(
            auth=auth,
            tool_key=("terminal.execute", "1.0.0"),
            arguments={"command": "rm -rf /"},
            autonomy_level="autonomous",
        ),
        settings,
    )
    assert res_crit.risk_class == RiskClass.CRITICAL
    assert res_crit.decision == PolicyDecisionType.DENY
    assert "CRITICAL_RISK_DENIED_BY_DEFAULT" in res_crit.reason_codes


def test_policy_enforces_ownership_workspace_budgets_and_data_egress() -> None:
    settings = Settings(
        app_env="test",
        execution_max_concurrent_per_user=2,
        execution_rate_limit_per_hour=5,
    )
    owner = User(id=uuid.uuid4(), email="owner@example.com")
    other = User(id=uuid.uuid4(), email="other@example.com")
    owner_auth = _auth(owner)

    own_device = Device(
        id=uuid.uuid4(),
        user_id=owner.id,
        name="Laptop",
        platform="windows",
        public_key="k",
        key_fingerprint="f" * 64,
        status=DeviceStatus.ONLINE.value,
    )
    other_device = Device(
        id=uuid.uuid4(),
        user_id=other.id,
        name="Other",
        platform="windows",
        public_key="k2",
        key_fingerprint="e" * 64,
        status=DeviceStatus.ONLINE.value,
    )
    ro_ws = UserWorkspace(
        id=uuid.uuid4(),
        user_id=owner.id,
        device_id=own_device.id,
        label="Repo",
        root_path_hash="1" * 64,
        display_path="D:/repo",
        access_mode=WorkspaceAccessMode.READ_ONLY.value,
        is_active=True,
    )
    rw_ws = UserWorkspace(
        id=uuid.uuid4(),
        user_id=owner.id,
        device_id=own_device.id,
        label="RepoRW",
        root_path_hash="2" * 64,
        display_path="D:/repo-rw",
        access_mode=WorkspaceAccessMode.READ_WRITE.value,
        is_active=True,
    )

    # 1. Disabled tool -> DENY
    assert (
        AutonomyPolicyEngine.evaluate(
            _req(auth=owner_auth, tool_is_enabled=False), settings
        ).decision
        == PolicyDecisionType.DENY
    )

    # 2. LOCAL_PRIVATE data on remote tool -> DENY
    egress = AutonomyPolicyEngine.evaluate(
        _req(auth=owner_auth, data_classification=DataClassification.LOCAL_PRIVATE),
        settings,
    )
    assert egress.decision == PolicyDecisionType.DENY
    assert "LOCAL_PRIVATE_DATA_CANNOT_LEAVE_DEVICE" in egress.reason_codes

    # 3. Cross-user device rejected
    dev_err = AutonomyPolicyEngine.evaluate(
        _req(
            auth=owner_auth,
            tool_key=("fs.read", "1.0.0"),
            arguments={"operation": "list_dir", "relative_path": "."},
            device=other_device,
            workspace=ro_ws,
        ),
        settings,
    )
    assert dev_err.decision == PolicyDecisionType.DENY
    assert "DEVICE_OWNERSHIP_INVALID" in dev_err.reason_codes

    # 4. Read-only workspace blocks fs.write
    ro_err = AutonomyPolicyEngine.evaluate(
        _req(
            auth=owner_auth,
            tool_key=("fs.write", "1.0.0"),
            arguments={"relative_path": "a.txt", "content": "hi", "mode": "overwrite"},
            device=own_device,
            workspace=ro_ws,
            autonomy_level="autonomous",
        ),
        settings,
    )
    assert ro_err.decision == PolicyDecisionType.DENY
    assert "WORKSPACE_READ_ONLY" in ro_err.reason_codes

    # 5. RW workspace + fs.write(overwrite) escalates to HIGH -> REQUIRE_APPROVAL
    rw_res = AutonomyPolicyEngine.evaluate(
        _req(
            auth=owner_auth,
            tool_key=("fs.write", "1.0.0"),
            arguments={"relative_path": "a.txt", "content": "hi", "mode": "overwrite"},
            device=own_device,
            workspace=rw_ws,
            autonomy_level="autonomous",
        ),
        settings,
    )
    assert rw_res.risk_class == RiskClass.HIGH
    assert rw_res.decision == PolicyDecisionType.REQUIRE_APPROVAL

    # 6. Concurrency & hourly budgets -> DENY
    assert (
        AutonomyPolicyEngine.evaluate(
            _req(auth=owner_auth, active_executions_count=2), settings
        ).reason_codes[-1]
        == "CONCURRENCY_LIMIT_EXCEEDED"
    )
    assert (
        AutonomyPolicyEngine.evaluate(
            _req(auth=owner_auth, hourly_executions_count=5), settings
        ).reason_codes[-1]
        == "HOURLY_BUDGET_EXCEEDED"
    )


@pytest.mark.asyncio
async def test_evaluate_and_persist_records_immutable_policy_and_audit(
    db_session: AsyncSession, test_settings: Settings
) -> None:
    user = User(id=uuid.uuid4(), email="audit-policy@example.com")
    db_session.add(user)
    tool_rec = ToolDefinitionRecord(
        id=uuid.uuid4(),
        name="web.search",
        version="1.0.0",
        display_name="Web Search",
        description="Search web",
        category="research",
        input_schema={"type": "object"},
        output_schema={"type": "object"},
        schema_hash="d" * 64,
        default_risk_class="low",
        allowed_targets=["remote"],
        default_target="remote",
        required_permissions=["tools:execute"],
        timeout_seconds=15,
        max_timeout_seconds=60,
        max_output_bytes=65536,
    )
    db_session.add(tool_rec)
    await db_session.flush()

    exec_id = uuid.uuid4()
    db_session.add(
        Execution(
            id=exec_id,
            user_id=user.id,
            tool_definition_id=tool_rec.id,
            tool_name="web.search",
            tool_version="1.0.0",
            execution_location="remote",
            status="evaluating",
            autonomy_level="assisted",
            risk_class="low",
            input_hash="e" * 64,
            input_ciphertext=b"cipher",
            input_redacted_json={"query": "atlas"},
            timeout_seconds=15,
        )
    )
    await db_session.flush()

    req = PolicyEvaluationRequest(
        execution_id=exec_id,
        auth=_auth(user),
        tool=BUILTIN_TOOL_DEFINITION_MAP[("web.search", "1.0.0")],
        tool_is_enabled=True,
        arguments={"query": "atlas", "api_key": "sk-secret-value-1234"},
        input_hash="e" * 64,
        requested_target=ExecutionTarget.REMOTE,
        device=None,
        device_is_online=False,
        workspace=None,
        autonomy_level="assisted",
        data_classification=DataClassification.INTERNAL,
        timeout_seconds=15,
        active_executions_count=0,
        hourly_executions_count=0,
    )
    res, persisted = await AutonomyPolicyEngine.evaluate_and_persist(
        db_session, req, test_settings
    )
    await db_session.commit()

    assert res.decision == PolicyDecisionType.ALLOW
    loaded = await db_session.scalar(
        sa.select(PolicyDecisionRecord).where(PolicyDecisionRecord.id == persisted.id)
    )
    assert loaded is not None
    assert loaded.execution_id == exec_id
    assert "sk-secret-value-1234" not in str(loaded.context_snapshot_json)
