"""RBAC-protected administrative user, role, session, and audit log endpoints."""

import uuid

from fastapi import APIRouter, Depends, Query, Request

from atlas.api.deps import (
    AuthContext,
    extract_request_metadata,
    get_app_settings,
    get_user_service,
)
from atlas.auth.schemas import MessageResponse
from atlas.core.config import Settings
from atlas.rbac.dependencies import require_permissions
from atlas.rbac.permissions import PermissionCode
from atlas.users.schemas import (
    AdminUpdateUserRolesRequest,
    AdminUpdateUserStatusRequest,
    AdminUserDetailResponse,
    PaginatedAdminUsersResponse,
    PaginatedAuditLogsResponse,
    RoleSummaryResponse,
)
from atlas.users.service import UserService

router = APIRouter(prefix="/admin", tags=["admin"])


@router.get("/users", response_model=PaginatedAdminUsersResponse)
async def list_users(
    search: str | None = Query(default=None, max_length=120),
    account_status: str | None = Query(default=None, max_length=32),
    role: str | None = Query(default=None, max_length=32),
    limit: int = Query(default=25, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    _auth: AuthContext = Depends(require_permissions(PermissionCode.USERS_LIST)),
    service: UserService = Depends(get_user_service),
) -> PaginatedAdminUsersResponse:
    return await service.admin_list_users(
        search=search,
        account_status=account_status,
        role=role,
        limit=limit,
        offset=offset,
    )


@router.get("/users/{user_id}", response_model=AdminUserDetailResponse)
async def get_user_detail(
    user_id: uuid.UUID,
    _auth: AuthContext = Depends(require_permissions(PermissionCode.USERS_READ)),
    service: UserService = Depends(get_user_service),
) -> AdminUserDetailResponse:
    return await service.admin_get_user(target_user_id=user_id)


@router.patch("/users/{user_id}/status", response_model=AdminUserDetailResponse)
async def update_user_status(
    user_id: uuid.UUID,
    payload: AdminUpdateUserStatusRequest,
    request: Request,
    auth: AuthContext = Depends(require_permissions(PermissionCode.USERS_UPDATE_STATUS)),
    service: UserService = Depends(get_user_service),
    settings: Settings = Depends(get_app_settings),
) -> AdminUserDetailResponse:
    meta = extract_request_metadata(request, settings=settings)
    return await service.admin_update_user_status(
        actor=auth, target_user_id=user_id, payload=payload, meta=meta
    )


@router.put("/users/{user_id}/roles", response_model=AdminUserDetailResponse)
async def update_user_roles(
    user_id: uuid.UUID,
    payload: AdminUpdateUserRolesRequest,
    request: Request,
    auth: AuthContext = Depends(require_permissions(PermissionCode.USERS_MANAGE_ROLES)),
    service: UserService = Depends(get_user_service),
    settings: Settings = Depends(get_app_settings),
) -> AdminUserDetailResponse:
    meta = extract_request_metadata(request, settings=settings)
    return await service.admin_update_user_roles(
        actor=auth, target_user_id=user_id, payload=payload, meta=meta
    )


@router.post("/users/{user_id}/revoke-sessions", response_model=MessageResponse)
async def revoke_user_sessions(
    user_id: uuid.UUID,
    request: Request,
    auth: AuthContext = Depends(require_permissions(PermissionCode.USERS_REVOKE_SESSIONS)),
    service: UserService = Depends(get_user_service),
    settings: Settings = Depends(get_app_settings),
) -> MessageResponse:
    meta = extract_request_metadata(request, settings=settings)
    revoked = await service.admin_revoke_user_sessions(
        actor=auth, target_user_id=user_id, meta=meta
    )
    return MessageResponse(message=f"Revoked {revoked} active session(s).")


@router.delete("/users/{user_id}", response_model=MessageResponse)
async def delete_user(
    user_id: uuid.UUID,
    request: Request,
    auth: AuthContext = Depends(require_permissions(PermissionCode.USERS_DELETE)),
    service: UserService = Depends(get_user_service),
    settings: Settings = Depends(get_app_settings),
) -> MessageResponse:
    meta = extract_request_metadata(request, settings=settings)
    await service.admin_delete_user(actor=auth, target_user_id=user_id, meta=meta)
    return MessageResponse(message="User account deleted and anonymized.")


@router.get("/roles", response_model=list[RoleSummaryResponse])
async def list_roles(
    _auth: AuthContext = Depends(require_permissions(PermissionCode.ROLES_READ)),
    service: UserService = Depends(get_user_service),
) -> list[RoleSummaryResponse]:
    return await service.admin_list_roles()


@router.get("/audit-logs", response_model=PaginatedAuditLogsResponse)
async def list_audit_logs(
    user_id: uuid.UUID | None = Query(default=None),
    action: str | None = Query(default=None, max_length=120),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    _auth: AuthContext = Depends(require_permissions(PermissionCode.AUDIT_READ)),
    service: UserService = Depends(get_user_service),
) -> PaginatedAuditLogsResponse:
    return await service.admin_list_audit_logs(
        user_id=user_id,
        action=action,
        limit=limit,
        offset=offset,
    )
