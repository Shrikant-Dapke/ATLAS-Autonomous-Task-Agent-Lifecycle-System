"""Single-use hashed Redis tickets, strict Origin validation, and connection registry."""

from __future__ import annotations

import asyncio
import json
import uuid
from collections.abc import Sequence
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any
from urllib.parse import urlsplit

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from atlas.auth.security import as_utc, generate_opaque_token, hash_token
from atlas.core.config import Settings
from atlas.core.errors import (
    AuthenticationError,
    AuthorizationError,
    NotFoundError,
    ServiceUnavailableError,
)
from atlas.core.logging import get_logger
from atlas.realtime.schemas import ConsumedRealtimeTicket, RealtimeTicketResponse
from atlas.tasks.models import Task

if TYPE_CHECKING:
    from atlas.api.deps import AuthContext

logger = get_logger(__name__)

REALTIME_TICKET_PREFIX = "realtime:ticket:"
_REALTIME_UNAVAILABLE_MSG = "Realtime service is temporarily unavailable."


def normalize_origin(raw: str, *, allow_trailing_slash: bool = False) -> str | None:
    """Normalize an exact `scheme://host[:port]` origin or return None if invalid."""
    if not isinstance(raw, str) or not raw:
        return None
    if allow_trailing_slash:
        value = raw.strip()
        if not value:
            return None
    else:
        if raw != raw.strip() or raw.endswith("/"):
            return None
        value = raw

    if value.lower() == "null" or "*" in value:
        return None

    parsed = urlsplit(value)
    scheme = parsed.scheme.lower()
    if scheme not in ("http", "https"):
        return None
    if parsed.username is not None or parsed.password is not None:
        return None
    if parsed.query or parsed.fragment:
        return None
    if allow_trailing_slash:
        if parsed.path not in ("", "/"):
            return None
    else:
        if parsed.path != "":
            return None

    hostname = parsed.hostname
    if not hostname:
        return None
    try:
        port = parsed.port
    except ValueError:
        return None

    host = hostname.lower()
    if ":" in host and not host.startswith("["):
        host = f"[{host}]"

    if port is None or (scheme == "http" and port == 80) or (scheme == "https" and port == 443):
        return f"{scheme}://{host}"
    return f"{scheme}://{host}:{port}"


def is_origin_allowed(
    raw_headers: Sequence[tuple[bytes, bytes]],
    allowed_origins: Sequence[str],
) -> bool:
    """Require exactly one valid `Origin` header matching the normalized allowlist."""
    origin_values: list[bytes] = [
        value for name, value in raw_headers if name.lower() == b"origin"
    ]
    if len(origin_values) != 1:
        return False

    try:
        decoded = origin_values[0].decode("latin-1")
    except UnicodeDecodeError:
        return False

    normalized_incoming = normalize_origin(decoded, allow_trailing_slash=False)
    if normalized_incoming is None:
        return False

    normalized_allowlist: set[str] = set()
    for entry in allowed_origins:
        norm = normalize_origin(entry, allow_trailing_slash=True)
        if norm is not None:
            normalized_allowlist.add(norm)

    return normalized_incoming in normalized_allowlist


class RealtimeTicketService:
    """Manages short-lived, single-use, SHA-256-hashed Redis tickets for WS task streams."""

    @staticmethod
    async def issue_ticket(
        db: AsyncSession,
        *,
        redis: Any | None,
        auth: AuthContext,
        task_id: uuid.UUID,
        settings: Settings,
    ) -> RealtimeTicketResponse:
        now = datetime.now(UTC)
        session = auth.session
        sess_exp = as_utc(session.expires_at) if session is not None else None
        if (
            session is None
            or session.revoked_at is not None
            or sess_exp is None
            or sess_exp <= now
        ):
            raise AuthenticationError(
                message="An active authenticated session is required for realtime streaming.",
                code="SESSION_REQUIRED",
            )
        if not auth.user.is_active or auth.user.account_status != "active":
            raise AuthenticationError(
                message="Account is not active.",
                code="ACCOUNT_INACTIVE",
            )

        task = await db.scalar(sa.select(Task).where(Task.id == task_id))
        if task is None:
            raise NotFoundError(message="Task not found.", code="TASK_NOT_FOUND")
        if task.user_id != auth.user.id:
            raise AuthorizationError(
                message="Access denied to requested task.",
                code="RESOURCE_ACCESS_DENIED",
            )

        if redis is None:
            raise ServiceUnavailableError(
                message=_REALTIME_UNAVAILABLE_MSG,
                code="SERVICE_UNAVAILABLE",
            )

        max_valid_until = min(
            now + timedelta(seconds=settings.realtime_max_connection_seconds),
            now + timedelta(minutes=settings.jwt_access_token_expire_minutes),
            sess_exp,
        )
        if max_valid_until <= now:
            raise AuthenticationError(
                message="Session has expired.",
                code="SESSION_EXPIRED",
            )

        expires_at = now + timedelta(seconds=settings.realtime_ticket_ttl_seconds)
        raw_ticket = generate_opaque_token(32)
        ticket_hash = hash_token(raw_ticket)
        payload = {
            "user_id": str(auth.user.id),
            "session_id": str(session.id),
            "task_id": str(task.id),
            "issued_at": now.isoformat(),
            "max_valid_until": max_valid_until.isoformat(),
        }
        try:
            await redis.set(
                f"{REALTIME_TICKET_PREFIX}{ticket_hash}",
                json.dumps(payload),
                ex=settings.realtime_ticket_ttl_seconds,
            )
        except Exception as exc:
            logger.warning(
                "realtime_ticket_store_failed",
                task_id=str(task.id),
                error_type=type(exc).__name__,
            )
            raise ServiceUnavailableError(
                message=_REALTIME_UNAVAILABLE_MSG,
                code="SERVICE_UNAVAILABLE",
            ) from exc

        return RealtimeTicketResponse(
            ticket=raw_ticket,
            expires_at=expires_at,
            task_id=task.id,
            ws_path=f"/api/v1/ws/tasks/{task.id}",
        )

    @staticmethod
    async def consume_ticket(
        redis: Any | None,
        raw_ticket: str,
    ) -> ConsumedRealtimeTicket | None:
        if redis is None:
            raise ServiceUnavailableError(
                message=_REALTIME_UNAVAILABLE_MSG,
                code="SERVICE_UNAVAILABLE",
            )

        cleaned = raw_ticket.strip()
        if not cleaned:
            return None

        ticket_hash = hash_token(cleaned)
        key = f"{REALTIME_TICKET_PREFIX}{ticket_hash}"
        try:
            raw_value = await redis.getdel(key)
        except Exception as exc:
            logger.warning(
                "realtime_ticket_consume_failed",
                error_type=type(exc).__name__,
            )
            raise ServiceUnavailableError(
                message=_REALTIME_UNAVAILABLE_MSG,
                code="SERVICE_UNAVAILABLE",
            ) from exc

        if not raw_value:
            return None

        try:
            decoded = raw_value.decode("utf-8") if isinstance(raw_value, bytes) else str(raw_value)
            data = json.loads(decoded)
            if not isinstance(data, dict):
                return None
            issued_at = as_utc(datetime.fromisoformat(str(data["issued_at"])))
            max_valid_until = as_utc(datetime.fromisoformat(str(data["max_valid_until"])))
            if issued_at is None or max_valid_until is None:
                return None
            return ConsumedRealtimeTicket(
                user_id=uuid.UUID(str(data["user_id"])),
                session_id=uuid.UUID(str(data["session_id"])),
                task_id=uuid.UUID(str(data["task_id"])),
                issued_at=issued_at,
                max_valid_until=max_valid_until,
                ticket_hash=ticket_hash,
            )
        except (ValueError, KeyError, TypeError):
            logger.warning("realtime_ticket_payload_invalid")
            return None


class RealtimeConnectionRegistry:
    """Process-local async-safe tracker enforcing per-user concurrent WS limits."""

    def __init__(self) -> None:
        self._lock = asyncio.Lock()
        self._active: dict[uuid.UUID, set[str]] = {}

    async def try_acquire(
        self,
        user_id: uuid.UUID,
        conn_id: str,
        max_connections: int,
    ) -> bool:
        async with self._lock:
            current = self._active.get(user_id)
            if current is None:
                current = set()
                self._active[user_id] = current
            if len(current) >= max_connections:
                return False
            current.add(conn_id)
            return True

    async def release(self, user_id: uuid.UUID, conn_id: str) -> None:
        async with self._lock:
            current = self._active.get(user_id)
            if current is None:
                return
            current.discard(conn_id)
            if not current:
                del self._active[user_id]

    async def active_count(self, user_id: uuid.UUID) -> int:
        async with self._lock:
            current = self._active.get(user_id)
            return len(current) if current is not None else 0
