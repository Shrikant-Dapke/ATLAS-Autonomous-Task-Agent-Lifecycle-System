"""Desktop device enrollment, authorized local workspaces, and bridge ticket endpoints."""

from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from atlas.api.deps import AuthContext, extract_request_metadata, get_app_settings
from atlas.bridge.schemas import (
    BridgeTicketRequest,
    BridgeTicketResponse,
    DeviceResponse,
    EnrollDeviceRequest,
    RegisterWorkspaceRequest,
    WorkspaceResponse,
)
from atlas.bridge.service import BridgeService
from atlas.core.config import Settings
from atlas.core.errors import AuthenticationError
from atlas.db.redis import get_redis_client
from atlas.db.session import get_db_session
from atlas.rbac.dependencies import require_permissions
from atlas.rbac.permissions import PermissionCode

router = APIRouter(tags=["desktop-bridge"])


@router.post("/devices", response_model=DeviceResponse, status_code=status.HTTP_201_CREATED)
async def enroll_device(
    payload: EnrollDeviceRequest,
    request: Request,
    auth: AuthContext = Depends(require_permissions(PermissionCode.DEVICES_MANAGE_OWN)),
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
) -> DeviceResponse:
    meta = extract_request_metadata(request, settings=settings)
    device = await BridgeService.enroll_device(
        db,
        user_id=auth.user.id,
        name=payload.name,
        platform=payload.platform,
        public_key=payload.public_key,
        ip_address=meta.ip_address,
        user_agent=meta.user_agent,
    )
    await db.commit()
    return DeviceResponse.model_validate(device)


@router.get("/devices", response_model=list[DeviceResponse])
async def list_devices(
    auth: AuthContext = Depends(require_permissions(PermissionCode.DEVICES_MANAGE_OWN)),
    db: AsyncSession = Depends(get_db_session),
) -> list[DeviceResponse]:
    devices = await BridgeService.list_devices(db, user_id=auth.user.id)
    return [DeviceResponse.model_validate(d) for d in devices]


@router.post("/devices/{device_id}/revoke", response_model=DeviceResponse)
async def revoke_device(
    device_id: uuid.UUID,
    request: Request,
    auth: AuthContext = Depends(require_permissions(PermissionCode.DEVICES_MANAGE_OWN)),
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
) -> DeviceResponse:
    meta = extract_request_metadata(request, settings=settings)
    redis = getattr(request.app.state, "redis", None) or get_redis_client()
    device = await BridgeService.revoke_device(
        db,
        user_id=auth.user.id,
        device_id=device_id,
        redis=redis,
        ip_address=meta.ip_address,
        user_agent=meta.user_agent,
    )
    await db.commit()
    return DeviceResponse.model_validate(device)


@router.post("/workspaces", response_model=WorkspaceResponse, status_code=status.HTTP_201_CREATED)
async def register_workspace(
    payload: RegisterWorkspaceRequest,
    request: Request,
    auth: AuthContext = Depends(require_permissions(PermissionCode.WORKSPACES_MANAGE_OWN)),
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
) -> WorkspaceResponse:
    meta = extract_request_metadata(request, settings=settings)
    workspace = await BridgeService.register_workspace(
        db,
        user_id=auth.user.id,
        device_id=payload.device_id,
        label=payload.label,
        root_path_hash=payload.root_path_hash,
        display_path=payload.display_path,
        access_mode=payload.access_mode,
        ip_address=meta.ip_address,
        user_agent=meta.user_agent,
    )
    await db.commit()
    return WorkspaceResponse.model_validate(workspace)


@router.get("/workspaces", response_model=list[WorkspaceResponse])
async def list_workspaces(
    auth: AuthContext = Depends(require_permissions(PermissionCode.WORKSPACES_MANAGE_OWN)),
    db: AsyncSession = Depends(get_db_session),
) -> list[WorkspaceResponse]:
    rows = await BridgeService.list_workspaces(db, user_id=auth.user.id, active_only=True)
    return [WorkspaceResponse.model_validate(r) for r in rows]


@router.delete("/workspaces/{workspace_id}", response_model=WorkspaceResponse)
async def deactivate_workspace(
    workspace_id: uuid.UUID,
    request: Request,
    auth: AuthContext = Depends(require_permissions(PermissionCode.WORKSPACES_MANAGE_OWN)),
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
) -> WorkspaceResponse:
    meta = extract_request_metadata(request, settings=settings)
    ws = await BridgeService.deactivate_workspace(
        db,
        user_id=auth.user.id,
        workspace_id=workspace_id,
        ip_address=meta.ip_address,
        user_agent=meta.user_agent,
    )
    await db.commit()
    return WorkspaceResponse.model_validate(ws)


@router.post("/bridge/ticket", response_model=BridgeTicketResponse)
async def issue_bridge_ticket(
    payload: BridgeTicketRequest,
    request: Request,
    auth: AuthContext = Depends(require_permissions(PermissionCode.BRIDGE_CONNECT_OWN)),
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
) -> BridgeTicketResponse:
    if auth.session is None:
        raise AuthenticationError(
            message="Active authenticated session is required.",
            code="SESSION_REQUIRED",
        )
    redis = getattr(request.app.state, "redis", None) or get_redis_client()
    ticket, expires_in = await BridgeService.issue_bridge_ticket(
        db,
        redis=redis,
        user_id=auth.user.id,
        session_id=auth.session.id,
        device_id=payload.device_id,
        settings=settings,
    )
    return BridgeTicketResponse(ticket=ticket, expires_in=expires_in, device_id=payload.device_id)
