"""HTTP middleware for request correlation, security headers, and structured access logging."""

import re
import time
import uuid

import structlog
from starlette.middleware.base import BaseHTTPMiddleware, RequestResponseEndpoint
from starlette.requests import Request
from starlette.responses import Response

from atlas.core.logging import get_logger

logger = get_logger(__name__)

_REQUEST_ID_RE = re.compile(r"^[A-Za-z0-9._-]{1,64}$")
_NO_STORE_PREFIXES = (
    "/api/v1/auth",
    "/api/v1/users",
    "/api/v1/admin",
    "/api/v1/tools",
    "/api/v1/executions",
    "/api/v1/approvals",
    "/api/v1/devices",
    "/api/v1/workspaces",
    "/api/v1/bridge",
    "/api/v1/tasks",
    "/api/v1/agents",
    "/api/v1/memories",
    "/api/v1/knowledge",
    "/api/v1/conversations",
)


class SecurityHeadersMiddleware(BaseHTTPMiddleware):
    """Applies baseline defensive HTTP security headers and auth no-store caching policy."""

    async def dispatch(
        self, request: Request, call_next: RequestResponseEndpoint
    ) -> Response:
        response = await call_next(request)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
        response.headers.setdefault(
            "Permissions-Policy", "geolocation=(), microphone=(), camera=()"
        )
        if request.url.path.startswith(_NO_STORE_PREFIXES):
            response.headers["Cache-Control"] = "no-store"
            response.headers["Pragma"] = "no-cache"
        return response


class RequestIDMiddleware(BaseHTTPMiddleware):
    """Assigns a validated request ID, binds logging contextvars, and logs request timing."""

    async def dispatch(
        self, request: Request, call_next: RequestResponseEndpoint
    ) -> Response:
        incoming_id = request.headers.get("X-Request-ID")
        candidate = incoming_id.strip() if incoming_id else ""
        request_id = candidate if _REQUEST_ID_RE.fullmatch(candidate) else str(uuid.uuid4())
        request.state.request_id = request_id

        structlog.contextvars.clear_contextvars()
        structlog.contextvars.bind_contextvars(
            request_id=request_id,
            method=request.method,
            path=request.url.path,
        )

        started = time.perf_counter()
        try:
            response = await call_next(request)
        finally:
            duration_ms = round((time.perf_counter() - started) * 1000, 2)
            structlog.contextvars.unbind_contextvars("request_id", "method", "path")

        response.headers["X-Request-ID"] = request_id
        logger.info(
            "http_request_completed",
            request_id=request_id,
            method=request.method,
            path=request.url.path,
            status_code=response.status_code,
            duration_ms=duration_ms,
        )
        return response
