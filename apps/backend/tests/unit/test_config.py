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
        rate_limit_hmac_key="prod-unique-hmac-key-at-least-16-chars",
        cookie_secure=True,
        cors_origins=["https://atlas.example.com"],
        email_provider="resend",
        resend_api_key="re_live_123",
    )
    assert valid.app_env == "production"
    assert valid.cookie_domain is None
    assert valid.is_rate_limit_fail_closed() is True


def test_settings_hardening_rejects_weak_secrets_bad_cors_and_invalid_proxy_cidr() -> None:
    strong_jwt = "prod-unique-random-secret-key-at-least-32-bytes-long"
    strong_hmac = "prod-unique-hmac-key-at-least-16-chars"

    # Low-entropy / whitespace JWT secret rejected in prod
    with pytest.raises(ValidationError):
        Settings(
            app_env="production",
            jwt_secret_key="a" * 40,
            rate_limit_hmac_key=strong_hmac,
            cookie_secure=True,
            cors_origins=["https://atlas.example.com"],
        )

    with pytest.raises(ValidationError):
        Settings(
            app_env="production",
            jwt_secret_key=" " * 40,
            rate_limit_hmac_key=strong_hmac,
            cookie_secure=True,
            cors_origins=["https://atlas.example.com"],
        )

    # Disallowed JWT algorithm rejected
    with pytest.raises(ValidationError):
        Settings(app_env="test", jwt_algorithm="none")

    # APP_DEBUG=True, RATE_LIMIT_ENABLED=False, plaintext HTTP CORS rejected in prod
    with pytest.raises(ValidationError):
        Settings(
            app_env="production",
            app_debug=True,
            jwt_secret_key=strong_jwt,
            rate_limit_hmac_key=strong_hmac,
            cookie_secure=True,
            cors_origins=["https://atlas.example.com"],
        )

    with pytest.raises(ValidationError):
        Settings(
            app_env="production",
            rate_limit_enabled=False,
            jwt_secret_key=strong_jwt,
            rate_limit_hmac_key=strong_hmac,
            cookie_secure=True,
            cors_origins=["https://atlas.example.com"],
        )

    with pytest.raises(ValidationError):
        Settings(
            app_env="production",
            jwt_secret_key=strong_jwt,
            rate_limit_hmac_key=strong_hmac,
            cookie_secure=True,
            cors_origins=["http://atlas.example.com"],
        )

    # SameSite=None requires Secure in all environments; wildcard/null CORS rejected
    with pytest.raises(ValidationError):
        Settings(app_env="development", cookie_samesite="none", cookie_secure=False)

    with pytest.raises(ValidationError):
        Settings(app_env="test", cors_origins=["null"])

    with pytest.raises(ValidationError):
        Settings(app_env="test", cors_origins=["https://*"])

    # Partial Google OAuth config rejected
    with pytest.raises(ValidationError):
        Settings(app_env="test", google_client_id="only-id", google_client_secret="")

    # Invalid CIDR rejected
    with pytest.raises(ValidationError):
        Settings(app_env="test", trusted_proxy_ips=["999.999.1.1/32"])

    # COOKIE_DOMAIN unset/blank normalizes to None; rejects URL/port
    assert Settings(app_env="test", COOKIE_DOMAIN="").cookie_domain is None
    with pytest.raises(ValidationError):
        Settings(app_env="test", COOKIE_DOMAIN="https://atlas.example.com")

    # Fallback HMAC key is domain-separated and distinct from raw JWT secret
    fallback_cfg = Settings(app_env="test", jwt_secret_key=strong_jwt, rate_limit_hmac_key="")
    assert fallback_cfg.get_effective_rate_limit_hmac_key() != strong_jwt


def test_extract_request_metadata_respects_trusted_proxy_allowlist() -> None:
    fake_request = SimpleNamespace(
        client=SimpleNamespace(host="198.51.100.25"),
        headers={
            "X-Forwarded-For": "1.2.3.4, 203.0.113.9, 10.0.0.5",
            "User-Agent": "TestAgent/1.0",
        },
        app=SimpleNamespace(state=SimpleNamespace()),
    )

    untrusted_cfg = Settings(app_env="test", trusted_proxy_ips=[])
    meta_untrusted = extract_request_metadata(fake_request, settings=untrusted_cfg)
    assert meta_untrusted.ip_address == "198.51.100.25"

    # Spoofed leftmost XFF hop (1.2.3.4) ignored walking right-to-left past trusted 10.0.0.0/8
    trusted_cfg = Settings(
        app_env="test", trusted_proxy_ips=["198.51.100.25", "10.0.0.0/8"]
    )
    meta_trusted = extract_request_metadata(fake_request, settings=trusted_cfg)
    assert meta_trusted.ip_address == "203.0.113.9"

    # Malformed XFF hop stops safely without accepting arbitrary junk
    malformed_request = SimpleNamespace(
        client=SimpleNamespace(host="10.1.2.3"),
        headers={"X-Forwarded-For": "not-an-ip, 10.1.2.4"},
        app=SimpleNamespace(state=SimpleNamespace()),
    )
    meta_malformed = extract_request_metadata(malformed_request, settings=trusted_cfg)
    assert meta_malformed.ip_address == "10.1.2.4"
