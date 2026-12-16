"""Human Approval Lifecycle REST API endpoints with strict D4 enforcement."""

from __future__ import annotations

import uuid

import sqlalchemy as sa
from fastapi import APIRouter, Depends, Query, Request
from sqlalchemy.ext.asyncio import AsyncSession

from atlas.api.deps import (
    AuthContext,
    EnqueueExecutionFn,
    extract_request_metadata,
    get_app_settings,
    get_bridge_manager,
    get_current_auth_context,
    get_execution_enqueue_fn,
    get_tool_registry,
)
from atlas.approvals.models import Approval
from atlas.approvals.schemas import (
    ApprovalResponse,
    ApproveActionRequest,
    CancelApprovalRequest,
    PaginatedApprovalsResponse,
    RejectActionRequest,
)
from atlas.approvals.service import ApprovalMetadata, ApprovalService
from atlas.bridge.manager import BridgeConnectionManager
from atlas.core.config import Settings
from atlas.core.errors import AuthorizationError, ConflictError
from atlas.db.redis import get_redis_client
from atlas.db.session import get_db_session
from atlas.rbac.dependencies import require_permissions
from atlas.rbac.permissions import PermissionCode
from atlas.tasks.service import TaskOrchestratorService
from atlas.tools.registry import ToolRegistry

router = APIRouter(prefix="/approvals", tags=["approvals"])


@router.get("", response_model=PaginatedApprovalsResponse)
async def list_approvals(
    status_filter: str | None = Query(default=None, alias="status", max_length=32),
    user_id: uuid.UUID | None = Query(default=None),
    limit: int = Query(default=20, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    auth: AuthContext = Depends(require_permissions(PermissionCode.APPROVALS_READ_OWN)),
    db: AsyncSession = Depends(get_db_session),
) -> PaginatedApprovalsResponse:
    rows, total = await ApprovalService.list_approvals(
        db,
        auth=auth,
        status=status_filter,
        user_id=user_id,
        limit=limit,
        offset=offset,
    )
    return PaginatedApprovalsResponse(
        items=[ApprovalResponse.model_validate(r) for r in rows],
        total=total,
        limit=limit,
        offset=offset,
    )


@router.get("/{approval_id}", response_model=ApprovalResponse)
async def get_approval(
    approval_id: uuid.UUID,
    auth: AuthContext = Depends(require_permissions(PermissionCode.APPROVALS_READ_OWN)),
    db: AsyncSession = Depends(get_db_session),
) -> ApprovalResponse:
    row = await ApprovalService.get_approval(db, approval_id=approval_id, auth=auth)
    return ApprovalResponse.model_validate(row)


@router.post("/{approval_id}/approve", response_model=ApprovalResponse)
async def approve_action(
    approval_id: uuid.UUID,
    request: Request,
    payload: ApproveActionRequest | None = None,
    auth: AuthContext = Depends(require_permissions(PermissionCode.APPROVALS_DECIDE_OWN)),
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
    registry: ToolRegistry = Depends(get_tool_registry),
    bridge_manager: BridgeConnectionManager = Depends(get_bridge_manager),
    enqueue_fn: EnqueueExecutionFn = Depends(get_execution_enqueue_fn),
) -> ApprovalResponse:
    req_meta = extract_request_metadata(request, settings=settings)
    redis = getattr(request.app.state, "redis", None) or get_redis_client()
    try:
        approval = await ApprovalService.approve(
            db,
            approval_id=approval_id,
            auth=auth,
            expected_action_hash=payload.expected_action_hash if payload is not None else None,
            reason=payload.reason if payload is not None else None,
            metadata=ApprovalMetadata(
                ip_address=req_meta.ip_address, user_agent=req_meta.user_agent
            ),
        )
    except ConflictError as exc:
        if exc.code == "APPROVAL_EXPIRED":
            expired_exec_id = await db.scalar(
                sa.select(Approval.execution_id).where(Approval.id == approval_id)
            )
            if expired_exec_id is not None:
                await TaskOrchestratorService.sync_execution_result(
                    db,
                    execution_id=expired_exec_id,
                    settings=settings,
                    tool_registry=registry,
                    bridge_manager=bridge_manager,
                    redis=redis,
                )
        raise
    await TaskOrchestratorService.sync_execution_result(
        db,
        execution_id=approval.execution_id,
        settings=settings,
        tool_registry=registry,
        bridge_manager=bridge_manager,
        redis=redis,
        enqueue_fn=enqueue_fn,
    )
    await enqueue_fn(approval.execution_id)
    return ApprovalResponse.model_validate(approval)


@router.post("/{approval_id}/reject", response_model=ApprovalResponse)
async def reject_action(
    approval_id: uuid.UUID,
    request: Request,
    payload: RejectActionRequest | None = None,
    auth: AuthContext = Depends(require_permissions(PermissionCode.APPROVALS_DECIDE_OWN)),
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
    registry: ToolRegistry = Depends(get_tool_registry),
    bridge_manager: BridgeConnectionManager = Depends(get_bridge_manager),
) -> ApprovalResponse:
    req_meta = extract_request_metadata(request, settings=settings)
    redis = getattr(request.app.state, "redis", None) or get_redis_client()
    try:
        approval = await ApprovalService.reject(
            db,
            approval_id=approval_id,
            auth=auth,
            reason=payload.reason if payload is not None else None,
            metadata=ApprovalMetadata(
                ip_address=req_meta.ip_address, user_agent=req_meta.user_agent
            ),
        )
    except ConflictError as exc:
        if exc.code == "APPROVAL_EXPIRED":
            expired_exec_id = await db.scalar(
                sa.select(Approval.execution_id).where(Approval.id == approval_id)
            )
            if expired_exec_id is not None:
                await TaskOrchestratorService.sync_execution_result(
                    db,
                    execution_id=expired_exec_id,
                    settings=settings,
                    tool_registry=registry,
                    bridge_manager=bridge_manager,
                    redis=redis,
                )
        raise
    await TaskOrchestratorService.sync_execution_result(
        db,
        execution_id=approval.execution_id,
        settings=settings,
        tool_registry=registry,
        bridge_manager=bridge_manager,
        redis=redis,
    )
    return ApprovalResponse.model_validate(approval)


@router.post("/{approval_id}/cancel", response_model=ApprovalResponse)
async def cancel_approval(
    approval_id: uuid.UUID,
    request: Request,
    payload: CancelApprovalRequest | None = None,
    auth: AuthContext = Depends(get_current_auth_context),
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
    registry: ToolRegistry = Depends(get_tool_registry),
    bridge_manager: BridgeConnectionManager = Depends(get_bridge_manager),
) -> ApprovalResponse:
    has_perm = (
        PermissionCode.APPROVALS_DECIDE_OWN.value in auth.permissions
        or PermissionCode.APPROVALS_CANCEL_ANY.value in auth.permissions
    )
    if not has_perm:
        raise AuthorizationError(
            message="You do not have permission to cancel this approval.",
            code="INSUFFICIENT_PERMISSIONS",
        )
    req_meta = extract_request_metadata(request, settings=settings)
    approval = await ApprovalService.cancel(
        db,
        approval_id=approval_id,
        auth=auth,
        reason=payload.reason if payload is not None else None,
        metadata=ApprovalMetadata(
            ip_address=req_meta.ip_address, user_agent=req_meta.user_agent
        ),
    )
    redis = getattr(request.app.state, "redis", None) or get_redis_client()
    await TaskOrchestratorService.sync_execution_result(
        db,
        execution_id=approval.execution_id,
        settings=settings,
        tool_registry=registry,
        bridge_manager=bridge_manager,
        redis=redis,
    )
    return ApprovalResponse.model_validate(approval)
