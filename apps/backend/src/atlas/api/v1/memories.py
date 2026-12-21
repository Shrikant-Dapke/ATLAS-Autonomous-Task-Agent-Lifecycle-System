"""REST API endpoints for the M6 Memory Engine (`/api/v1/memories`)."""

from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, Query, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from atlas.api.deps import (
    AuthContext,
    extract_request_metadata,
    get_app_settings,
    get_provider_registry,
)
from atlas.core.config import Settings
from atlas.core.errors import AuthorizationError
from atlas.db.session import get_db_session
from atlas.memory.schemas import (
    CreateMemoryRequest,
    DeleteMemoryResponse,
    MemoryResponse,
    MemorySearchRequest,
    MemorySearchResponse,
    MemoryStatus,
    MemoryTrustLevel,
    MemoryType,
    PaginatedMemoriesResponse,
    UpdateMemoryRequest,
)
from atlas.memory.service import MemoryMetadata, MemoryService
from atlas.providers.registry import ProviderRegistry
from atlas.rbac.dependencies import require_permissions
from atlas.rbac.permissions import PermissionCode
from atlas.tools.enums import DataClassification

router = APIRouter(prefix="/memories", tags=["memories"])


@router.get("", response_model=PaginatedMemoriesResponse)
async def list_memories(
    memory_type: MemoryType | None = Query(default=None),
    memory_status: MemoryStatus | None = Query(default=None, alias="status"),
    trust_level: MemoryTrustLevel | None = Query(default=None),
    data_classification: DataClassification | None = Query(default=None),
    source_task_id: uuid.UUID | None = Query(default=None),
    source_conversation_id: uuid.UUID | None = Query(default=None),
    q: str | None = Query(default=None, max_length=200),
    limit: int = Query(default=25, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    auth: AuthContext = Depends(require_permissions(PermissionCode.MEMORIES_READ_OWN)),
    db: AsyncSession = Depends(get_db_session),
) -> PaginatedMemoriesResponse:
    return await MemoryService.list_memories(
        db,
        user_id=auth.user.id,
        memory_type=memory_type,
        status=memory_status,
        trust_level=trust_level,
        data_classification=data_classification.value if data_classification else None,
        source_task_id=source_task_id,
        source_conversation_id=source_conversation_id,
        query=q,
        limit=limit,
        offset=offset,
    )


@router.post("", response_model=MemoryResponse, status_code=status.HTTP_201_CREATED)
async def create_memory(
    payload: CreateMemoryRequest,
    request: Request,
    auth: AuthContext = Depends(require_permissions(PermissionCode.MEMORIES_WRITE_OWN)),
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
    provider_registry: ProviderRegistry = Depends(get_provider_registry),
) -> MemoryResponse:
    meta = extract_request_metadata(request, settings=settings)
    return await MemoryService.create_memory(
        db,
        user_id=auth.user.id,
        payload=payload,
        settings=settings,
        provider_registry=provider_registry,
        metadata=MemoryMetadata(ip_address=meta.ip_address, user_agent=meta.user_agent),
    )


@router.post("/search", response_model=MemorySearchResponse)
async def search_memories(
    payload: MemorySearchRequest,
    auth: AuthContext = Depends(require_permissions(PermissionCode.MEMORIES_READ_OWN)),
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
    provider_registry: ProviderRegistry = Depends(get_provider_registry),
) -> MemorySearchResponse:
    if (
        payload.include_knowledge
        and PermissionCode.KNOWLEDGE_READ_OWN.value not in auth.permissions
    ):
        raise AuthorizationError(
            message="Searching knowledge documents requires knowledge:read:own permission.",
            code="PERMISSION_DENIED",
        )
    return await MemoryService.search_memories(
        db,
        user_id=auth.user.id,
        payload=payload,
        settings=settings,
        provider_registry=provider_registry,
    )


@router.get("/{memory_id}", response_model=MemoryResponse)
async def get_memory(
    memory_id: uuid.UUID,
    auth: AuthContext = Depends(require_permissions(PermissionCode.MEMORIES_READ_OWN)),
    db: AsyncSession = Depends(get_db_session),
) -> MemoryResponse:
    return await MemoryService.get_memory(db, user_id=auth.user.id, memory_id=memory_id)


@router.patch("/{memory_id}", response_model=MemoryResponse)
async def update_memory(
    memory_id: uuid.UUID,
    payload: UpdateMemoryRequest,
    request: Request,
    auth: AuthContext = Depends(require_permissions(PermissionCode.MEMORIES_WRITE_OWN)),
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
    provider_registry: ProviderRegistry = Depends(get_provider_registry),
) -> MemoryResponse:
    meta = extract_request_metadata(request, settings=settings)
    return await MemoryService.update_memory(
        db,
        user_id=auth.user.id,
        memory_id=memory_id,
        payload=payload,
        settings=settings,
        provider_registry=provider_registry,
        metadata=MemoryMetadata(ip_address=meta.ip_address, user_agent=meta.user_agent),
    )


@router.post("/{memory_id}/approve", response_model=MemoryResponse)
async def approve_memory(
    memory_id: uuid.UUID,
    request: Request,
    auth: AuthContext = Depends(require_permissions(PermissionCode.MEMORIES_WRITE_OWN)),
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
    provider_registry: ProviderRegistry = Depends(get_provider_registry),
) -> MemoryResponse:
    meta = extract_request_metadata(request, settings=settings)
    return await MemoryService.approve_memory(
        db,
        user_id=auth.user.id,
        memory_id=memory_id,
        settings=settings,
        provider_registry=provider_registry,
        metadata=MemoryMetadata(ip_address=meta.ip_address, user_agent=meta.user_agent),
    )


@router.post("/{memory_id}/reject", response_model=MemoryResponse)
async def reject_memory(
    memory_id: uuid.UUID,
    request: Request,
    auth: AuthContext = Depends(require_permissions(PermissionCode.MEMORIES_WRITE_OWN)),
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
) -> MemoryResponse:
    meta = extract_request_metadata(request, settings=settings)
    return await MemoryService.reject_memory(
        db,
        user_id=auth.user.id,
        memory_id=memory_id,
        metadata=MemoryMetadata(ip_address=meta.ip_address, user_agent=meta.user_agent),
    )


@router.delete("/{memory_id}", response_model=DeleteMemoryResponse)
async def delete_memory(
    memory_id: uuid.UUID,
    request: Request,
    auth: AuthContext = Depends(require_permissions(PermissionCode.MEMORIES_DELETE_OWN)),
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
) -> DeleteMemoryResponse:
    meta = extract_request_metadata(request, settings=settings)
    deleted_id = await MemoryService.delete_memory(
        db,
        user_id=auth.user.id,
        memory_id=memory_id,
        metadata=MemoryMetadata(ip_address=meta.ip_address, user_agent=meta.user_agent),
    )
    return DeleteMemoryResponse(id=deleted_id)
