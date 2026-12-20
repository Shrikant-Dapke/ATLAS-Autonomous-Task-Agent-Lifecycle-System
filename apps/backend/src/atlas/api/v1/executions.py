"""M3 Execution submission, inspection, cancellation, retry, and artifact REST endpoints."""

from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, Query, Request, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from atlas.api.deps import (
    AuthContext,
    EnqueueExecutionFn,
    extract_request_metadata,
    get_app_settings,
    get_artifact_store,
    get_bridge_manager,
    get_execution_enqueue_fn,
    get_tool_registry,
)
from atlas.approvals.schemas import ApprovalResponse
from atlas.autonomy.schemas import PolicyDecisionResponse
from atlas.bridge.manager import BridgeConnectionManager
from atlas.core.config import Settings
from atlas.db.redis import get_redis_client
from atlas.db.session import get_db_session
from atlas.execution.artifacts import ArtifactStore
from atlas.execution.schemas import (
    CancelExecutionRequest,
    CreateExecutionRequest,
    ExecutionArtifactResponse,
    ExecutionDetailResponse,
    ExecutionResponse,
    PaginatedExecutionsResponse,
    ReapprovalRequest,
    RetryExecutionRequest,
    ToolInvocationResponse,
)
from atlas.execution.service import ExecutionMetadata, ExecutionRuntimeService
from atlas.rbac.dependencies import require_permissions
from atlas.rbac.permissions import PermissionCode
from atlas.tasks.service import TaskOrchestratorService
from atlas.tools.registry import ToolRegistry

router = APIRouter(prefix="/executions", tags=["executions"])


@router.post("", response_model=ExecutionResponse, status_code=status.HTTP_201_CREATED)
async def submit_execution(
    payload: CreateExecutionRequest,
    request: Request,
    auth: AuthContext = Depends(require_permissions(PermissionCode.TOOLS_EXECUTE)),
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
    registry: ToolRegistry = Depends(get_tool_registry),
    bridge_manager: BridgeConnectionManager = Depends(get_bridge_manager),
    enqueue_fn: EnqueueExecutionFn = Depends(get_execution_enqueue_fn),
) -> ExecutionResponse:
    req_meta = extract_request_metadata(request, settings=settings)
    redis = getattr(request.app.state, "redis", None) or get_redis_client()
    execution = await ExecutionRuntimeService.submit_execution(
        db,
        auth=auth,
        payload=payload,
        settings=settings,
        registry=registry,
        bridge_manager=bridge_manager,
        redis=redis,
        enqueue_fn=enqueue_fn,
        metadata=ExecutionMetadata(
            ip_address=req_meta.ip_address, user_agent=req_meta.user_agent
        ),
    )
    return ExecutionResponse.model_validate(execution)


@router.get("", response_model=PaginatedExecutionsResponse)
async def list_executions(
    status_filter: str | None = Query(default=None, alias="status", max_length=32),
    task_id: uuid.UUID | None = Query(default=None),
    tool_name: str | None = Query(default=None, min_length=1, max_length=120),
    user_id: uuid.UUID | None = Query(default=None),
    limit: int = Query(default=20, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    auth: AuthContext = Depends(require_permissions(PermissionCode.EXECUTIONS_READ_OWN)),
    db: AsyncSession = Depends(get_db_session),
) -> PaginatedExecutionsResponse:
    rows, total = await ExecutionRuntimeService.list_executions(
        db,
        auth=auth,
        status=status_filter,
        task_id=task_id,
        tool_name=tool_name,
        user_id=user_id,
        limit=limit,
        offset=offset,
    )
    return PaginatedExecutionsResponse(
        items=[ExecutionResponse.model_validate(r) for r in rows],
        total=total,
        limit=limit,
        offset=offset,
    )


@router.get("/{execution_id}", response_model=ExecutionDetailResponse)
async def get_execution_detail(
    execution_id: uuid.UUID,
    auth: AuthContext = Depends(require_permissions(PermissionCode.EXECUTIONS_READ_OWN)),
    db: AsyncSession = Depends(get_db_session),
) -> ExecutionDetailResponse:
    (
        execution,
        invocations,
        artifacts,
        policies,
        approvals,
    ) = await ExecutionRuntimeService.get_execution_detail(
        db, execution_id=execution_id, auth=auth
    )
    return ExecutionDetailResponse(
        execution=ExecutionResponse.model_validate(execution),
        invocations=[ToolInvocationResponse.model_validate(i) for i in invocations],
        artifacts=[ExecutionArtifactResponse.model_validate(a) for a in artifacts],
        policy_decisions=[PolicyDecisionResponse.model_validate(p) for p in policies],
        approvals=[ApprovalResponse.model_validate(ap) for ap in approvals],
    )


@router.post("/{execution_id}/cancel", response_model=ExecutionResponse)
async def cancel_execution(
    execution_id: uuid.UUID,
    request: Request,
    payload: CancelExecutionRequest | None = None,
    auth: AuthContext = Depends(require_permissions(PermissionCode.EXECUTIONS_CANCEL_OWN)),
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
    registry: ToolRegistry = Depends(get_tool_registry),
    bridge_manager: BridgeConnectionManager = Depends(get_bridge_manager),
) -> ExecutionResponse:
    req_meta = extract_request_metadata(request, settings=settings)
    redis = getattr(request.app.state, "redis", None) or get_redis_client()
    cancelled = await ExecutionRuntimeService.cancel_execution(
        db,
        execution_id=execution_id,
        auth=auth,
        bridge_manager=bridge_manager,
        redis=redis,
        reason=payload.reason if payload is not None else None,
        metadata=ExecutionMetadata(
            ip_address=req_meta.ip_address, user_agent=req_meta.user_agent
        ),
    )
    if cancelled.task_id is not None:
        await TaskOrchestratorService.sync_execution_result(
            db,
            execution_id=cancelled.id,
            settings=settings,
            tool_registry=registry,
            bridge_manager=bridge_manager,
            redis=redis,
        )
    return ExecutionResponse.model_validate(cancelled)


@router.post("/{execution_id}/retry", response_model=ExecutionResponse)
async def retry_execution(
    execution_id: uuid.UUID,
    request: Request,
    payload: RetryExecutionRequest | None = None,
    auth: AuthContext = Depends(require_permissions(PermissionCode.TOOLS_EXECUTE)),
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
    registry: ToolRegistry = Depends(get_tool_registry),
    bridge_manager: BridgeConnectionManager = Depends(get_bridge_manager),
    enqueue_fn: EnqueueExecutionFn = Depends(get_execution_enqueue_fn),
) -> ExecutionResponse:
    req_meta = extract_request_metadata(request, settings=settings)
    redis = getattr(request.app.state, "redis", None) or get_redis_client()
    retried = await ExecutionRuntimeService.retry_execution(
        db,
        execution_id=execution_id,
        auth=auth,
        settings=settings,
        registry=registry,
        bridge_manager=bridge_manager,
        redis=redis,
        enqueue_fn=enqueue_fn,
        approval_ttl_seconds=payload.approval_ttl_seconds if payload is not None else None,
        metadata=ExecutionMetadata(
            ip_address=req_meta.ip_address, user_agent=req_meta.user_agent
        ),
    )
    return ExecutionResponse.model_validate(retried)


@router.post(
    "/{execution_id}/reapproval",
    response_model=ApprovalResponse,
    status_code=status.HTTP_201_CREATED,
)
async def request_execution_reapproval(
    execution_id: uuid.UUID,
    request: Request,
    payload: ReapprovalRequest | None = None,
    auth: AuthContext = Depends(require_permissions(PermissionCode.APPROVALS_DECIDE_OWN)),
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
) -> ApprovalResponse:
    req_meta = extract_request_metadata(request, settings=settings)
    approval = await ExecutionRuntimeService.request_reapproval(
        db,
        execution_id=execution_id,
        auth=auth,
        settings=settings,
        ttl_seconds=payload.ttl_seconds if payload is not None else None,
        metadata=ExecutionMetadata(
            ip_address=req_meta.ip_address, user_agent=req_meta.user_agent
        ),
    )
    return ApprovalResponse.model_validate(approval)


@router.get("/{execution_id}/artifacts", response_model=list[ExecutionArtifactResponse])
async def list_execution_artifacts(
    execution_id: uuid.UUID,
    auth: AuthContext = Depends(require_permissions(PermissionCode.ARTIFACTS_READ_OWN)),
    db: AsyncSession = Depends(get_db_session),
) -> list[ExecutionArtifactResponse]:
    artifacts = await ExecutionRuntimeService.list_execution_artifacts(
        db, execution_id=execution_id, auth=auth
    )
    return [ExecutionArtifactResponse.model_validate(a) for a in artifacts]


@router.get("/{execution_id}/artifacts/{artifact_id}")
async def download_execution_artifact(
    execution_id: uuid.UUID,
    artifact_id: uuid.UUID,
    auth: AuthContext = Depends(require_permissions(PermissionCode.ARTIFACTS_READ_OWN)),
    db: AsyncSession = Depends(get_db_session),
    artifact_store: ArtifactStore = Depends(get_artifact_store),
) -> Response:
    artifact = await ExecutionRuntimeService.get_artifact(
        db,
        execution_id=execution_id,
        artifact_id=artifact_id,
        auth=auth,
    )
    content = artifact_store.read_artifact_bytes(artifact)
    return Response(
        content=content,
        media_type=artifact.media_type,
        headers={
            "Content-Disposition": f'attachment; filename="{artifact.filename}"',
            "X-Content-Type-Options": "nosniff",
        },
    )
