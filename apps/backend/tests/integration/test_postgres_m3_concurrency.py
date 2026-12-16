"""Live PostgreSQL 17 concurrency & replay race tests for M3 Human Approvals."""

import asyncio
import uuid
from datetime import UTC, datetime, timedelta

import pytest
import sqlalchemy as sa

from atlas.api.deps import AuthContext
from atlas.approvals.hashing import compute_execution_action_hash
from atlas.approvals.models import Approval
from atlas.approvals.service import ApprovalService
from atlas.auth.models import User, UserSession
from atlas.core.config import Settings
from atlas.core.errors import ConflictError
from atlas.db.session import create_engine, create_session_factory
from atlas.execution.models import Execution
from atlas.rbac.permissions import ROLE_PERMISSIONS, RoleName
from atlas.tools.models import ToolDefinitionRecord


def _auth_for(user: User, role: RoleName) -> AuthContext:
    return AuthContext(
        user=user,
        session=UserSession(
            id=uuid.uuid4(),
            user_id=user.id,
            family_id=uuid.uuid4(),
            refresh_token_hash=f"pg-rt-{uuid.uuid4()}",
            expires_at=datetime.now(UTC) + timedelta(days=1),
        ),
        roles=frozenset({role.value}),
        permissions=frozenset(p.value for p in ROLE_PERMISSIONS[role]),
    )


@pytest.mark.integration
@pytest.mark.asyncio
async def test_pg_concurrent_approval_decisions_and_single_use_consume_races() -> None:
    settings = Settings()
    engine = create_engine(settings.database_url)
    factory = create_session_factory(engine)

    owner_id = uuid.uuid4()
    admin_id = uuid.uuid4()
    tool_id = uuid.uuid4()
    owner = User(id=owner_id, email=f"pg-appv-owner-{owner_id.hex[:8]}@example.com")
    super_admin = User(id=admin_id, email=f"pg-appv-admin-{admin_id.hex[:8]}@example.com")
    tool = ToolDefinitionRecord(
        id=tool_id,
        name=f"pg.term.{tool_id.hex[:8]}",
        version="1.0.0",
        display_name="PG Terminal",
        description="Concurrency test tool",
        category="compute",
        input_schema={"type": "object", "additionalProperties": False},
        output_schema={"type": "object", "additionalProperties": False},
        schema_hash="e" * 64,
        default_risk_class="high",
        allowed_targets=["sandbox_terminal"],
        default_target="sandbox_terminal",
        required_permissions=["tools:execute"],
        timeout_seconds=30,
        max_timeout_seconds=120,
        max_output_bytes=65536,
    )

    try:
        async with factory() as db:
            db.add_all([owner, super_admin, tool])
            await db.commit()

        owner_auth = _auth_for(owner, RoleName.USER)
        super_auth = _auth_for(super_admin, RoleName.SUPER_ADMIN)

        # Case 1: Parallel double-approve -> strictly 1 succeeds, 1 gets APPROVAL_ALREADY_DECIDED
        async with factory() as db:
            ex1 = Execution(
                id=uuid.uuid4(),
                user_id=owner_id,
                tool_definition_id=tool_id,
                tool_name=tool.name,
                tool_version="1.0.0",
                execution_location="sandbox_terminal",
                status="evaluating",
                autonomy_level="assisted",
                risk_class="high",
                input_hash="1" * 64,
                input_ciphertext=b"cipher-1",
                input_redacted_json={"cmd": "ls"},
                timeout_seconds=30,
            )
            db.add(ex1)
            await db.flush()
            hash1 = compute_execution_action_hash(ex1)
            appv1 = await ApprovalService.create_approval(
                db,
                execution=ex1,
                action_hash=hash1,
                action_summary={"cmd": "ls"},
                risk_class="high",
                settings=settings,
            )
            await db.commit()

        barrier1 = asyncio.Barrier(2)

        async def _race_approve() -> str:
            async with factory() as sess:
                await barrier1.wait()
                try:
                    await ApprovalService.approve(sess, approval_id=appv1.id, auth=owner_auth)
                    return "approved"
                except ConflictError as exc:
                    return exc.code

        res_double = await asyncio.gather(_race_approve(), _race_approve())
        assert sorted(res_double) == ["APPROVAL_ALREADY_DECIDED", "approved"]

        # Case 2: Parallel consume_for_execution -> 1 succeeds, 1 gets APPROVAL_REPLAY_DETECTED
        barrier2 = asyncio.Barrier(2)

        async def _race_consume(attempt_num: int) -> str:
            async with factory() as sess:
                await barrier2.wait()
                try:
                    await ApprovalService.consume_for_execution(
                        sess,
                        execution_id=ex1.id,
                        attempt=attempt_num,
                        expected_action_hash=hash1,
                    )
                    return "consumed"
                except ConflictError as exc:
                    return exc.code

        res_consume = await asyncio.gather(_race_consume(1), _race_consume(2))
        assert sorted(res_consume) == ["APPROVAL_REPLAY_DETECTED", "consumed"]

        # Case 3: Parallel owner approve vs SUPER_ADMIN cancel -> exactly 1 wins, 1 gets 409
        async with factory() as db:
            ex2 = Execution(
                id=uuid.uuid4(),
                user_id=owner_id,
                tool_definition_id=tool_id,
                tool_name=tool.name,
                tool_version="1.0.0",
                execution_location="sandbox_terminal",
                status="evaluating",
                autonomy_level="assisted",
                risk_class="high",
                input_hash="2" * 64,
                input_ciphertext=b"cipher-2",
                input_redacted_json={"cmd": "pwd"},
                timeout_seconds=30,
            )
            db.add(ex2)
            await db.flush()
            hash2 = compute_execution_action_hash(ex2)
            appv2 = await ApprovalService.create_approval(
                db,
                execution=ex2,
                action_hash=hash2,
                action_summary={"cmd": "pwd"},
                risk_class="high",
                settings=settings,
            )
            await db.commit()

        barrier3 = asyncio.Barrier(2)

        async def _owner_approve() -> str:
            async with factory() as sess:
                await barrier3.wait()
                try:
                    await ApprovalService.approve(sess, approval_id=appv2.id, auth=owner_auth)
                    return "approved"
                except ConflictError as exc:
                    return exc.code

        async def _admin_cancel() -> str:
            async with factory() as sess:
                await barrier3.wait()
                try:
                    await ApprovalService.cancel(sess, approval_id=appv2.id, auth=super_auth)
                    return "cancelled"
                except ConflictError as exc:
                    return exc.code

        res_vs = await asyncio.gather(_owner_approve(), _admin_cancel())
        assert "APPROVAL_ALREADY_DECIDED" in res_vs
        assert ("approved" in res_vs) ^ ("cancelled" in res_vs)

        async with factory() as db:
            final_row = await db.scalar(sa.select(Approval).where(Approval.id == appv2.id))
            assert final_row is not None
            assert final_row.status in ("approved", "cancelled")
    finally:
        async with factory() as cleanup:
            await cleanup.execute(sa.delete(User).where(User.id.in_([owner_id, admin_id])))
            await cleanup.execute(
                sa.delete(ToolDefinitionRecord).where(ToolDefinitionRecord.id == tool_id)
            )
            await cleanup.commit()
        await engine.dispose()
