"""Own-scope aggregate metrics service for the M5 operational dashboard."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from atlas.api.deps import AuthContext
from atlas.approvals.models import Approval
from atlas.auth.security import as_utc
from atlas.dashboard.schemas import (
    DashboardApprovalsSummary,
    DashboardExecutionsSummary,
    DashboardSummaryResponse,
    DashboardTasksSummary,
)
from atlas.execution.models import Execution
from atlas.rbac.permissions import PermissionCode
from atlas.tasks.enums import TaskStatus
from atlas.tasks.models import Task
from atlas.tools.enums import ApprovalStatus, ExecutionStatus

_ACTIVE_TASK_STATUSES = frozenset(
    {
        TaskStatus.CREATED.value,
        TaskStatus.UNDERSTANDING.value,
        TaskStatus.PLANNING.value,
        TaskStatus.AWAITING_APPROVAL.value,
        TaskStatus.READY.value,
        TaskStatus.RUNNING.value,
        TaskStatus.REPLANNING.value,
        TaskStatus.VERIFYING.value,
    }
)

_ACTIVE_EXECUTION_STATUSES = frozenset(
    {
        ExecutionStatus.CREATED.value,
        ExecutionStatus.EVALUATING.value,
        ExecutionStatus.AWAITING_APPROVAL.value,
        ExecutionStatus.QUEUED.value,
        ExecutionStatus.RUNNING.value,
    }
)


class DashboardService:
    """Computes strictly own-scope dashboard counts using indexed GROUP BY queries."""

    @staticmethod
    async def get_summary(
        db: AsyncSession,
        *,
        auth: AuthContext,
        now: datetime | None = None,
    ) -> DashboardSummaryResponse:
        ref_now = as_utc(now) if now is not None else datetime.now(UTC)
        assert ref_now is not None
        owner_id = auth.user.id

        # 1. Tasks summary (strictly own-scope, regardless of :read:any).
        tasks_by_status = {status.value: 0 for status in TaskStatus}
        task_rows = (
            await db.execute(
                sa.select(Task.status, sa.func.count(Task.id))
                .where(Task.user_id == owner_id)
                .group_by(Task.status)
            )
        ).all()
        for status_val, count_val in task_rows:
            tasks_by_status[str(status_val)] = int(count_val)
        active_tasks_total = sum(
            count for st, count in tasks_by_status.items() if st in _ACTIVE_TASK_STATUSES
        )
        tasks_summary = DashboardTasksSummary(
            by_status=tasks_by_status,
            active_total=active_tasks_total,
        )

        # 2. Approvals summary (permission-gated, strictly own-scope, excludes overdue F19).
        approvals_summary: DashboardApprovalsSummary | None = None
        if PermissionCode.APPROVALS_READ_OWN.value in auth.permissions:
            approval_row = (
                await db.execute(
                    sa.select(
                        sa.func.count(Approval.id),
                        sa.func.min(Approval.expires_at),
                    ).where(
                        Approval.user_id == owner_id,
                        Approval.status == ApprovalStatus.PENDING.value,
                        Approval.expires_at > ref_now,
                    )
                )
            ).one()
            pending_total = int(approval_row[0] or 0)
            next_expires_at = as_utc(approval_row[1]) if approval_row[1] is not None else None
            approvals_summary = DashboardApprovalsSummary(
                pending_total=pending_total,
                next_expires_at=next_expires_at,
            )

        # 3. Executions summary (permission-gated, strictly own-scope).
        executions_summary: DashboardExecutionsSummary | None = None
        if PermissionCode.EXECUTIONS_READ_OWN.value in auth.permissions:
            active_exec_total = int(
                await db.scalar(
                    sa.select(sa.func.count(Execution.id)).where(
                        Execution.user_id == owner_id,
                        Execution.status.in_(_ACTIVE_EXECUTION_STATUSES),
                    )
                )
                or 0
            )
            window_start = ref_now - timedelta(hours=24)
            exec_by_status = {status.value: 0 for status in ExecutionStatus}
            exec_rows = (
                await db.execute(
                    sa.select(Execution.status, sa.func.count(Execution.id))
                    .where(
                        Execution.user_id == owner_id,
                        Execution.created_at >= window_start,
                    )
                    .group_by(Execution.status)
                )
            ).all()
            for status_val, count_val in exec_rows:
                exec_by_status[str(status_val)] = int(count_val)
            executions_summary = DashboardExecutionsSummary(
                active_total=active_exec_total,
                last_24h_by_status=exec_by_status,
            )

        return DashboardSummaryResponse(
            generated_at=ref_now,
            tasks=tasks_summary,
            approvals=approvals_summary,
            executions=executions_summary,
        )
