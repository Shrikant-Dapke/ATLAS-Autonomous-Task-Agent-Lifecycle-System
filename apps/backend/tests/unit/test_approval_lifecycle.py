"""Unit tests for Human Approval Lifecycle, owner-only enforcement, anti-replay, and re-approval."""

import uuid
from datetime import UTC, datetime, timedelta

import pytest
import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from atlas.api.deps import AuthContext
from atlas.approvals.hashing import compute_action_hash, compute_execution_action_hash
from atlas.approvals.models import Approval
from atlas.approvals.service import ApprovalService
from atlas.auth.models import User, UserSession
from atlas.core.config import Settings
from atlas.core.errors import AuthorizationError, ConflictError, ValidationError
from atlas.execution.models import Execution
from atlas.rbac.permissions import ROLE_PERMISSIONS, RoleName
from atlas.tools.models import ToolDefinitionRecord
from atlas.users.models import AccountSecurityEvent


def _make_auth_context(user: User, role: RoleName) -> AuthContext:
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


async def _seed_execution(
    db: AsyncSession, *, owner_id: uuid.UUID
) -> tuple[Execution, str]:
    tool = ToolDefinitionRecord(
        id=uuid.uuid4(),
        name=f"terminal.execute.{uuid.uuid4().hex[:6]}",
        version="1.0.0",
        display_name="Terminal",
        description="Test terminal tool",
        category="compute",
        input_schema={"type": "object", "additionalProperties": False},
        output_schema={"type": "object", "additionalProperties": False},
        schema_hash="b" * 64,
        default_risk_class="high",
        allowed_targets=["sandbox_terminal"],
        default_target="sandbox_terminal",
        required_permissions=["tools:execute"],
        timeout_seconds=30,
        max_timeout_seconds=120,
        max_output_bytes=65536,
    )
    db.add(tool)
    await db.flush()

    ex = Execution(
        id=uuid.uuid4(),
        user_id=owner_id,
        tool_definition_id=tool.id,
        tool_name=tool.name,
        tool_version="1.0.0",
        execution_location="sandbox_terminal",
        status="evaluating",
        autonomy_level="assisted",
        risk_class="high",
        input_hash="c" * 64,
        input_ciphertext=b"encrypted-payload-blob",
        input_redacted_json={"command": "echo hi"},
        timeout_seconds=30,
    )
    db.add(ex)
    await db.flush()
    action_hash = compute_execution_action_hash(ex)
    return ex, action_hash


def test_action_hash_is_deterministic_and_sensitive_to_every_field() -> None:
    uid = uuid.uuid4()
    eid = uuid.uuid4()
    did = uuid.uuid4()
    wid = uuid.uuid4()
    base = compute_action_hash(
        user_id=uid,
        execution_id=eid,
        tool_name="fs.write",
        tool_version="1.0.0",
        resolved_target="local_desktop",
        device_id=did,
        workspace_id=wid,
        input_hash="a" * 64,
        risk_class="high",
    )
    assert base == compute_action_hash(
        user_id=uid,
        execution_id=eid,
        tool_name="fs.write",
        tool_version="1.0.0",
        resolved_target="local_desktop",
        device_id=did,
        workspace_id=wid,
        input_hash="a" * 64,
        risk_class="high",
    )
    assert base != compute_action_hash(
        user_id=uid,
        execution_id=eid,
        tool_name="fs.write",
        tool_version="1.0.1",
        resolved_target="local_desktop",
        device_id=did,
        workspace_id=wid,
        input_hash="a" * 64,
        risk_class="high",
    )
    assert base != compute_action_hash(
        user_id=uid,
        execution_id=eid,
        tool_name="fs.write",
        tool_version="1.0.0",
        resolved_target="local_desktop",
        device_id=did,
        workspace_id=wid,
        input_hash="b" * 64,
        risk_class="high",
    )


@pytest.mark.asyncio
async def test_owner_only_approve_reject_super_admin_cancel_and_single_use_consume(
    db_session: AsyncSession, test_settings: Settings
) -> None:
    owner = User(id=uuid.uuid4(), email="owner@example.com")
    other_user = User(id=uuid.uuid4(), email="other@example.com")
    super_admin = User(id=uuid.uuid4(), email="super@example.com")
    db_session.add_all([owner, other_user, super_admin])
    await db_session.commit()

    owner_auth = _make_auth_context(owner, RoleName.USER)
    other_auth = _make_auth_context(other_user, RoleName.USER)
    super_auth = _make_auth_context(super_admin, RoleName.SUPER_ADMIN)

    ex1, hash1 = await _seed_execution(db_session, owner_id=owner.id)
    appv1 = await ApprovalService.create_approval(
        db_session,
        execution=ex1,
        action_hash=hash1,
        action_summary={"tool": ex1.tool_name},
        risk_class="high",
        settings=test_settings,
    )
    await db_session.commit()

    # D4: Neither other_user nor SUPER_ADMIN can approve or reject owner's execution
    for non_owner_auth in (other_auth, super_auth):
        with pytest.raises(AuthorizationError) as exc:
            await ApprovalService.approve(db_session, approval_id=appv1.id, auth=non_owner_auth)
        assert exc.value.code == "APPROVAL_OWNER_REQUIRED"

        with pytest.raises(AuthorizationError) as rej_exc:
            await ApprovalService.reject(db_session, approval_id=appv1.id, auth=non_owner_auth)
        assert rej_exc.value.code == "APPROVAL_OWNER_REQUIRED"

    # Owner approves with matching hash -> execution queued
    approved = await ApprovalService.approve(
        db_session, approval_id=appv1.id, auth=owner_auth, expected_action_hash=hash1
    )
    assert approved.status == "approved"
    assert approved.decided_by == owner.id

    # SUPER_ADMIN cannot cancel/override an already-approved decision (D4)
    with pytest.raises(ConflictError) as cancel_after:
        await ApprovalService.cancel(db_session, approval_id=appv1.id, auth=super_auth)
    assert cancel_after.value.code == "APPROVAL_ALREADY_DECIDED"

    # Single-use consumption succeeds once and replay fails with APPROVAL_REPLAY_DETECTED
    consumed = await ApprovalService.consume_for_execution(
        db_session, execution_id=ex1.id, attempt=1, expected_action_hash=hash1
    )
    assert consumed.consumed_at is not None
    assert consumed.consumed_by_attempt == 1

    with pytest.raises(ConflictError) as replay_err:
        await ApprovalService.consume_for_execution(
            db_session, execution_id=ex1.id, attempt=2, expected_action_hash=hash1
        )
    assert replay_err.value.code == "APPROVAL_REPLAY_DETECTED"

    events = (
        await db_session.scalars(
            sa.select(AccountSecurityEvent).where(AccountSecurityEvent.user_id == owner.id)
        )
    ).all()
    assert any(
        ev.event_type == "approval.replay_detected" and ev.severity == "critical"
        for ev in events
    )

    # SUPER_ADMIN CAN cancel a still-pending approval (D4)
    ex2, hash2 = await _seed_execution(db_session, owner_id=owner.id)
    appv2 = await ApprovalService.create_approval(
        db_session,
        execution=ex2,
        action_hash=hash2,
        action_summary={"tool": ex2.tool_name},
        risk_class="high",
        settings=test_settings,
    )
    await db_session.commit()
    cancelled = await ApprovalService.cancel(
        db_session, approval_id=appv2.id, auth=super_auth, reason="Emergency stop"
    )
    assert cancelled.status == "cancelled"
    assert cancelled.decided_by == super_admin.id


@pytest.mark.asyncio
async def test_tampered_payload_expiry_reapproval_and_rejection_rules(
    db_session: AsyncSession, test_settings: Settings
) -> None:
    owner = User(id=uuid.uuid4(), email="reapprove@example.com")
    db_session.add(owner)
    await db_session.commit()
    owner_auth = _make_auth_context(owner, RoleName.USER)

    # 1) Payload tampering invalidates approval
    ex_tamper, hash_tamper = await _seed_execution(db_session, owner_id=owner.id)
    appv_tamper = await ApprovalService.create_approval(
        db_session,
        execution=ex_tamper,
        action_hash=hash_tamper,
        action_summary={"tool": ex_tamper.tool_name},
        risk_class="high",
        settings=test_settings,
    )
    ex_tamper.input_hash = "f" * 64
    await db_session.commit()

    with pytest.raises(ConflictError) as mismatch_err:
        await ApprovalService.approve(db_session, approval_id=appv_tamper.id, auth=owner_auth)
    assert mismatch_err.value.code == "APPROVAL_HASH_MISMATCH"

    # 2) Expiry -> legitimate re-approval creates request_sequence=2
    ex_exp, hash_exp = await _seed_execution(db_session, owner_id=owner.id)
    appv_exp = await ApprovalService.create_approval(
        db_session,
        execution=ex_exp,
        action_hash=hash_exp,
        action_summary={"tool": ex_exp.tool_name},
        risk_class="high",
        settings=test_settings,
    )
    appv_exp.expires_at = datetime.now(UTC) - timedelta(seconds=5)
    await db_session.commit()

    with pytest.raises(ConflictError) as exp_err:
        await ApprovalService.approve(db_session, approval_id=appv_exp.id, auth=owner_auth)
    assert exp_err.value.code == "APPROVAL_EXPIRED"

    reappv = await ApprovalService.request_reapproval(
        db_session,
        execution_id=ex_exp.id,
        auth=owner_auth,
        action_summary={"tool": ex_exp.tool_name, "reapproval": True},
        settings=test_settings,
    )
    assert reappv.request_sequence == 2
    assert reappv.action_hash == hash_exp

    approved_v2 = await ApprovalService.approve(db_session, approval_id=reappv.id, auth=owner_auth)
    assert approved_v2.status == "approved"

    # 3) Rejected approval blocks re-approval
    ex_rej, hash_rej = await _seed_execution(db_session, owner_id=owner.id)
    appv_rej = await ApprovalService.create_approval(
        db_session,
        execution=ex_rej,
        action_hash=hash_rej,
        action_summary={"tool": ex_rej.tool_name},
        risk_class="high",
        settings=test_settings,
    )
    await db_session.commit()
    rejected = await ApprovalService.reject(
        db_session, approval_id=appv_rej.id, auth=owner_auth, reason="Too risky"
    )
    assert rejected.status == "rejected"

    with pytest.raises(ConflictError) as reapp_blocked:
        await ApprovalService.request_reapproval(
            db_session,
            execution_id=ex_rej.id,
            auth=owner_auth,
            action_summary={"tool": ex_rej.tool_name},
            settings=test_settings,
        )
    assert reapp_blocked.value.code == "REAPPROVAL_NOT_ALLOWED"

    # 4) Sweeper expires overdue pending approvals
    ex_sweep, hash_sweep = await _seed_execution(db_session, owner_id=owner.id)
    appv_sweep = await ApprovalService.create_approval(
        db_session,
        execution=ex_sweep,
        action_hash=hash_sweep,
        action_summary={"tool": ex_sweep.tool_name},
        risk_class="high",
        settings=test_settings,
    )
    appv_sweep.expires_at = datetime.now(UTC) - timedelta(seconds=10)
    await db_session.commit()

    count = await ApprovalService.expire_stale_approvals(db_session)
    assert count >= 1
    refreshed = await db_session.scalar(sa.select(Approval).where(Approval.id == appv_sweep.id))
    assert refreshed is not None and refreshed.status == "expired"

    # 5) Mismatched action_hash on create_approval rejected; non-awaiting execution blocks decision
    ex_bad, _ = await _seed_execution(db_session, owner_id=owner.id)
    with pytest.raises(ValidationError) as bad_create:
        await ApprovalService.create_approval(
            db_session,
            execution=ex_bad,
            action_hash="0" * 64,
            action_summary={"tool": ex_bad.tool_name},
            risk_class="high",
            settings=test_settings,
        )
    assert bad_create.value.code == "APPROVAL_HASH_MISMATCH"

    ex_state, hash_state = await _seed_execution(db_session, owner_id=owner.id)
    appv_state = await ApprovalService.create_approval(
        db_session,
        execution=ex_state,
        action_hash=hash_state,
        action_summary={"tool": ex_state.tool_name},
        risk_class="high",
        settings=test_settings,
    )
    ex_state.status = "cancelled"
    await db_session.commit()
    with pytest.raises(ConflictError) as state_err:
        await ApprovalService.approve(db_session, approval_id=appv_state.id, auth=owner_auth)
    assert state_err.value.code == "EXECUTION_STATE_CONFLICT"
