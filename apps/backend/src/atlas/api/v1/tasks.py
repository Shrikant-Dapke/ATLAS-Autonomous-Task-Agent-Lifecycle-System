"""Task creation, goal planning, DAG execution, cancellation, retry, and events API."""

from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, Query, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from atlas.api.deps import (
    AuthContext,
    EnqueueExecutionFn,
    extract_request_metadata,
    get_app_settings,
    get_bridge_manager,
    get_execution_enqueue_fn,
    get_provider_registry,
    get_tool_registry,
)
from atlas.bridge.manager import BridgeConnectionManager
from atlas.core.config import Settings
from atlas.core.errors import AuthorizationError
from atlas.db.redis import get_redis_client
from atlas.db.session import get_db_session
from atlas.providers.registry import ProviderRegistry
from atlas.rbac.dependencies import require_permissions
from atlas.rbac.permissions import PermissionCode
from atlas.tasks.schemas import (
    CancelTaskRequest,
    CreateTaskRequest,
    PaginatedTasksResponse,
    PlanTaskRequest,
    RetryTaskRequest,
    TaskDetailResponse,
    TaskEventResponse,
    TaskEventsListResponse,
    TaskPlanResponse,
    TaskResponse,
    TaskStepResponse,
    UpdateTaskRequest,
)
from atlas.tasks.service import TaskMetadata, TaskOrchestratorService
from atlas.tools.registry import ToolRegistry

router = APIRouter(prefix="/tasks", tags=["tasks"])


@router.post("", response_model=TaskResponse, status_code=status.HTTP_201_CREATED)
async def create_task(
    payload: CreateTaskRequest,
    request: Request,
    auth: AuthContext = Depends(require_permissions(PermissionCode.TASKS_CREATE)),
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
) -> TaskResponse:
    req_meta = extract_request_metadata(request, settings=settings)
    redis = getattr(request.app.state, "redis", None) or get_redis_client()
    task = await TaskOrchestratorService.create_task(
        db,
        auth=auth,
        payload=payload,
        settings=settings,
        redis=redis,
        metadata=TaskMetadata(ip_address=req_meta.ip_address, user_agent=req_meta.user_agent),
    )
    return TaskResponse.model_validate(task)


@router.get("", response_model=PaginatedTasksResponse)
async def list_tasks(
    status_filter: str | None = Query(default=None, alias="status", max_length=32),
    user_id: uuid.UUID | None = Query(default=None),
    conversation_id: uuid.UUID | None = Query(default=None),
    limit: int = Query(default=20, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    auth: AuthContext = Depends(require_permissions(PermissionCode.TASKS_READ_OWN)),
    db: AsyncSession = Depends(get_db_session),
) -> PaginatedTasksResponse:
    rows, total = await TaskOrchestratorService.list_tasks(
        db,
        auth=auth,
        status=status_filter,
        user_id=user_id,
        conversation_id=conversation_id,
        limit=limit,
        offset=offset,
    )
    return PaginatedTasksResponse(
        items=[TaskResponse.model_validate(r) for r in rows],
        total=total,
        limit=limit,
        offset=offset,
    )


@router.get("/{task_id}", response_model=TaskDetailResponse)
async def get_task_detail(
    task_id: uuid.UUID,
    auth: AuthContext = Depends(require_permissions(PermissionCode.TASKS_READ_OWN)),
    db: AsyncSession = Depends(get_db_session),
) -> TaskDetailResponse:
    task, plans, steps = await TaskOrchestratorService.get_task_detail(
        db, task_id=task_id, auth=auth
    )
    return TaskDetailResponse(
        task=TaskResponse.model_validate(task),
        plans=[TaskPlanResponse.model_validate(p) for p in plans],
        steps=[TaskStepResponse.model_validate(s) for s in steps],
    )


@router.patch("/{task_id}", response_model=TaskResponse)
async def update_task(
    task_id: uuid.UUID,
    payload: UpdateTaskRequest,
    request: Request,
    auth: AuthContext = Depends(require_permissions(PermissionCode.TASKS_UPDATE_OWN)),
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
) -> TaskResponse:
    req_meta = extract_request_metadata(request, settings=settings)
    task = await TaskOrchestratorService.update_task(
        db,
        task_id=task_id,
        auth=auth,
        payload=payload,
        metadata=TaskMetadata(ip_address=req_meta.ip_address, user_agent=req_meta.user_agent),
    )
    return TaskResponse.model_validate(task)


@router.post("/{task_id}/plan", response_model=TaskDetailResponse)
async def plan_task(
    task_id: uuid.UUID,
    request: Request,
    payload: PlanTaskRequest | None = None,
    auth: AuthContext = Depends(require_permissions(PermissionCode.TASKS_UPDATE_OWN)),
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
    provider_registry: ProviderRegistry = Depends(get_provider_registry),
    tool_registry: ToolRegistry = Depends(get_tool_registry),
    bridge_manager: BridgeConnectionManager = Depends(get_bridge_manager),
) -> TaskDetailResponse:
    req_meta = extract_request_metadata(request, settings=settings)
    redis = getattr(request.app.state, "redis", None) or get_redis_client()
    await TaskOrchestratorService.plan_task(
        db,
        task_id=task_id,
        auth=auth,
        settings=settings,
        provider_registry=provider_registry,
        tool_registry=tool_registry,
        bridge_manager=bridge_manager,
        redis=redis,
        provider_name=payload.provider if payload is not None else None,
        replan=payload.replan if payload is not None else False,
        metadata=TaskMetadata(ip_address=req_meta.ip_address, user_agent=req_meta.user_agent),
    )
    task, plans, steps = await TaskOrchestratorService.get_task_detail(
        db, task_id=task_id, auth=auth
    )
    return TaskDetailResponse(
        task=TaskResponse.model_validate(task),
        plans=[TaskPlanResponse.model_validate(p) for p in plans],
        steps=[TaskStepResponse.model_validate(s) for s in steps],
    )


@router.post("/{task_id}/execute", response_model=TaskDetailResponse)
async def execute_task(
    task_id: uuid.UUID,
    request: Request,
    auth: AuthContext = Depends(
        require_permissions(PermissionCode.TASKS_UPDATE_OWN, PermissionCode.TOOLS_EXECUTE)
    ),
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
    tool_registry: ToolRegistry = Depends(get_tool_registry),
    bridge_manager: BridgeConnectionManager = Depends(get_bridge_manager),
    enqueue_fn: EnqueueExecutionFn = Depends(get_execution_enqueue_fn),
) -> TaskDetailResponse:
    req_meta = extract_request_metadata(request, settings=settings)
    redis = getattr(request.app.state, "redis", None) or get_redis_client()
    await TaskOrchestratorService.advance_task(
        db,
        task_id=task_id,
        auth=auth,
        settings=settings,
        tool_registry=tool_registry,
        bridge_manager=bridge_manager,
        redis=redis,
        enqueue_fn=enqueue_fn,
        metadata=TaskMetadata(ip_address=req_meta.ip_address, user_agent=req_meta.user_agent),
    )
    task, plans, steps = await TaskOrchestratorService.get_task_detail(
        db, task_id=task_id, auth=auth
    )
    return TaskDetailResponse(
        task=TaskResponse.model_validate(task),
        plans=[TaskPlanResponse.model_validate(p) for p in plans],
        steps=[TaskStepResponse.model_validate(s) for s in steps],
    )


@router.post("/{task_id}/cancel", response_model=TaskResponse)
async def cancel_task(
    task_id: uuid.UUID,
    request: Request,
    payload: CancelTaskRequest | None = None,
    auth: AuthContext = Depends(require_permissions(PermissionCode.TASKS_CANCEL_OWN)),
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
    bridge_manager: BridgeConnectionManager = Depends(get_bridge_manager),
) -> TaskResponse:
    req_meta = extract_request_metadata(request, settings=settings)
    redis = getattr(request.app.state, "redis", None) or get_redis_client()
    task = await TaskOrchestratorService.cancel_task(
        db,
        task_id=task_id,
        auth=auth,
        bridge_manager=bridge_manager,
        redis=redis,
        reason=payload.reason if payload is not None else None,
        metadata=TaskMetadata(ip_address=req_meta.ip_address, user_agent=req_meta.user_agent),
    )
    return TaskResponse.model_validate(task)


@router.post("/{task_id}/retry", response_model=TaskDetailResponse)
async def retry_task(
    task_id: uuid.UUID,
    request: Request,
    payload: RetryTaskRequest | None = None,
    auth: AuthContext = Depends(require_permissions(PermissionCode.TASKS_UPDATE_OWN)),
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
    provider_registry: ProviderRegistry = Depends(get_provider_registry),
    tool_registry: ToolRegistry = Depends(get_tool_registry),
    bridge_manager: BridgeConnectionManager = Depends(get_bridge_manager),
    enqueue_fn: EnqueueExecutionFn = Depends(get_execution_enqueue_fn),
) -> TaskDetailResponse:
    replan = payload.replan if payload is not None else False
    if not replan and PermissionCode.TOOLS_EXECUTE.value not in auth.permissions:
        raise AuthorizationError(
            message="Retrying execution steps requires tools:execute permission.",
            code="INSUFFICIENT_PERMISSIONS",
            details={"missing_permissions": [PermissionCode.TOOLS_EXECUTE.value]},
        )
    req_meta = extract_request_metadata(request, settings=settings)
    redis = getattr(request.app.state, "redis", None) or get_redis_client()
    await TaskOrchestratorService.retry_task(
        db,
        task_id=task_id,
        auth=auth,
        settings=settings,
        provider_registry=provider_registry,
        tool_registry=tool_registry,
        bridge_manager=bridge_manager,
        redis=redis,
        enqueue_fn=enqueue_fn,
        replan=replan,
        metadata=TaskMetadata(ip_address=req_meta.ip_address, user_agent=req_meta.user_agent),
    )
    task, plans, steps = await TaskOrchestratorService.get_task_detail(
        db, task_id=task_id, auth=auth
    )
    return TaskDetailResponse(
        task=TaskResponse.model_validate(task),
        plans=[TaskPlanResponse.model_validate(p) for p in plans],
        steps=[TaskStepResponse.model_validate(s) for s in steps],
    )


@router.get("/{task_id}/events", response_model=TaskEventsListResponse)
async def list_task_events(
    task_id: uuid.UUID,
    after_sequence: int = Query(default=0, ge=0),
    limit: int = Query(default=100, ge=1, le=500),
    auth: AuthContext = Depends(require_permissions(PermissionCode.TASKS_READ_OWN)),
    db: AsyncSession = Depends(get_db_session),
) -> TaskEventsListResponse:
    events = await TaskOrchestratorService.list_task_events(
        db, task_id=task_id, auth=auth, after_sequence=after_sequence, limit=limit
    )
    return TaskEventsListResponse(
        task_id=task_id,
        items=[TaskEventResponse.model_validate(e) for e in events],
        total=len(events),
    )
