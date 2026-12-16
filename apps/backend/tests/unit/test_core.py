"""Unit tests for core error envelope, logging redaction, and request ID middleware."""

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from atlas.core.errors import ConflictError, register_exception_handlers
from atlas.core.logging import redact_sensitive_fields
from atlas.core.middleware import RequestIDMiddleware


def test_redact_sensitive_fields_nested() -> None:
    event = {
        "event": "auth_attempt",
        "password": "my-secret-password",
        "nested": {
            "refresh_token": "tok-123",
            "api_key": "secret-key",
            "safe_field": "visible",
        },
        "items": [{"token_hash": "abc"}, {"user": "alice"}],
    }
    redacted = redact_sensitive_fields(None, "info", event)
    assert redacted["password"] == "[REDACTED]"
    assert redacted["nested"]["refresh_token"] == "[REDACTED]"
    assert redacted["nested"]["api_key"] == "[REDACTED]"
    assert redacted["nested"]["safe_field"] == "visible"
    assert redacted["items"][0]["token_hash"] == "[REDACTED]"
    assert redacted["items"][1]["user"] == "alice"


@pytest.mark.asyncio
async def test_standard_error_envelope_and_request_id() -> None:
    app = FastAPI()
    app.add_middleware(RequestIDMiddleware)
    register_exception_handlers(app)

    @app.get("/conflict")
    async def raise_conflict() -> None:
        raise ConflictError(
            message="Duplicate email",
            code="EMAIL_EXISTS",
            details={"field": "email"},
        )

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        res = await client.get("/conflict", headers={"X-Request-ID": "req-custom-123"})
        assert res.status_code == 409
        assert res.headers["X-Request-ID"] == "req-custom-123"
        body = res.json()
        assert body == {
            "error": {
                "code": "EMAIL_EXISTS",
                "message": "Duplicate email",
                "request_id": "req-custom-123",
                "details": {"field": "email"},
            }
        }

        not_found = await client.get("/missing-route")
        assert not_found.status_code == 404
        nf_body = not_found.json()
        assert nf_body["error"]["code"] == "NOT_FOUND"
        assert nf_body["error"]["request_id"] == not_found.headers["X-Request-ID"]


@pytest.mark.asyncio
async def test_cors_explicit_allowlist_and_redis_socket_timeouts() -> None:
    from atlas.core.config import Settings
    from atlas.db.redis import close_redis, init_redis
    from atlas.main import create_app

    cfg = Settings(
        app_env="test",
        rate_limit_enabled=False,
        cors_origins=["http://localhost:3000"],
    )
    app = create_app(cfg)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # Allowed header succeeds preflight
        ok_preflight = await client.options(
            "/api/v1/auth/login",
            headers={
                "Origin": "http://localhost:3000",
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "Authorization, Content-Type, X-CSRF-Token",
            },
        )
        assert ok_preflight.status_code == 200
        allowed = {
            h.strip().lower()
            for h in ok_preflight.headers.get("access-control-allow-headers", "").split(",")
            if h.strip()
        }
        assert {"authorization", "content-type", "x-csrf-token", "x-request-id"}.issubset(allowed)
        assert "x-atlas-desktop-client" not in allowed
        assert "*" not in allowed

        # Disallowed desktop transport header is rejected on browser preflight
        blocked_preflight = await client.options(
            "/api/v1/auth/login",
            headers={
                "Origin": "http://localhost:3000",
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "X-ATLAS-Desktop-Client",
            },
        )
        assert blocked_preflight.status_code == 400

    redis_client = init_redis("redis://localhost:6379/15")
    try:
        pool_kwargs = redis_client.connection_pool.connection_kwargs
        assert pool_kwargs.get("socket_connect_timeout") == 2.0
        assert pool_kwargs.get("socket_timeout") == 2.0
    finally:
        await close_redis()


@pytest.mark.asyncio
async def test_request_id_sanitization_security_headers_and_ready_redaction() -> None:
    from atlas.core.config import Settings
    from atlas.main import create_app

    cfg = Settings(
        app_env="production",
        app_debug=False,
        jwt_secret_key="prod-secret-key-with-high-entropy-0123456789abcdef",
        rate_limit_enabled=True,
        rate_limit_hmac_key="prod-hmac-secret-key-with-entropy-0123456789",
        execution_input_encryption_key="prod-unique-exec-enc-key-at-least-32-bytes-long",
        cookie_secure=True,
        cors_origins=["https://app.atlas.example.com"],
        frontend_url="https://app.atlas.example.com",
        email_provider="mock",
    )
    app = create_app(cfg)
    app.state.settings = cfg

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # Malicious/oversized X-Request-ID is replaced by a fresh UUID
        bad_id = "bad\r\nid-" + ("x" * 100)
        res = await client.get("/api/v1/health", headers={"X-Request-ID": bad_id})
        assert res.status_code == 200
        assert res.headers["X-Request-ID"] != bad_id
        assert res.headers["X-Content-Type-Options"] == "nosniff"
        assert res.headers["X-Frame-Options"] == "DENY"
        assert res.headers["Referrer-Policy"] == "strict-origin-when-cross-origin"
        assert "Cache-Control" not in res.headers

        # Auth/user endpoints enforce Cache-Control: no-store and Pragma: no-cache
        auth_res = await client.get("/api/v1/auth/me")
        assert auth_res.status_code == 401
        assert auth_res.headers["Cache-Control"] == "no-store"
        assert auth_res.headers["Pragma"] == "no-cache"

        # /ready in production sanitizes underlying DB/Redis error details even when
        # failing engines/clients raise exceptions containing internal hostnames/secrets.
        class _FailingEngine:
            def connect(self) -> None:
                raise RuntimeError(
                    "postgresql://atlas:supersecret@db.internal:5433/atlas refused"
                )

        class _FailingRedis:
            async def ping(self) -> bool:
                raise RuntimeError("redis://:redissecret@redis.internal:6379 timeout")

        app.state.db_engine = _FailingEngine()
        app.state.redis = _FailingRedis()
        ready_res = await client.get("/api/v1/ready")
        assert ready_res.status_code == 503
        ready_body = ready_res.json()
        assert ready_body["components"]["database"] == {"status": "error", "detail": "unavailable"}
        assert ready_body["components"]["redis"] == {"status": "error", "detail": "unavailable"}
        assert "supersecret" not in ready_res.text
        assert "redissecret" not in ready_res.text
        assert "db.internal" not in ready_res.text
        assert "redis.internal" not in ready_res.text

    # Expanded log redaction keys
    redacted = redact_sensitive_fields(
        None,
        "info",
        {
            "oauth_state": "secret-state",
            "atlas_refresh_token": "tok",
            "rate_limit_hmac_key": "hmac-secret",
            "x-atlas-desktop-client": "electron-ipc",
        },
    )
    assert redacted["oauth_state"] == "[REDACTED]"
    assert redacted["atlas_refresh_token"] == "[REDACTED]"
    assert redacted["rate_limit_hmac_key"] == "[REDACTED]"
    assert redacted["x-atlas-desktop-client"] == "[REDACTED]"


@pytest.mark.asyncio
async def test_m3_error_subclasses_no_store_prefixes_and_sensitive_keys() -> None:
    from atlas.core.errors import (
        BridgeUnavailableError,
        ExecutionTimeoutError,
        PolicyDeniedError,
        SandboxUnavailableError,
        ToolProviderUnavailableError,
    )
    from atlas.core.middleware import SecurityHeadersMiddleware

    app = FastAPI()
    app.add_middleware(SecurityHeadersMiddleware)
    app.add_middleware(RequestIDMiddleware)
    register_exception_handlers(app)

    @app.get("/api/v1/executions/denied")
    async def denied_route() -> None:
        raise PolicyDeniedError(message="Blocked", details={"risk": "critical"})

    @app.get("/api/v1/approvals/timeout")
    async def timeout_route() -> None:
        raise ExecutionTimeoutError()

    @app.get("/api/v1/bridge/offline")
    async def offline_route() -> None:
        raise BridgeUnavailableError()

    @app.get("/api/v1/tools/sandbox-down")
    async def sandbox_route() -> None:
        raise SandboxUnavailableError()

    @app.get("/api/v1/tools/provider-down")
    async def provider_route() -> None:
        raise ToolProviderUnavailableError()

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        for path, expected_status, expected_code in (
            ("/api/v1/executions/denied", 403, "POLICY_DENIED"),
            ("/api/v1/approvals/timeout", 504, "EXECUTION_TIMEOUT"),
            ("/api/v1/bridge/offline", 503, "LOCAL_DEVICE_OFFLINE"),
            ("/api/v1/tools/sandbox-down", 503, "SANDBOX_UNAVAILABLE"),
            ("/api/v1/tools/provider-down", 503, "TOOL_PROVIDER_UNAVAILABLE"),
        ):
            res = await client.get(path)
            assert res.status_code == expected_status
            assert res.json()["error"]["code"] == expected_code
            assert res.headers["Cache-Control"] == "no-store"
            assert res.headers["Pragma"] == "no-cache"

    redacted = redact_sensitive_fields(
        None,
        "info",
        {
            "bridge_ticket": "t1",
            "device_private_key": "pk",
            "input_ciphertext": "blob",
            "web_search_api_key": "k",
        },
    )
    assert all(v == "[REDACTED]" for v in redacted.values())
