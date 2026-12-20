"""M5 operational dashboard summary API endpoint."""

from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from atlas.api.deps import AuthContext
from atlas.dashboard.schemas import DashboardSummaryResponse
from atlas.dashboard.service import DashboardService
from atlas.db.session import get_db_session
from atlas.rbac.dependencies import require_permissions
from atlas.rbac.permissions import PermissionCode

router = APIRouter(prefix="/dashboard", tags=["dashboard"])


@router.get("/summary", response_model=DashboardSummaryResponse)
async def get_dashboard_summary(
    auth: AuthContext = Depends(require_permissions(PermissionCode.TASKS_READ_OWN)),
    db: AsyncSession = Depends(get_db_session),
) -> DashboardSummaryResponse:
    return await DashboardService.get_summary(db, auth=auth)
