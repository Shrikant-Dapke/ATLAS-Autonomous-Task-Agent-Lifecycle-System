"""FastAPI dependencies for authentication, services, and rate limiting."""

import ipaddress
import uuid
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass

import sqlalchemy as sa
from fastapi import Depends, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.ext.asyncio import AsyncSession

from atlas.auth.models import User, UserSession
from atlas.auth.oauth_google import GoogleOAuthClient, GoogleOAuthClientProtocol
from atlas.auth.security import as_utc, decode_access_token
from atlas.auth.service import AuthService, RequestMetadata
from atlas.bridge.manager import BridgeConnectionManager
from atlas.core.config import Settings, get_settings
from atlas.core.errors import AtlasError, AuthenticationError, AuthorizationError
from atlas.core.rate_limit import RateLimiter
from atlas.db.redis import get_redis_client
from atlas.db.session import get_db_session
from atlas.email.base import EmailProvider
from atlas.email.factory import create_email_provider
from atlas.execution.artifacts import ArtifactStore
from atlas.knowledge.service import EnqueueKnowledgeIndexFn
from atlas.knowledge.storage import KnowledgeStorage
from atlas.providers.registry import ProviderRegistry, create_default_provider_registry
from atlas.rbac.service import RBACService
from atlas.tools.registry import ToolRegistry
from atlas.users.service import UserService

EnqueueExecutionFn = Callable[[uuid.UUID], Awaitable[None]]
EnqueueMemoryExtractFn = Callable[[uuid.UUID], Awaitable[None]]

_bearer_scheme = HTTPBearer(auto_error=False)


@dataclass(frozen=True)
class AuthContext:
    user: User
    session: UserSession | None = None
    roles: frozenset[str] = frozenset()
    permissions: frozenset[str] = frozenset()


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
    return RateLimiter(
        redis=redis_client,
        enabled=settings.rate_limit_enabled,
        fail_closed=settings.is_rate_limit_fail_closed(),
    )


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


def get_user_service(
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
    email_provider: EmailProvider = Depends(get_email_provider),
) -> UserService:
    return UserService(
        db=db,
        settings=settings,
        email_provider=email_provider,
    )


def _normalize_ip_address(
    address: ipaddress.IPv4Address | ipaddress.IPv6Address,
) -> ipaddress.IPv4Address | ipaddress.IPv6Address:
    """Unwrap IPv4-mapped IPv6 addresses (e.g. ::ffff:127.0.0.1 -> 127.0.0.1)."""
    if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped is not None:
        return address.ipv4_mapped
    return address


def _is_ip_in_networks(
    address: ipaddress.IPv4Address | ipaddress.IPv6Address,
    networks: Sequence[ipaddress.IPv4Network | ipaddress.IPv6Network],
) -> bool:
    normalized = _normalize_ip_address(address)
    return any(address in net or normalized in net for net in networks)


def resolve_client_ip(
    peer_ip: str | None,
    x_forwarded_for: str | Sequence[str] | None,
    trusted_proxy_networks: Sequence[ipaddress.IPv4Network | ipaddress.IPv6Network],
) -> str | None:
    """Resolve client IP trusting the socket peer first and walking XFF right-to-left."""
    if not peer_ip:
        return None
    try:
        raw_peer = ipaddress.ip_address(peer_ip.strip())
    except ValueError:
        return peer_ip
    peer_ip_str = str(_normalize_ip_address(raw_peer))

    # Only honor X-Forwarded-For when the direct TCP peer is an explicitly trusted proxy.
    if not trusted_proxy_networks or not _is_ip_in_networks(raw_peer, trusted_proxy_networks):
        return peer_ip_str

    if not x_forwarded_for:
        return peer_ip_str

    header_lines = [x_forwarded_for] if isinstance(x_forwarded_for, str) else list(x_forwarded_for)
    raw_hops = [item for line in header_lines for item in line.split(",")]
    if not raw_hops:
        return peer_ip_str

    # Walk right-to-left across folded header lines: nearest proxy appended the previous
    # hop's IP, whereas leftmost entries can be freely forged by untrusted clients.
    last_valid_ip = peer_ip_str
    for raw_hop in reversed(raw_hops):
        hop = raw_hop.strip()
        if not hop:
            continue
        try:
            parsed_hop = ipaddress.ip_address(hop)
        except ValueError:
            return last_valid_ip
        last_valid_ip = str(_normalize_ip_address(parsed_hop))
        if not _is_ip_in_networks(parsed_hop, trusted_proxy_networks):
            return last_valid_ip

    return last_valid_ip


def extract_request_metadata(
    request: Request,
    device_name: str | None = None,
    settings: Settings | None = None,
) -> RequestMetadata:
    peer_ip = request.client.host if request.client else None
    cfg = settings or get_app_settings(request)
    if hasattr(request.headers, "getlist"):
        xff_values: list[str] = request.headers.getlist("X-Forwarded-For")
    else:
        single_xff = request.headers.get("X-Forwarded-For")
        xff_values = [single_xff] if single_xff is not None else []
    ip_address = resolve_client_ip(
        peer_ip=peer_ip,
        x_forwarded_for=xff_values or None,
        trusted_proxy_networks=cfg.get_trusted_proxy_networks(),
    )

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
    if not user.is_active or user.account_status != "active":
        raise AuthorizationError(message="Account is disabled.", code="ACCOUNT_DISABLED")

    roles, permissions = await RBACService.get_user_roles_and_permissions(db, user.id)
    return AuthContext(
        user=user,
        session=session_row,
        roles=roles,
        permissions=permissions,
    )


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


async def get_optional_auth_context(
    credentials: HTTPAuthorizationCredentials | None = Depends(_bearer_scheme),
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
) -> AuthContext | None:
    if credentials is None or credentials.scheme.lower() != "bearer":
        return None
    return await _resolve_auth_context(credentials.credentials, db, settings)


def get_bridge_manager(
    request: Request, settings: Settings = Depends(get_app_settings)
) -> BridgeConnectionManager:
    mgr = getattr(request.app.state, "bridge_manager", None)
    if mgr is None:
        mgr = BridgeConnectionManager(presence_ttl_seconds=settings.bridge_presence_ttl_seconds)
        request.app.state.bridge_manager = mgr
    return mgr


def get_tool_registry(
    request: Request,
    bridge_manager: BridgeConnectionManager = Depends(get_bridge_manager),
) -> ToolRegistry:
    registry = getattr(request.app.state, "tool_registry", None)
    if registry is None:
        registry = ToolRegistry(bridge_manager=bridge_manager)
        request.app.state.tool_registry = registry
    return registry


def get_artifact_store(
    request: Request, settings: Settings = Depends(get_app_settings)
) -> ArtifactStore:
    store = getattr(request.app.state, "artifact_store", None)
    if store is None:
        store = ArtifactStore(settings.artifacts_dir, max_bytes=settings.artifact_max_bytes)
        request.app.state.artifact_store = store
    return store


def get_provider_registry(
    request: Request, settings: Settings = Depends(get_app_settings)
) -> ProviderRegistry:
    registry = getattr(request.app.state, "provider_registry", None)
    if registry is None:
        registry = create_default_provider_registry(settings)
        request.app.state.provider_registry = registry
    return registry


def get_execution_enqueue_fn(
    request: Request, settings: Settings = Depends(get_app_settings)
) -> EnqueueExecutionFn:
    custom = getattr(request.app.state, "enqueue_execution", None)
    if custom is not None:
        return custom  # type: ignore[return-value]

    async def _enqueue(execution_id: uuid.UUID) -> None:
        arq_pool = getattr(request.app.state, "arq_pool", None)
        if arq_pool is not None:
            await arq_pool.enqueue_job("execute_tool_job", str(execution_id))
            return
        if settings.app_env == "test":
            recorded = getattr(request.app.state, "enqueued_executions", None)
            if not isinstance(recorded, list):
                recorded = []
                request.app.state.enqueued_executions = recorded
            recorded.append(execution_id)
            return
        raise AtlasError(
            code="QUEUE_UNAVAILABLE",
            message="ARQ execution queue is not connected.",
            status_code=503,
        )

    return _enqueue


def get_knowledge_storage(
    request: Request, settings: Settings = Depends(get_app_settings)
) -> KnowledgeStorage:
    store = getattr(request.app.state, "knowledge_storage", None)
    if store is None:
        store = KnowledgeStorage(settings.knowledge_dir, max_bytes=settings.knowledge_max_bytes)
        request.app.state.knowledge_storage = store
    return store


def get_knowledge_enqueue_fn(
    request: Request,
) -> EnqueueKnowledgeIndexFn | None:
    custom = getattr(request.app.state, "enqueue_knowledge_index", None)
    if custom is not None:
        return custom  # type: ignore[return-value]
    arq_pool = getattr(request.app.state, "arq_pool", None)
    if arq_pool is None:
        # Returning None enables bounded inline indexing fallback in KnowledgeService.
        return None

    async def _enqueue(document_id: uuid.UUID) -> None:
        await arq_pool.enqueue_job("index_knowledge_document_job", str(document_id))

    return _enqueue


def get_memory_extract_enqueue_fn(
    request: Request,
) -> EnqueueMemoryExtractFn | None:
    custom = getattr(request.app.state, "enqueue_memory_extract", None)
    if custom is not None:
        return custom  # type: ignore[return-value]
    arq_pool = getattr(request.app.state, "arq_pool", None)
    if arq_pool is None:
        return None

    async def _enqueue(task_id: uuid.UUID) -> None:
        await arq_pool.enqueue_job("extract_task_memories_job", str(task_id))

    return _enqueue
