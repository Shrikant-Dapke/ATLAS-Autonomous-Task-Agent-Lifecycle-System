"""Transactional, owner-enforced Human Approval Lifecycle service."""

import hmac
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from atlas.api.deps import AuthContext
from atlas.approvals.hashing import compute_execution_action_hash
from atlas.approvals.models import Approval
from atlas.audit.service import AuditService
from atlas.auth.security import as_utc
from atlas.core.config import Settings
from atlas.core.errors import AuthorizationError, ConflictError, NotFoundError, ValidationError
from atlas.execution.models import Execution
from atlas.rbac.permissions import PermissionCode
from atlas.tools.enums import ApprovalStatus, ExecutionStatus
from atlas.users.events import SecurityEventRecorder


@dataclass(frozen=True)
class ApprovalMetadata:
    ip_address: str | None = None
    user_agent: str | None = None


class ApprovalService:
    """Manages hash-bound, single-use, owner-only human approvals with anti-replay locks."""

    @staticmethod
    async def _acquire_execution_lock(db: AsyncSession, execution_id: uuid.UUID) -> None:
        bind = db.get_bind()
        if bind is not None and bind.dialect.name == "postgresql":
            await db.execute(
                sa.text("SELECT pg_advisory_xact_lock(hashtextextended(:lock_key, 0))"),
                {"lock_key": f"atlas:approval:{execution_id}"},
            )

    @staticmethod
    async def _lock_execution(db: AsyncSession, execution_id: uuid.UUID) -> Execution:
        row = await db.scalar(
            sa.select(Execution)
            .where(Execution.id == execution_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if row is None:
            raise NotFoundError(message="Execution not found.", code="EXECUTION_NOT_FOUND")
        return row

    @staticmethod
    async def _lock_approval(db: AsyncSession, approval_id: uuid.UUID) -> Approval:
        row = await db.scalar(
            sa.select(Approval)
            .where(Approval.id == approval_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if row is None:
            raise NotFoundError(message="Approval request not found.", code="APPROVAL_NOT_FOUND")
        return row

    @staticmethod
    async def create_approval(
        db: AsyncSession,
        *,
        execution: Execution,
        action_hash: str,
        action_summary: dict[str, Any],
        risk_class: str,
        ttl_seconds: int | None = None,
        settings: Settings,
        metadata: ApprovalMetadata | None = None,
    ) -> Approval:
        """Create the initial pending approval request for an awaiting execution."""
        meta = metadata or ApprovalMetadata()
        await ApprovalService._acquire_execution_lock(db, execution.id)
        locked_exec = await ApprovalService._lock_execution(db, execution.id)

        expected_hash = compute_execution_action_hash(locked_exec)
        if not hmac.compare_digest(action_hash, expected_hash):
            raise ValidationError(
                message="Action hash does not match current execution state.",
                code="APPROVAL_HASH_MISMATCH",
            )

        effective_ttl = ttl_seconds or settings.approval_default_ttl_seconds
        if effective_ttl < 60 or effective_ttl > settings.approval_max_ttl_seconds:
            raise ValidationError(
                message="Approval TTL exceeds configured bounds.",
                code="INVALID_APPROVAL_TTL",
            )

        max_seq = (
            await db.scalar(
                sa.select(sa.func.coalesce(sa.func.max(Approval.request_sequence), 0)).where(
                    Approval.execution_id == locked_exec.id
                )
            )
            or 0
        )
        now = datetime.now(UTC)
        approval = Approval(
            execution_id=locked_exec.id,
            user_id=locked_exec.user_id,
            request_sequence=int(max_seq) + 1,
            action_hash=action_hash,
            action_summary_json=action_summary,
            risk_class=risk_class,
            status=ApprovalStatus.PENDING.value,
            requested_at=now,
            expires_at=now + timedelta(seconds=effective_ttl),
        )
        locked_exec.status = ExecutionStatus.AWAITING_APPROVAL.value
        db.add(approval)
        await db.flush()
        await AuditService.record(
            db,
            "approval.requested",
            user_id=locked_exec.user_id,
            resource_type="approval",
            resource_id=approval.id,
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
            metadata={
                "execution_id": str(locked_exec.id),
                "request_sequence": approval.request_sequence,
                "action_hash": action_hash,
                "risk_class": risk_class,
                "expires_at": approval.expires_at.isoformat(),
            },
        )
        return approval

    @staticmethod
    async def approve(
        db: AsyncSession,
        *,
        approval_id: uuid.UUID,
        auth: AuthContext,
        expected_action_hash: str | None = None,
        reason: str | None = None,
        metadata: ApprovalMetadata | None = None,
    ) -> Approval:
        """Owner-only approval with expiry, hash-integrity, and single-decision checks."""
        meta = metadata or ApprovalMetadata()
        exec_id = await db.scalar(
            sa.select(Approval.execution_id).where(Approval.id == approval_id)
        )
        if exec_id is None:
            raise NotFoundError(message="Approval request not found.", code="APPROVAL_NOT_FOUND")

        await ApprovalService._acquire_execution_lock(db, exec_id)
        execution = await ApprovalService._lock_execution(db, exec_id)
        approval = await ApprovalService._lock_approval(db, approval_id)

        # D4: Strictly owner-only approval (even SUPER_ADMIN cannot approve another user's action)
        if approval.user_id != auth.user.id:
            await AuditService.record(
                db,
                "approval.approve_denied",
                user_id=auth.user.id,
                resource_type="approval",
                resource_id=approval.id,
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
                status="denied",
                metadata={"owner_id": str(approval.user_id), "reason": "not_owner"},
            )
            await SecurityEventRecorder.record(
                db,
                user_id=approval.user_id,
                event_type="approval.unauthorized_attempt",
                severity="warning",
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
                metadata={
                    "approval_id": str(approval.id),
                    "actor_user_id": str(auth.user.id),
                    "action": "approve",
                },
            )
            await db.commit()
            raise AuthorizationError(
                message="Only the execution owner can approve this action.",
                code="APPROVAL_OWNER_REQUIRED",
            )

        if approval.status != ApprovalStatus.PENDING.value:
            raise ConflictError(
                message=f"Approval is already '{approval.status}'.",
                code="APPROVAL_ALREADY_DECIDED",
            )
        if execution.status != ExecutionStatus.AWAITING_APPROVAL.value:
            raise ConflictError(
                message=f"Execution is in '{execution.status}' state and not awaiting approval.",
                code="EXECUTION_STATE_CONFLICT",
            )

        now = datetime.now(UTC)
        expires_at = as_utc(approval.expires_at)
        if expires_at is None or now >= expires_at:
            approval.status = ApprovalStatus.EXPIRED.value
            execution.status = ExecutionStatus.EXPIRED.value
            await AuditService.record(
                db,
                "approval.expired",
                user_id=auth.user.id,
                resource_type="approval",
                resource_id=approval.id,
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
                metadata={"execution_id": str(execution.id)},
            )
            await db.commit()
            raise ConflictError(
                message="Approval request has expired; request re-approval to continue.",
                code="APPROVAL_EXPIRED",
            )

        actual_hash = compute_execution_action_hash(execution)
        hash_matches_execution = hmac.compare_digest(actual_hash, approval.action_hash)
        hash_matches_expected = (
            expected_action_hash is None
            or hmac.compare_digest(expected_action_hash, approval.action_hash)
        )
        if not hash_matches_execution or not hash_matches_expected:
            await AuditService.record(
                db,
                "approval.hash_mismatch",
                user_id=auth.user.id,
                resource_type="approval",
                resource_id=approval.id,
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
                status="denied",
                metadata={"execution_id": str(execution.id)},
            )
            await SecurityEventRecorder.record(
                db,
                user_id=approval.user_id,
                event_type="approval.hash_mismatch",
                severity="critical",
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
                metadata={"approval_id": str(approval.id), "execution_id": str(execution.id)},
            )
            await db.commit()
            raise ConflictError(
                message="Approval action hash no longer matches the execution payload.",
                code="APPROVAL_HASH_MISMATCH",
            )

        approval.status = ApprovalStatus.APPROVED.value
        approval.decided_at = now
        approval.decided_by = auth.user.id
        approval.decision_reason = reason
        execution.status = ExecutionStatus.QUEUED.value
        await AuditService.record(
            db,
            "approval.approved",
            user_id=auth.user.id,
            resource_type="approval",
            resource_id=approval.id,
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
            metadata={
                "execution_id": str(execution.id),
                "action_hash": approval.action_hash,
                "request_sequence": approval.request_sequence,
            },
        )
        await db.commit()
        return approval

    @staticmethod
    async def reject(
        db: AsyncSession,
        *,
        approval_id: uuid.UUID,
        auth: AuthContext,
        reason: str | None = None,
        metadata: ApprovalMetadata | None = None,
    ) -> Approval:
        """Owner-only rejection transitioning approval to `rejected` and execution to `denied`."""
        meta = metadata or ApprovalMetadata()
        exec_id = await db.scalar(
            sa.select(Approval.execution_id).where(Approval.id == approval_id)
        )
        if exec_id is None:
            raise NotFoundError(message="Approval request not found.", code="APPROVAL_NOT_FOUND")

        await ApprovalService._acquire_execution_lock(db, exec_id)
        execution = await ApprovalService._lock_execution(db, exec_id)
        approval = await ApprovalService._lock_approval(db, approval_id)

        if approval.user_id != auth.user.id:
            await AuditService.record(
                db,
                "approval.reject_denied",
                user_id=auth.user.id,
                resource_type="approval",
                resource_id=approval.id,
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
                status="denied",
                metadata={"owner_id": str(approval.user_id), "reason": "not_owner"},
            )
            await SecurityEventRecorder.record(
                db,
                user_id=approval.user_id,
                event_type="approval.unauthorized_attempt",
                severity="warning",
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
                metadata={
                    "approval_id": str(approval.id),
                    "actor_user_id": str(auth.user.id),
                    "action": "reject",
                },
            )
            await db.commit()
            raise AuthorizationError(
                message="Only the execution owner can reject this action.",
                code="APPROVAL_OWNER_REQUIRED",
            )

        if approval.status != ApprovalStatus.PENDING.value:
            raise ConflictError(
                message=f"Approval is already '{approval.status}'.",
                code="APPROVAL_ALREADY_DECIDED",
            )
        if execution.status != ExecutionStatus.AWAITING_APPROVAL.value:
            raise ConflictError(
                message=f"Execution is in '{execution.status}' state and not awaiting approval.",
                code="EXECUTION_STATE_CONFLICT",
            )

        now = datetime.now(UTC)
        expires_at = as_utc(approval.expires_at)
        if expires_at is None or now >= expires_at:
            approval.status = ApprovalStatus.EXPIRED.value
            execution.status = ExecutionStatus.EXPIRED.value
            await AuditService.record(
                db,
                "approval.expired",
                user_id=auth.user.id,
                resource_type="approval",
                resource_id=approval.id,
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
                metadata={"execution_id": str(execution.id)},
            )
            await db.commit()
            raise ConflictError(
                message="Approval request has already expired.",
                code="APPROVAL_EXPIRED",
            )

        approval.status = ApprovalStatus.REJECTED.value
        approval.decided_at = now
        approval.decided_by = auth.user.id
        approval.decision_reason = reason
        execution.status = ExecutionStatus.DENIED.value
        await AuditService.record(
            db,
            "approval.rejected",
            user_id=auth.user.id,
            resource_type="approval",
            resource_id=approval.id,
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
            metadata={"execution_id": str(execution.id), "reason": reason},
        )
        await db.commit()
        return approval

    @staticmethod
    async def cancel(
        db: AsyncSession,
        *,
        approval_id: uuid.UUID,
        auth: AuthContext,
        reason: str | None = None,
        metadata: ApprovalMetadata | None = None,
    ) -> Approval:
        """Cancel a pending approval (owner OR `SUPER_ADMIN` with `approvals:cancel:any`)."""
        meta = metadata or ApprovalMetadata()
        exec_id = await db.scalar(
            sa.select(Approval.execution_id).where(Approval.id == approval_id)
        )
        if exec_id is None:
            raise NotFoundError(message="Approval request not found.", code="APPROVAL_NOT_FOUND")

        await ApprovalService._acquire_execution_lock(db, exec_id)
        execution = await ApprovalService._lock_execution(db, exec_id)
        approval = await ApprovalService._lock_approval(db, approval_id)

        is_owner = approval.user_id == auth.user.id
        can_cancel_any = PermissionCode.APPROVALS_CANCEL_ANY.value in auth.permissions
        if not (is_owner or can_cancel_any):
            raise AuthorizationError(
                message="You do not have permission to cancel this approval.",
                code="RESOURCE_ACCESS_DENIED",
            )

        # D4: Never override an owner's already-decided approval.
        if approval.status != ApprovalStatus.PENDING.value:
            raise ConflictError(
                message=f"Approval is already '{approval.status}' and cannot be cancelled.",
                code="APPROVAL_ALREADY_DECIDED",
            )
        if execution.status != ExecutionStatus.AWAITING_APPROVAL.value:
            raise ConflictError(
                message=f"Execution is in '{execution.status}' state and not awaiting approval.",
                code="EXECUTION_STATE_CONFLICT",
            )

        now = datetime.now(UTC)
        approval.status = ApprovalStatus.CANCELLED.value
        approval.decided_at = now
        approval.decided_by = auth.user.id
        approval.decision_reason = reason
        execution.status = ExecutionStatus.CANCELLED.value
        await AuditService.record(
            db,
            "approval.cancelled",
            user_id=auth.user.id,
            resource_type="approval",
            resource_id=approval.id,
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
            metadata={
                "execution_id": str(execution.id),
                "owner_id": str(approval.user_id),
                "admin_override": not is_owner,
                "reason": reason,
            },
        )
        await db.commit()
        return approval

    @staticmethod
    async def request_reapproval(
        db: AsyncSession,
        *,
        execution_id: uuid.UUID,
        auth: AuthContext,
        action_summary: dict[str, Any],
        ttl_seconds: int | None = None,
        settings: Settings,
        metadata: ApprovalMetadata | None = None,
    ) -> Approval:
        """Create a new approval attempt ONLY after a prior approval expired."""
        meta = metadata or ApprovalMetadata()
        await ApprovalService._acquire_execution_lock(db, execution_id)
        execution = await ApprovalService._lock_execution(db, execution_id)

        if execution.user_id != auth.user.id:
            raise AuthorizationError(
                message="Only the execution owner can request re-approval.",
                code="APPROVAL_OWNER_REQUIRED",
            )

        latest = await db.scalar(
            sa.select(Approval)
            .where(Approval.execution_id == execution.id)
            .order_by(Approval.request_sequence.desc())
            .limit(1)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if (
            execution.status != ExecutionStatus.EXPIRED.value
            or latest is None
            or latest.status != ApprovalStatus.EXPIRED.value
        ):
            raise ConflictError(
                message="Re-approval is only permitted for expired approval requests.",
                code="REAPPROVAL_NOT_ALLOWED",
            )

        effective_ttl = ttl_seconds or settings.approval_default_ttl_seconds
        if effective_ttl < 60 or effective_ttl > settings.approval_max_ttl_seconds:
            raise ValidationError(
                message="Approval TTL exceeds configured bounds.",
                code="INVALID_APPROVAL_TTL",
            )

        now = datetime.now(UTC)
        action_hash = compute_execution_action_hash(execution)
        next_approval = Approval(
            execution_id=execution.id,
            user_id=execution.user_id,
            request_sequence=latest.request_sequence + 1,
            action_hash=action_hash,
            action_summary_json=action_summary,
            risk_class=execution.risk_class,
            status=ApprovalStatus.PENDING.value,
            requested_at=now,
            expires_at=now + timedelta(seconds=effective_ttl),
        )
        execution.status = ExecutionStatus.AWAITING_APPROVAL.value
        db.add(next_approval)
        await db.flush()
        await AuditService.record(
            db,
            "approval.reapproval_requested",
            user_id=auth.user.id,
            resource_type="approval",
            resource_id=next_approval.id,
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
            metadata={
                "execution_id": str(execution.id),
                "request_sequence": next_approval.request_sequence,
                "action_hash": action_hash,
            },
        )
        await db.commit()
        return next_approval

    @staticmethod
    async def consume_for_execution(
        db: AsyncSession,
        *,
        execution_id: uuid.UUID,
        attempt: int,
        expected_action_hash: str,
        metadata: ApprovalMetadata | None = None,
    ) -> Approval:
        """Atomically verify and consume an approved request exactly once before dispatch."""
        meta = metadata or ApprovalMetadata()
        await ApprovalService._acquire_execution_lock(db, execution_id)
        execution = await ApprovalService._lock_execution(db, execution_id)

        approvals = list(
            (
                await db.scalars(
                    sa.select(Approval)
                    .where(Approval.execution_id == execution.id)
                    .order_by(Approval.request_sequence.desc())
                    .with_for_update()
                    .execution_options(populate_existing=True)
                )
            ).all()
        )
        if not approvals:
            raise ConflictError(
                message="No approval record exists for this execution.",
                code="APPROVAL_NOT_APPROVED",
            )

        latest = approvals[0]
        if latest.consumed_at is not None:
            await AuditService.record(
                db,
                "approval.replay_detected",
                user_id=execution.user_id,
                resource_type="approval",
                resource_id=latest.id,
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
                status="denied",
                metadata={"execution_id": str(execution.id), "attempt": attempt},
            )
            await SecurityEventRecorder.record(
                db,
                user_id=execution.user_id,
                event_type="approval.replay_detected",
                severity="critical",
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
                metadata={
                    "approval_id": str(latest.id),
                    "execution_id": str(execution.id),
                    "attempt": attempt,
                },
            )
            await db.commit()
            raise ConflictError(
                message="Approval has already been consumed and cannot be replayed.",
                code="APPROVAL_REPLAY_DETECTED",
            )

        if latest.status != ApprovalStatus.APPROVED.value:
            raise ConflictError(
                message=f"Approval status is '{latest.status}', expected 'approved'.",
                code="APPROVAL_NOT_APPROVED",
            )

        now = datetime.now(UTC)
        expires_at = as_utc(latest.expires_at)
        if expires_at is None or now >= expires_at:
            latest.status = ApprovalStatus.EXPIRED.value
            execution.status = ExecutionStatus.EXPIRED.value
            await AuditService.record(
                db,
                "approval.expired",
                user_id=execution.user_id,
                resource_type="approval",
                resource_id=latest.id,
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
                metadata={"execution_id": str(execution.id)},
            )
            await db.commit()
            raise ConflictError(
                message="Approved action expired prior to execution dispatch.",
                code="APPROVAL_EXPIRED",
            )

        actual_hash = compute_execution_action_hash(execution)
        if not hmac.compare_digest(actual_hash, latest.action_hash) or not hmac.compare_digest(
            expected_action_hash, latest.action_hash
        ):
            await AuditService.record(
                db,
                "approval.hash_mismatch",
                user_id=execution.user_id,
                resource_type="approval",
                resource_id=latest.id,
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
                status="denied",
                metadata={"execution_id": str(execution.id), "phase": "consume"},
            )
            await SecurityEventRecorder.record(
                db,
                user_id=execution.user_id,
                event_type="approval.hash_mismatch",
                severity="critical",
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
                metadata={
                    "approval_id": str(latest.id),
                    "execution_id": str(execution.id),
                    "phase": "consume",
                },
            )
            await db.commit()
            raise ConflictError(
                message="Execution payload changed after approval; approval invalidated.",
                code="APPROVAL_HASH_MISMATCH",
            )

        latest.consumed_at = now
        latest.consumed_by_attempt = attempt
        await AuditService.record(
            db,
            "approval.consumed",
            user_id=execution.user_id,
            resource_type="approval",
            resource_id=latest.id,
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
            metadata={
                "execution_id": str(execution.id),
                "attempt": attempt,
                "action_hash": latest.action_hash,
            },
        )
        await db.commit()
        return latest

    @staticmethod
    async def expire_stale_approvals_with_execution_ids(
        db: AsyncSession, *, now: datetime | None = None
    ) -> tuple[int, list[uuid.UUID]]:
        """Expire overdue approvals and return `(count, expired_execution_ids)`."""
        cutoff = now or datetime.now(UTC)
        stale_filter = sa.and_(
            Approval.expires_at <= cutoff,
            sa.or_(
                Approval.status == ApprovalStatus.PENDING.value,
                sa.and_(
                    Approval.status == ApprovalStatus.APPROVED.value,
                    Approval.consumed_at.is_(None),
                ),
            ),
        )
        candidate_exec_ids = list(
            (
                await db.scalars(sa.select(Approval.execution_id).where(stale_filter).distinct())
            ).all()
        )
        if not candidate_exec_ids:
            return 0, []

        # Canonical lock order: Execution first (sorted by id) -> Approval second.
        locked_execs = list(
            (
                await db.scalars(
                    sa.select(Execution)
                    .where(Execution.id.in_(sorted(candidate_exec_ids)))
                    .order_by(Execution.id.asc())
                    .with_for_update(skip_locked=True)
                    .execution_options(populate_existing=True)
                )
            ).all()
        )
        if not locked_execs:
            return 0, []

        executions = {ex.id: ex for ex in locked_execs}
        stale_rows = list(
            (
                await db.scalars(
                    sa.select(Approval)
                    .where(Approval.execution_id.in_(sorted(executions.keys())), stale_filter)
                    .order_by(Approval.id.asc())
                    .with_for_update()
                    .execution_options(populate_existing=True)
                )
            ).all()
        )
        if not stale_rows:
            return 0, []

        expired_exec_ids: list[uuid.UUID] = []
        for approval in stale_rows:
            approval.status = ApprovalStatus.EXPIRED.value
            ex = executions.get(approval.execution_id)
            if ex is not None and ex.status in (
                ExecutionStatus.AWAITING_APPROVAL.value,
                ExecutionStatus.QUEUED.value,
            ):
                ex.status = ExecutionStatus.EXPIRED.value
                expired_exec_ids.append(ex.id)
            await AuditService.record(
                db,
                "approval.expired",
                user_id=approval.user_id,
                resource_type="approval",
                resource_id=approval.id,
                metadata={"execution_id": str(approval.execution_id), "sweeper": True},
            )
        await db.commit()
        return len(stale_rows), sorted(set(expired_exec_ids))

    @staticmethod
    async def expire_stale_approvals(
        db: AsyncSession, *, now: datetime | None = None
    ) -> int:
        """Expire overdue pending and unconsumed approved approvals (canonical lock order)."""
        count, _ = await ApprovalService.expire_stale_approvals_with_execution_ids(db, now=now)
        return count

    @staticmethod
    async def get_approval(
        db: AsyncSession, *, approval_id: uuid.UUID, auth: AuthContext
    ) -> Approval:
        approval = await db.scalar(sa.select(Approval).where(Approval.id == approval_id))
        if approval is None:
            raise NotFoundError(message="Approval request not found.", code="APPROVAL_NOT_FOUND")
        if (
            approval.user_id != auth.user.id
            and PermissionCode.APPROVALS_READ_ANY.value not in auth.permissions
        ):
            raise AuthorizationError(
                message="You do not have access to this approval.",
                code="RESOURCE_ACCESS_DENIED",
            )
        return approval

    @staticmethod
    async def list_approvals(
        db: AsyncSession,
        *,
        auth: AuthContext,
        status: str | None = None,
        user_id: uuid.UUID | None = None,
        limit: int = 20,
        offset: int = 0,
    ) -> tuple[list[Approval], int]:
        clamped_limit = max(1, min(limit, 100))
        clamped_offset = max(0, offset)
        can_read_any = PermissionCode.APPROVALS_READ_ANY.value in auth.permissions
        target_user_id = user_id if (user_id is not None and can_read_any) else auth.user.id

        filters = []
        if not can_read_any or user_id is not None:
            filters.append(Approval.user_id == target_user_id)
        if status is not None:
            filters.append(Approval.status == status)

        total = int(
            await db.scalar(sa.select(sa.func.count(Approval.id)).where(*filters)) or 0
        )
        rows = list(
            (
                await db.scalars(
                    sa.select(Approval)
                    .where(*filters)
                    .order_by(Approval.requested_at.desc())
                    .limit(clamped_limit)
                    .offset(clamped_offset)
                )
            ).all()
        )
        return rows, total
