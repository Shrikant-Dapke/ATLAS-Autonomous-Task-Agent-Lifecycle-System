"""Authentication, verification, password recovery, session, and Google OAuth endpoints."""

import uuid

from fastapi import APIRouter, Depends, Query, Request, Response, status

from atlas.api.deps import (
    AuthContext,
    extract_request_metadata,
    get_app_settings,
    get_auth_service,
    get_current_auth_context,
    get_optional_user_id,
    get_rate_limiter,
)
from atlas.auth.schemas import (
    ChangePasswordRequest,
    ForgotPasswordRequest,
    LoginRequest,
    LogoutRequest,
    MessageResponse,
    OAuthIdentityResponse,
    OAuthStartResponse,
    RefreshRequest,
    RegisterRequest,
    ResendVerificationRequest,
    ResetPasswordRequest,
    SessionInfoResponse,
    TokenPairResponse,
    UserProfileResponse,
    VerifyEmailRequest,
)
from atlas.auth.security import (
    clear_auth_cookies,
    extract_refresh_token_with_csrf_check,
    hmac_identifier,
    set_auth_cookies,
)
from atlas.auth.service import AuthService, user_to_profile
from atlas.core.config import Settings
from atlas.core.rate_limit import RateLimiter

router = APIRouter(prefix="/auth", tags=["auth"])


def _client_key(request: Request, suffix: str, settings: Settings) -> str:
    meta = extract_request_metadata(request, settings=settings)
    host = meta.ip_address or "unknown"
    return f"auth:{suffix}:{host}"


def _email_key(email: str, suffix: str, settings: Settings) -> str:
    secret = settings.rate_limit_hmac_key or settings.jwt_secret_key
    digest = hmac_identifier(email, secret)
    return f"auth:{suffix}:email:{digest}"


@router.post(
    "/register",
    response_model=TokenPairResponse,
    status_code=status.HTTP_201_CREATED,
)
async def register(
    payload: RegisterRequest,
    request: Request,
    response: Response,
    service: AuthService = Depends(get_auth_service),
    limiter: RateLimiter = Depends(get_rate_limiter),
    settings: Settings = Depends(get_app_settings),
) -> TokenPairResponse:
    await limiter.check(
        _client_key(request, "register", settings),
        settings.rate_limit_auth_requests,
        settings.rate_limit_auth_window_seconds,
    )
    meta = extract_request_metadata(request, payload.device_name, settings=settings)
    token_pair = await service.register(
        email=str(payload.email),
        password=payload.password,
        full_name=payload.full_name,
        meta=meta,
    )
    set_auth_cookies(response, token_pair.refresh_token, settings)
    return token_pair


@router.post("/login", response_model=TokenPairResponse)
async def login(
    payload: LoginRequest,
    request: Request,
    response: Response,
    service: AuthService = Depends(get_auth_service),
    limiter: RateLimiter = Depends(get_rate_limiter),
    settings: Settings = Depends(get_app_settings),
) -> TokenPairResponse:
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
    )
    set_auth_cookies(response, token_pair.refresh_token, settings)
    return token_pair


@router.post("/refresh", response_model=TokenPairResponse)
async def refresh(
    request: Request,
    response: Response,
    payload: RefreshRequest | None = None,
    service: AuthService = Depends(get_auth_service),
    limiter: RateLimiter = Depends(get_rate_limiter),
    settings: Settings = Depends(get_app_settings),
) -> TokenPairResponse:
    await limiter.check(
        _client_key(request, "refresh", settings),
        settings.rate_limit_auth_requests,
        settings.rate_limit_auth_window_seconds,
    )
    raw_refresh = extract_refresh_token_with_csrf_check(
        request, payload.refresh_token if payload else None, settings
    )
    meta = extract_request_metadata(request, settings=settings)
    token_pair = await service.refresh(raw_refresh_token=raw_refresh, meta=meta)
    set_auth_cookies(response, token_pair.refresh_token, settings)
    return token_pair


@router.post("/logout", response_model=MessageResponse)
async def logout(
    request: Request,
    response: Response,
    payload: LogoutRequest | None = None,
    auth: AuthContext = Depends(get_current_auth_context),
    service: AuthService = Depends(get_auth_service),
    settings: Settings = Depends(get_app_settings),
) -> MessageResponse:
    if payload is None or not payload.refresh_token:
        cookie_refresh = request.cookies.get(settings.refresh_cookie_name)
        if cookie_refresh:
            extract_refresh_token_with_csrf_check(request, None, settings)
    meta = extract_request_metadata(request, settings=settings)
    await service.logout(user_id=auth.user.id, session_id=auth.session.id, meta=meta)
    clear_auth_cookies(response, settings)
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
    return MessageResponse(message=f"Signed out of {revoked} active session(s).")


@router.get("/me", response_model=UserProfileResponse)
async def me(auth: AuthContext = Depends(get_current_auth_context)) -> UserProfileResponse:
    return user_to_profile(auth.user)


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
    settings: Settings = Depends(get_app_settings),
) -> MessageResponse:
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
    auth: AuthContext = Depends(get_current_auth_context),
    service: AuthService = Depends(get_auth_service),
) -> list[SessionInfoResponse]:
    return await service.list_sessions(user_id=auth.user.id, current_session_id=auth.session.id)


@router.delete("/sessions/{session_id}", response_model=MessageResponse)
async def revoke_session(
    session_id: uuid.UUID,
    request: Request,
    auth: AuthContext = Depends(get_current_auth_context),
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
    link_user_id: uuid.UUID | None = Depends(get_optional_user_id),
    service: AuthService = Depends(get_auth_service),
    limiter: RateLimiter = Depends(get_rate_limiter),
    settings: Settings = Depends(get_app_settings),
) -> OAuthStartResponse:
    await limiter.check(
        _client_key(request, "oauth_start", settings),
        settings.rate_limit_auth_requests,
        settings.rate_limit_auth_window_seconds,
    )
    return await service.oauth_google_start(link_user_id=link_user_id)


@router.get("/oauth/google/callback", response_model=TokenPairResponse)
async def oauth_google_callback(
    request: Request,
    response: Response,
    code: str = Query(min_length=1),
    state: str = Query(min_length=1),
    service: AuthService = Depends(get_auth_service),
    limiter: RateLimiter = Depends(get_rate_limiter),
    settings: Settings = Depends(get_app_settings),
) -> TokenPairResponse:
    await limiter.check(
        _client_key(request, "oauth_callback", settings),
        settings.rate_limit_auth_requests,
        settings.rate_limit_auth_window_seconds,
    )
    meta = extract_request_metadata(request, device_name="google-oauth", settings=settings)
    token_pair = await service.oauth_google_callback(code=code, state=state, meta=meta)
    set_auth_cookies(response, token_pair.refresh_token, settings)
    return token_pair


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
