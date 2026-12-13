"""FastAPI dependencies for authentication, services, and rate limiting."""

import uuid
from dataclasses import dataclass

import sqlalchemy as sa
from fastapi import Depends, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.ext.asyncio import AsyncSession

from atlas.auth.models import User, UserSession
from atlas.auth.oauth_google import GoogleOAuthClient, GoogleOAuthClientProtocol
from atlas.auth.security import as_utc, decode_access_token
from atlas.auth.service import AuthService, RequestMetadata
from atlas.core.config import Settings, get_settings
from atlas.core.errors import AuthenticationError, AuthorizationError
from atlas.core.rate_limit import RateLimiter
from atlas.db.redis import get_redis_client
from atlas.db.session import get_db_session
from atlas.email.base import EmailProvider
from atlas.email.factory import create_email_provider

_bearer_scheme = HTTPBearer(auto_error=False)


@dataclass(frozen=True)
class AuthContext:
    user: User
    session: UserSession


def get_app_settings(request: Request) -> Settings:
    settings = getattr(request.app.state, "settings", None)
    return settings if isinstance(settings, Settings) else get_settings()


def get_email_provider(
    request: Request, settings: Settings = Depends(get_app_settings)
) -> EmailProvider:
    provider = getattr(request.app.state, "email_provider", None)
    if provider is None:
        provider = create_email_provider(settings)
        request.app.state.email_provider = provider
    return provider


def get_google_oauth_client(
    request: Request, settings: Settings = Depends(get_app_settings)
) -> GoogleOAuthClientProtocol:
    client = getattr(request.app.state, "google_oauth_client", None)
    if client is None:
        client = GoogleOAuthClient(settings)
        request.app.state.google_oauth_client = client
    return client


def get_rate_limiter(
    request: Request, settings: Settings = Depends(get_app_settings)
) -> RateLimiter:
    redis_client = getattr(request.app.state, "redis", None) or get_redis_client()
    return RateLimiter(redis=redis_client, enabled=settings.rate_limit_enabled)


def get_auth_service(
    request: Request,
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
    email_provider: EmailProvider = Depends(get_email_provider),
    google_client: GoogleOAuthClientProtocol = Depends(get_google_oauth_client),
) -> AuthService:
    redis_client = getattr(request.app.state, "redis", None) or get_redis_client()
    return AuthService(
        db=db,
        redis=redis_client,
        settings=settings,
        email_provider=email_provider,
        google_client=google_client,
    )


def extract_request_metadata(
    request: Request,
    device_name: str | None = None,
    settings: Settings | None = None,
) -> RequestMetadata:
    peer_ip = request.client.host if request.client else None
    cfg = settings or get_app_settings(request)
    trusted = {ip.strip() for ip in cfg.trusted_proxy_ips if ip.strip()}

    forwarded = request.headers.get("X-Forwarded-For")
    if forwarded and peer_ip is not None and peer_ip in trusted:
        ip_address = forwarded.split(",")[0].strip() or peer_ip
    else:
        ip_address = peer_ip

    return RequestMetadata(
        ip_address=ip_address,
        user_agent=request.headers.get("User-Agent"),
        device_name=device_name,
    )


async def _resolve_auth_context(
    token: str, db: AsyncSession, settings: Settings
) -> AuthContext:
    claims = decode_access_token(token, settings)
    session_row = await db.scalar(
        sa.select(UserSession).where(
            UserSession.id == claims.session_id,
            UserSession.user_id == claims.user_id,
        )
    )
    if session_row is None or session_row.revoked_at is not None:
        raise AuthenticationError(message="Session is revoked or invalid.", code="SESSION_REVOKED")

    from datetime import UTC, datetime

    expires_at = as_utc(session_row.expires_at)
    if expires_at is None or expires_at <= datetime.now(UTC):
        raise AuthenticationError(message="Session expired.", code="SESSION_EXPIRED")

    user = await db.scalar(sa.select(User).where(User.id == claims.user_id))
    if user is None:
        raise AuthenticationError(message="User not found.", code="INVALID_TOKEN")
    if not user.is_active:
        raise AuthorizationError(message="Account is disabled.", code="ACCOUNT_DISABLED")

    return AuthContext(user=user, session=session_row)


async def get_current_auth_context(
    credentials: HTTPAuthorizationCredentials | None = Depends(_bearer_scheme),
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
) -> AuthContext:
    if credentials is None or credentials.scheme.lower() != "bearer":
        raise AuthenticationError(message="Missing Bearer token.", code="AUTHENTICATION_REQUIRED")
    return await _resolve_auth_context(credentials.credentials, db, settings)


async def get_optional_user_id(
    credentials: HTTPAuthorizationCredentials | None = Depends(_bearer_scheme),
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
) -> uuid.UUID | None:
    if credentials is None or credentials.scheme.lower() != "bearer":
        return None
    ctx = await _resolve_auth_context(credentials.credentials, db, settings)
    return ctx.user.id
