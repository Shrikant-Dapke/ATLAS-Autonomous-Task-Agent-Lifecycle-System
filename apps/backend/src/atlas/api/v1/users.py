"""Self-service user profile, preferences, security events, sessions, and lifecycle endpoints."""

import uuid

from fastapi import APIRouter, Depends, Query, Request, Response

from atlas.api.deps import (
    AuthContext,
    extract_request_metadata,
    get_app_settings,
    get_auth_service,
    get_rate_limiter,
    get_user_service,
)
from atlas.auth.schemas import MessageResponse, SessionInfoResponse
from atlas.auth.security import (
    clear_auth_cookies,
    clear_oauth_state_cookie,
    extract_web_refresh_cookie_with_csrf_check,
)
from atlas.auth.service import AuthService
from atlas.core.config import Settings
from atlas.core.rate_limit import RateLimiter
from atlas.rbac.dependencies import require_permissions
from atlas.rbac.permissions import PermissionCode
from atlas.users.schemas import (
    DeactivateAccountRequest,
    DeleteAccountRequest,
    PaginatedSecurityEventsResponse,
    UpdatePreferencesRequest,
    UpdateProfileRequest,
    UserPreferencesResponse,
    UserProfileDetailResponse,
)
from atlas.users.service import UserService

router = APIRouter(prefix="/users", tags=["users"])


@router.get("/me", response_model=UserProfileDetailResponse)
async def get_my_profile(
    auth: AuthContext = Depends(require_permissions(PermissionCode.PROFILE_READ_OWN)),
) -> UserProfileDetailResponse:
    return UserService.build_profile_detail(auth.user, auth.roles, auth.permissions)


@router.patch("/me", response_model=UserProfileDetailResponse)
async def update_my_profile(
    payload: UpdateProfileRequest,
    request: Request,
    auth: AuthContext = Depends(require_permissions(PermissionCode.PROFILE_UPDATE_OWN)),
    service: UserService = Depends(get_user_service),
    settings: Settings = Depends(get_app_settings),
) -> UserProfileDetailResponse:
    meta = extract_request_metadata(request, settings=settings)
    return await service.update_profile(user_id=auth.user.id, payload=payload, meta=meta)


@router.get("/me/preferences", response_model=UserPreferencesResponse)
async def get_my_preferences(
    auth: AuthContext = Depends(require_permissions(PermissionCode.SETTINGS_READ_OWN)),
    service: UserService = Depends(get_user_service),
) -> UserPreferencesResponse:
    return await service.get_preferences(user_id=auth.user.id)


@router.patch("/me/preferences", response_model=UserPreferencesResponse)
async def update_my_preferences(
    payload: UpdatePreferencesRequest,
    request: Request,
    auth: AuthContext = Depends(require_permissions(PermissionCode.SETTINGS_UPDATE_OWN)),
    service: UserService = Depends(get_user_service),
    settings: Settings = Depends(get_app_settings),
) -> UserPreferencesResponse:
    meta = extract_request_metadata(request, settings=settings)
    return await service.update_preferences(user_id=auth.user.id, payload=payload, meta=meta)


@router.get("/me/security-events", response_model=PaginatedSecurityEventsResponse)
async def list_my_security_events(
    limit: int = Query(default=25, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    auth: AuthContext = Depends(require_permissions(PermissionCode.SECURITY_EVENTS_READ_OWN)),
    service: UserService = Depends(get_user_service),
) -> PaginatedSecurityEventsResponse:
    return await service.list_security_events(user_id=auth.user.id, limit=limit, offset=offset)


@router.get("/me/sessions", response_model=list[SessionInfoResponse])
async def list_my_sessions(
    auth: AuthContext = Depends(require_permissions(PermissionCode.SESSIONS_READ_OWN)),
    auth_service: AuthService = Depends(get_auth_service),
) -> list[SessionInfoResponse]:
    return await auth_service.list_sessions(
        user_id=auth.user.id, current_session_id=auth.session.id
    )


@router.delete("/me/sessions/{session_id}", response_model=MessageResponse)
async def revoke_my_session(
    session_id: uuid.UUID,
    request: Request,
    auth: AuthContext = Depends(require_permissions(PermissionCode.SESSIONS_REVOKE_OWN)),
    auth_service: AuthService = Depends(get_auth_service),
    settings: Settings = Depends(get_app_settings),
) -> MessageResponse:
    meta = extract_request_metadata(request, settings=settings)
    await auth_service.revoke_session(
        user_id=auth.user.id, target_session_id=session_id, meta=meta
    )
    return MessageResponse(message="Session revoked.")


@router.post("/me/deactivate", response_model=MessageResponse)
async def deactivate_my_account(
    payload: DeactivateAccountRequest,
    request: Request,
    response: Response,
    auth: AuthContext = Depends(require_permissions(PermissionCode.ACCOUNT_DEACTIVATE_OWN)),
    service: UserService = Depends(get_user_service),
    limiter: RateLimiter = Depends(get_rate_limiter),
    settings: Settings = Depends(get_app_settings),
) -> MessageResponse:
    meta = extract_request_metadata(request, settings=settings)
    await limiter.check(
        f"users:deactivate:{auth.user.id}",
        settings.rate_limit_auth_requests,
        settings.rate_limit_auth_window_seconds,
    )
    if request.cookies.get(settings.refresh_cookie_name):
        extract_web_refresh_cookie_with_csrf_check(request, settings)

    await service.deactivate_account(user_id=auth.user.id, payload=payload, meta=meta)
    clear_auth_cookies(response, settings)
    clear_oauth_state_cookie(response, settings)
    return MessageResponse(message="Account deactivated successfully.")


@router.post("/me/delete", response_model=MessageResponse)
async def delete_my_account(
    payload: DeleteAccountRequest,
    request: Request,
    response: Response,
    auth: AuthContext = Depends(require_permissions(PermissionCode.ACCOUNT_DELETE_OWN)),
    service: UserService = Depends(get_user_service),
    limiter: RateLimiter = Depends(get_rate_limiter),
    settings: Settings = Depends(get_app_settings),
) -> MessageResponse:
    meta = extract_request_metadata(request, settings=settings)
    await limiter.check(
        f"users:delete:{auth.user.id}",
        settings.rate_limit_auth_requests,
        settings.rate_limit_auth_window_seconds,
    )
    if request.cookies.get(settings.refresh_cookie_name):
        extract_web_refresh_cookie_with_csrf_check(request, settings)

    result_status = await service.delete_account(user_id=auth.user.id, payload=payload, meta=meta)
    clear_auth_cookies(response, settings)
    clear_oauth_state_cookie(response, settings)
    if result_status == "deleted":
        return MessageResponse(message="Account permanently deleted.")
    return MessageResponse(message="Account deletion scheduled. All sessions have been signed out.")
