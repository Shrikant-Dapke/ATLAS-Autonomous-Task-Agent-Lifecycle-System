"""M5 Realtime Task Event Stream ticket issuance and WebSocket endpoints."""

from __future__ import annotations

import asyncio
import contextlib
import ipaddress
import json
import uuid
from datetime import UTC, datetime
from typing import Any

import anyio
from fastapi import APIRouter, Depends, Request, WebSocket, WebSocketDisconnect, status
from pydantic import ValidationError as PydanticValidationError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from atlas.api.deps import AuthContext, _is_ip_in_networks, get_app_settings
from atlas.auth.security import hmac_identifier
from atlas.core.config import Settings, get_settings
from atlas.core.errors import ServiceUnavailableError
from atlas.core.rate_limit import RateLimiter
from atlas.db.redis import get_redis_client
from atlas.db.session import get_db_session, get_session_factory
from atlas.rbac.dependencies import require_permissions
from atlas.rbac.permissions import PermissionCode
from atlas.realtime.relay import (
    MAX_REALTIME_FRAME_BYTES,
    run_task_event_relay,
    validate_session_and_drain_events,
)
from atlas.realtime.schemas import (
    RealtimeTicketRequest,
    RealtimeTicketResponse,
    TaskStreamAuthFrame,
)
from atlas.realtime.tickets import (
    RealtimeConnectionRegistry,
    RealtimeTicketService,
    is_origin_allowed,
)

router = APIRouter(tags=["realtime"])

_UNSET = object()


def _resolve_redis(app_state: Any) -> Any | None:
    """Resolve app-scoped Redis client while honoring explicit `app.state.redis = None`."""
    value = getattr(app_state, "redis", _UNSET)
    if value is _UNSET:
        return get_redis_client()
    return value


def _get_realtime_registry(app_state: Any) -> RealtimeConnectionRegistry:
    registry = getattr(app_state, "realtime_registry", None)
    if registry is None:
        registry = RealtimeConnectionRegistry()
        app_state.realtime_registry = registry
    return registry


def _is_secure_ws_transport(websocket: WebSocket, settings: Settings) -> bool:
    """Require `wss://` or trusted-proxy `X-Forwarded-Proto: https|wss`."""
    if websocket.url.scheme == "wss":
        return True
    peer_host = websocket.client.host if websocket.client else None
    if not peer_host:
        return False
    try:
        peer_ip = ipaddress.ip_address(peer_host.strip())
    except ValueError:
        return False
    trusted = settings.get_trusted_proxy_networks()
    if not trusted or not _is_ip_in_networks(peer_ip, trusted):
        return False

    proto_headers = [
        value.decode("latin-1")
        for name, value in websocket.scope.get("headers", [])
        if name.lower() == b"x-forwarded-proto"
    ]
    if not proto_headers:
        return False
    # Rightmost hop is appended by the nearest trusted proxy.
    hops = [h.strip().lower() for line in proto_headers for h in line.split(",") if h.strip()]
    return bool(hops) and hops[-1] in ("https", "wss")


async def _send_error_and_close(
    websocket: WebSocket,
    *,
    close_code: int,
    reason: str,
    error_code: str,
    message: str,
) -> None:
    with contextlib.suppress(WebSocketDisconnect, RuntimeError):
        await websocket.send_text(
            json.dumps({"type": "error", "code": error_code, "message": message})
        )
    with contextlib.suppress(WebSocketDisconnect, RuntimeError):
        await websocket.close(code=close_code, reason=reason)


@router.post(
    "/realtime/tickets",
    response_model=RealtimeTicketResponse,
    status_code=status.HTTP_201_CREATED,
)
async def issue_realtime_ticket(
    payload: RealtimeTicketRequest,
    request: Request,
    auth: AuthContext = Depends(require_permissions(PermissionCode.TASKS_READ_OWN)),
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
) -> RealtimeTicketResponse:
    """Issue a short-lived, single-use, owner-bound ticket for `WS /ws/tasks/{task_id}`."""
    redis = _resolve_redis(request.app.state)
    if redis is None:
        raise ServiceUnavailableError(
            message="Realtime service is temporarily unavailable.",
            code="SERVICE_UNAVAILABLE",
        )

    user_key = hmac_identifier(str(auth.user.id), settings.get_effective_rate_limit_hmac_key())
    limiter = RateLimiter(
        redis=redis,
        enabled=settings.rate_limit_enabled,
        fail_closed=True,
    )
    await limiter.check(
        f"realtime-ticket:{user_key}",
        limit=settings.realtime_ticket_rate_limit_per_minute,
        window_seconds=60,
    )

    return await RealtimeTicketService.issue_ticket(
        db,
        redis=redis,
        auth=auth,
        task_id=payload.task_id,
        settings=settings,
    )


@router.websocket("/ws/tasks/{task_id}")
async def task_events_ws(websocket: WebSocket, task_id: uuid.UUID) -> None:
    """Stream committed `TaskEvent` rows for a single owner-scoped task."""
    app = websocket.app
    settings: Settings = getattr(app.state, "settings", None) or get_settings()

    if settings.is_realtime_wss_required() and not _is_secure_ws_transport(websocket, settings):
        await websocket.close(code=4403, reason="wss_required")
        return

    if not is_origin_allowed(
        websocket.scope.get("headers", []),
        settings.get_realtime_allowed_origins(),
    ):
        await websocket.close(code=4003, reason="origin_not_allowed")
        return

    redis = _resolve_redis(app.state)
    session_factory: async_sessionmaker[AsyncSession] = (
        getattr(app.state, "session_factory", None) or get_session_factory()
    )
    registry = _get_realtime_registry(app.state)

    await websocket.accept()

    try:
        message = await asyncio.wait_for(
            websocket.receive(),
            timeout=float(settings.realtime_handshake_timeout_seconds),
        )
    except TimeoutError:
        await _send_error_and_close(
            websocket,
            close_code=4401,
            reason="auth_timeout",
            error_code="AUTH_TIMEOUT",
            message="Authentication handshake timed out.",
        )
        return
    except (WebSocketDisconnect, RuntimeError):
        return

    if message.get("type") == "websocket.disconnect":
        return

    raw_text = message.get("text")
    if message.get("bytes") is not None or raw_text is None:
        await _send_error_and_close(
            websocket,
            close_code=4400,
            reason="protocol_error",
            error_code="PROTOCOL_ERROR",
            message="First frame must be a UTF-8 JSON auth frame.",
        )
        return

    if len(raw_text.encode("utf-8")) > MAX_REALTIME_FRAME_BYTES:
        await _send_error_and_close(
            websocket,
            close_code=4400,
            reason="frame_too_large",
            error_code="FRAME_TOO_LARGE",
            message="Frame exceeds maximum allowed size.",
        )
        return

    try:
        auth_frame = TaskStreamAuthFrame.model_validate_json(raw_text)
    except (PydanticValidationError, ValueError):
        await _send_error_and_close(
            websocket,
            close_code=4400,
            reason="protocol_error",
            error_code="PROTOCOL_ERROR",
            message="Invalid auth frame.",
        )
        return

    try:
        consumed = await RealtimeTicketService.consume_ticket(redis, auth_frame.ticket)
    except ServiceUnavailableError:
        await _send_error_and_close(
            websocket,
            close_code=1011,
            reason="realtime_unavailable",
            error_code="SERVICE_UNAVAILABLE",
            message="Realtime service is temporarily unavailable.",
        )
        return

    if consumed is None:
        await _send_error_and_close(
            websocket,
            close_code=4401,
            reason="invalid_or_expired_ticket",
            error_code="INVALID_TICKET",
            message="Ticket is invalid, expired, or already used.",
        )
        return

    if consumed.task_id != task_id:
        await _send_error_and_close(
            websocket,
            close_code=4403,
            reason="forbidden",
            error_code="FORBIDDEN",
            message="Ticket is not valid for the requested task.",
        )
        return

    if consumed.max_valid_until <= datetime.now(UTC):
        with contextlib.suppress(WebSocketDisconnect, RuntimeError):
            await websocket.send_text(
                json.dumps({"type": "reauth_required", "reason": "max_lifetime_reached"})
            )
        with contextlib.suppress(WebSocketDisconnect, RuntimeError):
            await websocket.close(code=4000, reason="max_lifetime_reached")
        return

    # Short-lived pre-slot auth/ownership check (uniform 4403 prevents existence oracle).
    check = await validate_session_and_drain_events(
        session_factory,
        user_id=consumed.user_id,
        session_id=consumed.session_id,
        task_id=task_id,
        after_sequence=auth_frame.after_sequence,
        drain_events=False,
    )
    if not check.auth_ok:
        await _send_error_and_close(
            websocket,
            close_code=4401,
            reason="session_invalid",
            error_code="SESSION_INVALID",
            message="Session is no longer valid.",
        )
        return
    if not check.access_ok:
        await _send_error_and_close(
            websocket,
            close_code=4403,
            reason="forbidden",
            error_code="FORBIDDEN",
            message="Access denied to requested task.",
        )
        return

    conn_id = uuid.uuid4().hex
    acquired = await registry.try_acquire(
        consumed.user_id,
        conn_id,
        settings.realtime_max_connections_per_user,
    )
    if not acquired:
        await _send_error_and_close(
            websocket,
            close_code=4429,
            reason="connection_limit_exceeded",
            error_code="CONNECTION_LIMIT_EXCEEDED",
            message="Maximum concurrent task streams reached.",
        )
        return

    try:
        await run_task_event_relay(
            websocket,
            session_factory=session_factory,
            redis=redis,
            settings=settings,
            ticket=consumed,
            after_sequence=auth_frame.after_sequence,
        )
    finally:
        with anyio.CancelScope(shield=True):
            await registry.release(consumed.user_id, conn_id)
