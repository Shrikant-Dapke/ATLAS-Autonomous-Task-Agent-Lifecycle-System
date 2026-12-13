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
