"""Unit tests for M5 Wave 1 DashboardService own-scope aggregation & boundaries."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from atlas.api.deps import AuthContext
from atlas.approvals.models import Approval
from atlas.auth.models import User
from atlas.bridge.manager import BridgeConnectionManager
from atlas.dashboard.service import DashboardService
from atlas.execution.models import Execution
from atlas.rbac.permissions import PermissionCode
from atlas.tasks.enums import TaskStatus
from atlas.tasks.models import Task
from atlas.tools.enums import ApprovalStatus, ExecutionStatus
from atlas.tools.models import ToolDefinitionRecord
from atlas.tools.registry import ToolRegistry


async def _make_user(db: AsyncSession, email: str) -> User:
    user = User(
        email=email,
        email_verified=True,
        is_active=True,
        account_status="active",
    )
    db.add(user)
    await db.flush()
    return user


async def _ensure_tool_def(db: AsyncSession) -> ToolDefinitionRecord:
    registry = ToolRegistry(bridge_manager=BridgeConnectionManager())
    rows = await registry.sync_to_db(db)
    await db.flush()
    return rows[0]


def _make_execution(
    *,
    user_id: uuid.UUID,
    tool_def: ToolDefinitionRecord,
    status: str,
    created_at: datetime,
) -> Execution:
    return Execution(
        user_id=user_id,
        tool_definition_id=tool_def.id,
        tool_name=tool_def.name,
        tool_version=tool_def.version,
        execution_location="sandbox_python",
        status=status,
        autonomy_level="assisted",
        data_classification="internal",
        risk_class="medium",
        attempt=1,
        input_hash="a" * 64,
        input_ciphertext=b"cipher",
        input_key_version="derived:v1",
        input_redacted_json={},
        timeout_seconds=30,
        created_at=created_at,
        updated_at=created_at,
    )


def _make_approval(
    *,
    execution_id: uuid.UUID,
    user_id: uuid.UUID,
    status: str,
    expires_at: datetime,
) -> Approval:
    return Approval(
        execution_id=execution_id,
        user_id=user_id,
        request_sequence=1,
        action_hash="b" * 64,
        action_summary_json={"tool_name": "doc.generate"},
        risk_class="high",
        status=status,
        expires_at=expires_at,
    )


@pytest.mark.asyncio
async def test_dashboard_summary_aggregation_expiry_and_24h_boundaries(
    db_session: AsyncSession,
) -> None:
    ref_now = datetime(2026, 12, 19, 12, 0, 0, tzinfo=UTC)
    owner = await _make_user(db_session, "dash-owner@example.com")
    other = await _make_user(db_session, "dash-other@example.com")
    tool_def = await _ensure_tool_def(db_session)

    # Owner tasks across active and terminal statuses
    for st in (
        TaskStatus.CREATED.value,
        TaskStatus.RUNNING.value,
        TaskStatus.AWAITING_APPROVAL.value,
        TaskStatus.COMPLETED.value,
        TaskStatus.FAILED.value,
        TaskStatus.CANCELLED.value,
    ):
        db_session.add(
            Task(
                user_id=owner.id,
                title=f"task-{st}",
                objective=f"objective for {st}",
                status=st,
                autonomy_level="assisted",
                data_classification="internal",
                execution_preferences_json={},
            )
        )
    # Other user's task must never leak even for :read:any callers
    db_session.add(
        Task(
            user_id=other.id,
            title="other-task",
            objective="other user objective",
            status=TaskStatus.RUNNING.value,
            autonomy_level="assisted",
            data_classification="internal",
            execution_preferences_json={},
        )
    )

    # Owner executions: active, recent terminal, older-than-24h terminal
    ex_overdue = _make_execution(
        user_id=owner.id,
        tool_def=tool_def,
        status=ExecutionStatus.AWAITING_APPROVAL.value,
        created_at=ref_now - timedelta(hours=1),
    )
    ex_exact = _make_execution(
        user_id=owner.id,
        tool_def=tool_def,
        status=ExecutionStatus.AWAITING_APPROVAL.value,
        created_at=ref_now - timedelta(hours=1),
    )
    ex_future_late = _make_execution(
        user_id=owner.id,
        tool_def=tool_def,
        status=ExecutionStatus.AWAITING_APPROVAL.value,
        created_at=ref_now - timedelta(minutes=30),
    )
    ex_future_soon = _make_execution(
        user_id=owner.id,
        tool_def=tool_def,
        status=ExecutionStatus.AWAITING_APPROVAL.value,
        created_at=ref_now - timedelta(minutes=10),
    )
    ex_boundary_in = _make_execution(
        user_id=owner.id,
        tool_def=tool_def,
        status=ExecutionStatus.COMPLETED.value,
        created_at=ref_now - timedelta(hours=24),
    )
    ex_boundary_out = _make_execution(
        user_id=owner.id,
        tool_def=tool_def,
        status=ExecutionStatus.FAILED.value,
        created_at=ref_now - timedelta(hours=24, seconds=1),
    )
    ex_other = _make_execution(
        user_id=other.id,
        tool_def=tool_def,
        status=ExecutionStatus.RUNNING.value,
        created_at=ref_now - timedelta(minutes=5),
    )
    db_session.add_all(
        [
            ex_overdue,
            ex_exact,
            ex_future_late,
            ex_future_soon,
            ex_boundary_in,
            ex_boundary_out,
            ex_other,
        ]
    )
    await db_session.flush()

    # Approvals: F19 boundaries (< now, == now excluded; > now included)
    soonest = ref_now + timedelta(minutes=5)
    later = ref_now + timedelta(minutes=25)
    db_session.add_all(
        [
            _make_approval(
                execution_id=ex_overdue.id,
                user_id=owner.id,
                status=ApprovalStatus.PENDING.value,
                expires_at=ref_now - timedelta(seconds=1),
            ),
            _make_approval(
                execution_id=ex_exact.id,
                user_id=owner.id,
                status=ApprovalStatus.PENDING.value,
                expires_at=ref_now,
            ),
            _make_approval(
                execution_id=ex_future_late.id,
                user_id=owner.id,
                status=ApprovalStatus.PENDING.value,
                expires_at=later,
            ),
            _make_approval(
                execution_id=ex_future_soon.id,
                user_id=owner.id,
                status=ApprovalStatus.PENDING.value,
                expires_at=soonest,
            ),
            _make_approval(
                execution_id=ex_other.id,
                user_id=other.id,
                status=ApprovalStatus.PENDING.value,
                expires_at=ref_now + timedelta(minutes=1),
            ),
        ]
    )
    await db_session.commit()

    # Even with :read:any permissions, DashboardService remains strictly own-scope.
    admin_auth = AuthContext(
        user=owner,
        session=None,
        roles=frozenset({"SUPER_ADMIN"}),
        permissions=frozenset(
            {
                PermissionCode.TASKS_READ_OWN.value,
                PermissionCode.TASKS_READ_ANY.value,
                PermissionCode.APPROVALS_READ_OWN.value,
                PermissionCode.APPROVALS_READ_ANY.value,
                PermissionCode.EXECUTIONS_READ_OWN.value,
                PermissionCode.EXECUTIONS_READ_ANY.value,
            }
        ),
    )
    summary = await DashboardService.get_summary(db_session, auth=admin_auth, now=ref_now)
    assert summary.generated_at == ref_now
    assert summary.tasks.active_total == 3  # created, running, awaiting_approval
    assert summary.tasks.by_status["running"] == 1
    assert summary.tasks.by_status["completed"] == 1
    assert summary.tasks.by_status["failed"] == 1
    assert summary.tasks.by_status["cancelled"] == 1
    assert summary.tasks.by_status["expired"] == 0

    assert summary.approvals is not None
    assert summary.approvals.pending_total == 2
    assert summary.approvals.next_expires_at == soonest

    assert summary.executions is not None
    assert summary.executions.active_total == 4  # 4 awaiting_approval owned by owner
    assert summary.executions.last_24h_by_status["completed"] == 1  # exactly -24h included
    assert summary.executions.last_24h_by_status["failed"] == 0  # -24h1s excluded
    assert summary.executions.last_24h_by_status["running"] == 0  # other user's excluded


@pytest.mark.asyncio
async def test_dashboard_summary_omits_sections_when_optional_permissions_missing(
    db_session: AsyncSession,
) -> None:
    user = await _make_user(db_session, "dash-minimal@example.com")
    await db_session.commit()

    auth = AuthContext(
        user=user,
        session=None,
        roles=frozenset({"CUSTOM"}),
        permissions=frozenset({PermissionCode.TASKS_READ_OWN.value}),
    )
    summary = await DashboardService.get_summary(db_session, auth=auth)
    assert summary.tasks.active_total == 0
    assert summary.approvals is None
    assert summary.executions is None
