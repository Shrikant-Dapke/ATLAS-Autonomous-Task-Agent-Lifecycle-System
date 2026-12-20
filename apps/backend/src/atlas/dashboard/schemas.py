"""Pydantic v2 response schemas for the M5 operational dashboard summary."""

from __future__ import annotations

from datetime import datetime

from pydantic import BaseModel


class DashboardTasksSummary(BaseModel):
    by_status: dict[str, int]
    active_total: int


class DashboardApprovalsSummary(BaseModel):
    pending_total: int
    next_expires_at: datetime | None = None


class DashboardExecutionsSummary(BaseModel):
    active_total: int
    last_24h_by_status: dict[str, int]


class DashboardSummaryResponse(BaseModel):
    generated_at: datetime
    tasks: DashboardTasksSummary
    approvals: DashboardApprovalsSummary | None = None
    executions: DashboardExecutionsSummary | None = None
