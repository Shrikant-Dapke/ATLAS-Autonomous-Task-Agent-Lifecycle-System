"""Unit tests for Settings production security guards and trusted proxy IP extraction."""

from types import SimpleNamespace

import pytest
from pydantic import ValidationError

from atlas.api.deps import extract_request_metadata
from atlas.core.config import Settings


def test_production_settings_rejects_default_or_insecure_values() -> None:
    # Default JWT secret rejected
    with pytest.raises(ValidationError):
        Settings(app_env="production", cookie_secure=True)

    # Placeholder secret rejected
    with pytest.raises(ValidationError):
        Settings(
            app_env="staging",
            jwt_secret_key="change-this-to-a-long-random-secret-at-least-32-chars",
            cookie_secure=True,
        )

    # Insecure cookie rejected
    with pytest.raises(ValidationError):
        Settings(
            app_env="production",
            jwt_secret_key="prod-unique-random-secret-key-at-least-32-bytes-long",
            cookie_secure=False,
        )

    # Wildcard CORS rejected
    with pytest.raises(ValidationError):
        Settings(
            app_env="production",
            jwt_secret_key="prod-unique-random-secret-key-at-least-32-bytes-long",
            cookie_secure=True,
            cors_origins=["*"],
        )

    # Resend without API key rejected
    with pytest.raises(ValidationError):
        Settings(
            app_env="production",
            jwt_secret_key="prod-unique-random-secret-key-at-least-32-bytes-long",
            cookie_secure=True,
            email_provider="resend",
            resend_api_key="",
        )

    # Valid production config succeeds
    valid = Settings(
        app_env="production",
        jwt_secret_key="prod-unique-random-secret-key-at-least-32-bytes-long",
        cookie_secure=True,
        cors_origins=["https://atlas.example.com"],
        email_provider="resend",
        resend_api_key="re_live_123",
    )
    assert valid.app_env == "production"


def test_extract_request_metadata_respects_trusted_proxy_allowlist() -> None:
    fake_request = SimpleNamespace(
        client=SimpleNamespace(host="198.51.100.25"),
        headers={"X-Forwarded-For": "203.0.113.9, 10.0.0.1", "User-Agent": "TestAgent/1.0"},
        app=SimpleNamespace(state=SimpleNamespace()),
    )

    untrusted_cfg = Settings(app_env="test", trusted_proxy_ips=[])
    meta_untrusted = extract_request_metadata(fake_request, settings=untrusted_cfg)
    assert meta_untrusted.ip_address == "198.51.100.25"

    trusted_cfg = Settings(app_env="test", trusted_proxy_ips=["198.51.100.25"])
    meta_trusted = extract_request_metadata(fake_request, settings=trusted_cfg)
    assert meta_trusted.ip_address == "203.0.113.9"
