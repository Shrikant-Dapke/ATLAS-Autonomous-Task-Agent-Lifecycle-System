"""Authentication, verification, password recovery, session, and Google OAuth endpoints."""

import uuid

from fastapi import APIRouter, Depends, Query, Request, Response, status
from fastapi.responses import JSONResponse

from atlas.api.deps import (
    AuthContext,
    extract_request_metadata,
    get_app_settings,
    get_auth_service,
    get_current_auth_context,
    get_optional_auth_context,
    get_rate_limiter,
)
from atlas.auth.schemas import (
    ChangePasswordRequest,
    DesktopRefreshRequest,
    ForgotPasswordRequest,
    LoginRequest,
    MessageResponse,
    OAuthIdentityResponse,
    OAuthStartResponse,
    RegisterRequest,
    ResendVerificationRequest,
    ResetPasswordRequest,
    SessionInfoResponse,
    TokenPairResponse,
    UserProfileResponse,
    VerifyEmailRequest,
    WebAuthResponse,
    to_web_auth_response,
)
from atlas.auth.security import (
    clear_auth_cookies,
    clear_oauth_state_cookie,
    enforce_desktop_transport,
    extract_web_refresh_cookie_with_csrf_check,
    hmac_identifier,
    set_auth_cookies,
    set_oauth_state_cookie,
)
from atlas.auth.service import AuthService, user_to_profile
from atlas.core.config import Settings
from atlas.core.errors import AtlasError, build_error_payload
from atlas.core.rate_limit import RateLimiter
from atlas.rbac.dependencies import require_permissions
from atlas.rbac.permissions import PermissionCode

router = APIRouter(prefix="/auth", tags=["auth"])


def _client_key(request: Request, suffix: str, settings: Settings) -> str:
    meta = extract_request_metadata(request, settings=settings)
    host = meta.ip_address or "unknown"
    return f"auth:{suffix}:{host}"


def _email_key(email: str, suffix: str, settings: Settings) -> str:
    secret = settings.get_effective_rate_limit_hmac_key()
    digest = hmac_identifier(email, secret)
    return f"auth:{suffix}:email:{digest}"


@router.post(
    "/register",
    response_model=WebAuthResponse,
    status_code=status.HTTP_201_CREATED,
)
async def register(
    payload: RegisterRequest,
    request: Request,
    response: Response,
    service: AuthService = Depends(get_auth_service),
    limiter: RateLimiter = Depends(get_rate_limiter),
    settings: Settings = Depends(get_app_settings),
) -> WebAuthResponse:
    await limiter.check(
        _client_key(request, "register", settings),
        settings.rate_limit_auth_requests,
        settings.rate_limit_auth_window_seconds,
    )
    await limiter.check(
        _email_key(str(payload.email), "register", settings),
        settings.rate_limit_auth_requests,
        settings.rate_limit_auth_window_seconds,
    )
    meta = extract_request_metadata(request, payload.device_name, settings=settings)
    token_pair = await service.register(
        email=str(payload.email),
        password=payload.password,
        full_name=payload.full_name,
        meta=meta,
        auth_method="password",
    )
    set_auth_cookies(response, token_pair.refresh_token, settings)
    return to_web_auth_response(token_pair)


@router.post("/login", response_model=WebAuthResponse)
async def login(
    payload: LoginRequest,
    request: Request,
    response: Response,
    service: AuthService = Depends(get_auth_service),
    limiter: RateLimiter = Depends(get_rate_limiter),
    settings: Settings = Depends(get_app_settings),
) -> WebAuthResponse:
    await limiter.check(
        _client_key(request, "login", settings),
        settings.rate_limit_auth_requests,
        settings.rate_limit_auth_window_seconds,
    )
    await limiter.check(
        _email_key(str(payload.email), "login", settings),
        settings.rate_limit_auth_requests,
        settings.rate_limit_auth_window_seconds,
    )
    meta = extract_request_metadata(request, payload.device_name, settings=settings)
    token_pair = await service.login(
        email=str(payload.email),
        password=payload.password,
        meta=meta,
        auth_method="password",
    )
    set_auth_cookies(response, token_pair.refresh_token, settings)
    return to_web_auth_response(token_pair)


@router.post("/refresh", response_model=WebAuthResponse)
async def refresh(
    request: Request,
    response: Response,
    service: AuthService = Depends(get_auth_service),
    limiter: RateLimiter = Depends(get_rate_limiter),
    settings: Settings = Depends(get_app_settings),
) -> WebAuthResponse:
    await limiter.check(
        _client_key(request, "refresh", settings),
        settings.rate_limit_auth_requests,
        settings.rate_limit_auth_window_seconds,
    )
    raw_refresh = extract_web_refresh_cookie_with_csrf_check(request, settings)
    meta = extract_request_metadata(request, settings=settings)
    token_pair = await service.refresh(
        raw_refresh_token=raw_refresh, meta=meta, expected_channel="web"
    )
    set_auth_cookies(response, token_pair.refresh_token, settings)
    return to_web_auth_response(token_pair)


@router.post("/logout", response_model=MessageResponse)
async def logout(
    request: Request,
    response: Response,
    auth: AuthContext = Depends(get_current_auth_context),
    service: AuthService = Depends(get_auth_service),
    settings: Settings = Depends(get_app_settings),
) -> MessageResponse:
    if request.cookies.get(settings.refresh_cookie_name):
        extract_web_refresh_cookie_with_csrf_check(request, settings)
    meta = extract_request_metadata(request, settings=settings)
    await service.logout(user_id=auth.user.id, session_id=auth.session.id, meta=meta)
    clear_auth_cookies(response, settings)
    clear_oauth_state_cookie(response, settings)
    return MessageResponse(message="Signed out successfully.")


# ---------------------------------------------------------------------------
# Dedicated Desktop IPC Authentication Flow (no cookies; browser-origin blocked)
# ---------------------------------------------------------------------------


@router.post(
    "/desktop/register",
    response_model=TokenPairResponse,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(enforce_desktop_transport)],
)
async def desktop_register(
    payload: RegisterRequest,
    request: Request,
    service: AuthService = Depends(get_auth_service),
    limiter: RateLimiter = Depends(get_rate_limiter),
    settings: Settings = Depends(get_app_settings),
) -> TokenPairResponse:
    await limiter.check(
        _client_key(request, "desktop_register", settings),
        settings.rate_limit_auth_requests,
        settings.rate_limit_auth_window_seconds,
    )
    await limiter.check(
        _email_key(str(payload.email), "desktop_register", settings),
        settings.rate_limit_auth_requests,
        settings.rate_limit_auth_window_seconds,
    )
    meta = extract_request_metadata(
        request, payload.device_name or "ATLAS Desktop", settings=settings
    )
    return await service.register(
        email=str(payload.email),
        password=payload.password,
        full_name=payload.full_name,
        meta=meta,
        auth_method="desktop_password",
    )


@router.post(
    "/desktop/login",
    response_model=TokenPairResponse,
    dependencies=[Depends(enforce_desktop_transport)],
)
async def desktop_login(
    payload: LoginRequest,
    request: Request,
    service: AuthService = Depends(get_auth_service),
    limiter: RateLimiter = Depends(get_rate_limiter),
    settings: Settings = Depends(get_app_settings),
) -> TokenPairResponse:
    await limiter.check(
        _client_key(request, "desktop_login", settings),
        settings.rate_limit_auth_requests,
        settings.rate_limit_auth_window_seconds,
    )
    await limiter.check(
        _email_key(str(payload.email), "desktop_login", settings),
        settings.rate_limit_auth_requests,
        settings.rate_limit_auth_window_seconds,
    )
    meta = extract_request_metadata(
        request, payload.device_name or "ATLAS Desktop", settings=settings
    )
    return await service.login(
        email=str(payload.email),
        password=payload.password,
        meta=meta,
        auth_method="desktop_password",
    )


@router.post(
    "/desktop/refresh",
    response_model=TokenPairResponse,
    dependencies=[Depends(enforce_desktop_transport)],
)
async def desktop_refresh(
    payload: DesktopRefreshRequest,
    request: Request,
    service: AuthService = Depends(get_auth_service),
    limiter: RateLimiter = Depends(get_rate_limiter),
    settings: Settings = Depends(get_app_settings),
) -> TokenPairResponse:
    await limiter.check(
        _client_key(request, "desktop_refresh", settings),
        settings.rate_limit_auth_requests,
        settings.rate_limit_auth_window_seconds,
    )
    meta = extract_request_metadata(request, settings=settings)
    return await service.refresh(
        raw_refresh_token=payload.refresh_token, meta=meta, expected_channel="desktop"
    )


@router.post(
    "/desktop/logout",
    response_model=MessageResponse,
    dependencies=[Depends(enforce_desktop_transport)],
)
async def desktop_logout(
    request: Request,
    auth: AuthContext = Depends(get_current_auth_context),
    service: AuthService = Depends(get_auth_service),
    settings: Settings = Depends(get_app_settings),
) -> MessageResponse:
    meta = extract_request_metadata(request, settings=settings)
    await service.logout(user_id=auth.user.id, session_id=auth.session.id, meta=meta)
    return MessageResponse(message="Signed out successfully.")


@router.post("/logout-all", response_model=MessageResponse)
async def logout_all(
    request: Request,
    response: Response,
    auth: AuthContext = Depends(get_current_auth_context),
    service: AuthService = Depends(get_auth_service),
    settings: Settings = Depends(get_app_settings),
) -> MessageResponse:
    meta = extract_request_metadata(request, settings=settings)
    revoked = await service.logout_all(user_id=auth.user.id, meta=meta)
    clear_auth_cookies(response, settings)
    clear_oauth_state_cookie(response, settings)
    return MessageResponse(message=f"Signed out of {revoked} active session(s).")


@router.get("/me", response_model=UserProfileResponse)
async def me(auth: AuthContext = Depends(get_current_auth_context)) -> UserProfileResponse:
    return user_to_profile(auth.user, roles=auth.roles)


@router.post("/verify-email", response_model=UserProfileResponse)
async def verify_email(
    payload: VerifyEmailRequest,
    request: Request,
    service: AuthService = Depends(get_auth_service),
    limiter: RateLimiter = Depends(get_rate_limiter),
    settings: Settings = Depends(get_app_settings),
) -> UserProfileResponse:
    await limiter.check(
        _client_key(request, "verify_email", settings),
        settings.rate_limit_auth_requests,
        settings.rate_limit_auth_window_seconds,
    )
    meta = extract_request_metadata(request, settings=settings)
    return await service.verify_email(raw_token=payload.token, meta=meta)


@router.post("/resend-verification", response_model=MessageResponse)
async def resend_verification(
    payload: ResendVerificationRequest,
    request: Request,
    service: AuthService = Depends(get_auth_service),
    limiter: RateLimiter = Depends(get_rate_limiter),
    settings: Settings = Depends(get_app_settings),
) -> MessageResponse:
    await limiter.check(
        _client_key(request, "resend_verification", settings),
        settings.rate_limit_auth_requests,
        settings.rate_limit_auth_window_seconds,
    )
    await limiter.check(
        _email_key(str(payload.email), "resend_verification", settings),
        settings.rate_limit_auth_requests,
        settings.rate_limit_auth_window_seconds,
    )
    meta = extract_request_metadata(request, settings=settings)
    await service.resend_verification(email=str(payload.email), meta=meta)
    return MessageResponse(
        message="If the account exists and is unverified, a verification email has been sent."
    )


@router.post("/forgot-password", response_model=MessageResponse)
async def forgot_password(
    payload: ForgotPasswordRequest,
    request: Request,
    service: AuthService = Depends(get_auth_service),
    limiter: RateLimiter = Depends(get_rate_limiter),
    settings: Settings = Depends(get_app_settings),
) -> MessageResponse:
    await limiter.check(
        _client_key(request, "forgot_password", settings),
        settings.rate_limit_auth_requests,
        settings.rate_limit_auth_window_seconds,
    )
    await limiter.check(
        _email_key(str(payload.email), "forgot_password", settings),
        settings.rate_limit_auth_requests,
        settings.rate_limit_auth_window_seconds,
    )
    meta = extract_request_metadata(request, settings=settings)
    await service.forgot_password(email=str(payload.email), meta=meta)
    return MessageResponse(
        message="If an active account matches that email, a password reset link has been sent."
    )


@router.post("/reset-password", response_model=MessageResponse)
async def reset_password(
    payload: ResetPasswordRequest,
    request: Request,
    service: AuthService = Depends(get_auth_service),
    limiter: RateLimiter = Depends(get_rate_limiter),
    settings: Settings = Depends(get_app_settings),
) -> MessageResponse:
    await limiter.check(
        _client_key(request, "reset_password", settings),
        settings.rate_limit_auth_requests,
        settings.rate_limit_auth_window_seconds,
    )
    meta = extract_request_metadata(request, settings=settings)
    await service.reset_password(
        raw_token=payload.token,
        new_password=payload.new_password,
        meta=meta,
    )
    return MessageResponse(message="Password reset successfully. Please sign in again.")


@router.post("/change-password", response_model=MessageResponse)
async def change_password(
    payload: ChangePasswordRequest,
    request: Request,
    auth: AuthContext = Depends(get_current_auth_context),
    service: AuthService = Depends(get_auth_service),
    limiter: RateLimiter = Depends(get_rate_limiter),
    settings: Settings = Depends(get_app_settings),
) -> MessageResponse:
    await limiter.check(
        _client_key(request, "change_password", settings),
        settings.rate_limit_auth_requests,
        settings.rate_limit_auth_window_seconds,
    )
    await limiter.check(
        f"auth:change_password:user:{auth.user.id}",
        settings.rate_limit_auth_requests,
        settings.rate_limit_auth_window_seconds,
    )
    meta = extract_request_metadata(request, settings=settings)
    await service.change_password(
        user=auth.user,
        current_session_id=auth.session.id,
        current_password=payload.current_password,
        new_password=payload.new_password,
        meta=meta,
    )
    return MessageResponse(message="Password updated successfully.")


@router.get("/sessions", response_model=list[SessionInfoResponse])
async def list_sessions(
    auth: AuthContext = Depends(require_permissions(PermissionCode.SESSIONS_READ_OWN)),
    service: AuthService = Depends(get_auth_service),
) -> list[SessionInfoResponse]:
    return await service.list_sessions(user_id=auth.user.id, current_session_id=auth.session.id)


@router.delete("/sessions/{session_id}", response_model=MessageResponse)
async def revoke_session(
    session_id: uuid.UUID,
    request: Request,
    auth: AuthContext = Depends(require_permissions(PermissionCode.SESSIONS_REVOKE_OWN)),
    service: AuthService = Depends(get_auth_service),
    settings: Settings = Depends(get_app_settings),
) -> MessageResponse:
    meta = extract_request_metadata(request, settings=settings)
    await service.revoke_session(
        user_id=auth.user.id, target_session_id=session_id, meta=meta
    )
    return MessageResponse(message="Session revoked.")


@router.get("/oauth/google/start", response_model=OAuthStartResponse)
async def oauth_google_start(
    request: Request,
    response: Response,
    link_auth: AuthContext | None = Depends(get_optional_auth_context),
    service: AuthService = Depends(get_auth_service),
    limiter: RateLimiter = Depends(get_rate_limiter),
    settings: Settings = Depends(get_app_settings),
) -> OAuthStartResponse:
    await limiter.check(
        _client_key(request, "oauth_start", settings),
        settings.rate_limit_auth_requests,
        settings.rate_limit_auth_window_seconds,
    )
    oauth_start, browser_binding = await service.oauth_google_start(
        link_user_id=link_auth.user.id if link_auth else None,
        link_session_id=link_auth.session.id if link_auth else None,
    )
    set_oauth_state_cookie(response, browser_binding, settings)
    return oauth_start


@router.get("/oauth/google/callback", response_model=WebAuthResponse)
async def oauth_google_callback(
    request: Request,
    response: Response,
    code: str | None = Query(default=None),
    state: str | None = Query(default=None),
    error: str | None = Query(default=None),
    service: AuthService = Depends(get_auth_service),
    limiter: RateLimiter = Depends(get_rate_limiter),
    settings: Settings = Depends(get_app_settings),
) -> WebAuthResponse | JSONResponse:
    await limiter.check(
        _client_key(request, "oauth_callback", settings),
        settings.rate_limit_auth_requests,
        settings.rate_limit_auth_window_seconds,
    )
    if error is not None or not code or not state:
        err_resp = JSONResponse(
            status_code=status.HTTP_400_BAD_REQUEST,
            content=build_error_payload(
                code="OAUTH_PROVIDER_ERROR" if error is not None else "OAUTH_CALLBACK_INVALID",
                message=(
                    "Google OAuth sign-in was cancelled or denied."
                    if error is not None
                    else "Missing required OAuth callback code or state."
                ),
                request_id=getattr(request.state, "request_id", "unknown"),
            ),
        )
        clear_oauth_state_cookie(err_resp, settings)
        return err_resp
    meta = extract_request_metadata(request, device_name="google-oauth", settings=settings)
    binding_cookie = request.cookies.get(settings.oauth_state_cookie_name)
    try:
        token_pair = await service.oauth_google_callback(
            code=code,
            state=state,
            browser_binding_token=binding_cookie,
            meta=meta,
        )
    except AtlasError as exc:
        err_resp = JSONResponse(
            status_code=exc.status_code,
            content=build_error_payload(
                code=exc.code,
                message=exc.message,
                request_id=getattr(request.state, "request_id", "unknown"),
                details=exc.details,
            ),
            headers=exc.headers,
        )
        clear_oauth_state_cookie(err_resp, settings)
        return err_resp

    clear_oauth_state_cookie(response, settings)
    set_auth_cookies(response, token_pair.refresh_token, settings)
    return to_web_auth_response(token_pair)


@router.get("/oauth/identities", response_model=list[OAuthIdentityResponse])
async def list_oauth_identities(
    auth: AuthContext = Depends(get_current_auth_context),
    service: AuthService = Depends(get_auth_service),
) -> list[OAuthIdentityResponse]:
    return await service.list_oauth_identities(user_id=auth.user.id)


@router.delete("/oauth/identities/{provider}", response_model=MessageResponse)
async def unlink_oauth_identity(
    provider: str,
    request: Request,
    auth: AuthContext = Depends(get_current_auth_context),
    service: AuthService = Depends(get_auth_service),
    settings: Settings = Depends(get_app_settings),
) -> MessageResponse:
    meta = extract_request_metadata(request, settings=settings)
    await service.unlink_oauth_identity(user=auth.user, provider=provider, meta=meta)
    return MessageResponse(message=f"{provider} identity unlinked.")
