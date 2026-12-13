"""Unit tests for Argon2id, JWT tokens, PKCE, cookies, desktop transport, and password policy."""

import base64
import hashlib
import uuid
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace

import jwt
import pytest
from fastapi import Response
from starlette.datastructures import Headers

from atlas.auth.security import (
    DESKTOP_TRANSPORT_HEADER,
    DESKTOP_TRANSPORT_VALUE,
    clear_auth_cookies,
    clear_oauth_state_cookie,
    create_access_token,
    decode_access_token,
    enforce_desktop_transport,
    generate_pkce_pair,
    hash_password,
    hash_token,
    set_auth_cookies,
    set_oauth_state_cookie,
    validate_password_strength,
    verify_password,
)
from atlas.core.config import Settings
from atlas.core.errors import AuthenticationError, AuthorizationError, ValidationError


def test_argon2id_hashing_and_verification() -> None:
    hashed = hash_password("StrongPass123!")
    assert hashed.startswith("$argon2id$")
    assert verify_password("StrongPass123!", hashed) is True
    assert verify_password("WrongPass123!", hashed) is False
    assert verify_password("StrongPass123!", None) is False


def test_password_strength_validation() -> None:
    validate_password_strength("ValidPass123")
    with pytest.raises(ValidationError):
        validate_password_strength("short1")
    with pytest.raises(ValidationError):
        validate_password_strength("NoDigitsHereAtAll")
    with pytest.raises(ValidationError):
        validate_password_strength("123456789012")


def test_jwt_create_decode_and_reject_tampered_or_expired() -> None:
    settings = Settings(jwt_secret_key="unit-test-secret-key-at-least-32-bytes")
    user_id = uuid.uuid4()
    session_id = uuid.uuid4()

    token, expires_in = create_access_token(user_id, session_id, settings)
    assert expires_in == settings.jwt_access_token_expire_minutes * 60

    claims = decode_access_token(token, settings)
    assert claims.user_id == user_id
    assert claims.session_id == session_id

    other_settings = Settings(jwt_secret_key="different-secret-key-at-least-32-bytes")
    with pytest.raises(AuthenticationError) as exc_info:
        decode_access_token(token, other_settings)
    assert exc_info.value.code == "INVALID_TOKEN"

    expired_payload = {
        "sub": str(user_id),
        "sid": str(session_id),
        "jti": str(uuid.uuid4()),
        "type": "access",
        "iat": int((datetime.now(UTC) - timedelta(minutes=20)).timestamp()),
        "exp": int((datetime.now(UTC) - timedelta(minutes=5)).timestamp()),
    }
    expired_token = jwt.encode(expired_payload, settings.jwt_secret_key, algorithm="HS256")
    with pytest.raises(AuthenticationError) as expired_exc:
        decode_access_token(expired_token, settings)
    assert expired_exc.value.code == "TOKEN_EXPIRED"


def test_pkce_s256_and_token_hash() -> None:
    verifier, challenge = generate_pkce_pair()
    expected = (
        base64.urlsafe_b64encode(hashlib.sha256(verifier.encode("ascii")).digest())
        .rstrip(b"=")
        .decode("ascii")
    )
    assert challenge == expected
    assert hash_token("abc") != "abc"
    assert len(hash_token("abc")) == 64


def test_cookie_helpers_host_only_default_and_domain_override() -> None:
    default_cfg = Settings(app_env="test", cookie_secure=False, cookie_samesite="lax")
    resp = Response()
    set_auth_cookies(resp, "refresh-secret", default_cfg)
    set_headers = resp.headers.getlist("set-cookie")
    assert len(set_headers) == 2
    assert all("domain=" not in h.lower() for h in set_headers)
    assert "httponly" in set_headers[0].lower()

    clear_resp = Response()
    clear_auth_cookies(clear_resp, default_cfg)
    clear_headers = clear_resp.headers.getlist("set-cookie")
    assert len(clear_headers) == 2
    assert all("max-age=0" in h.lower() for h in clear_headers)
    assert all("samesite=lax" in h.lower() for h in clear_headers)

    domain_cfg = Settings(
        app_env="test",
        cookie_secure=True,
        cookie_samesite="none",
        COOKIE_DOMAIN="atlas.example.com",
    )
    oauth_resp = Response()
    set_oauth_state_cookie(oauth_resp, "binding-123", domain_cfg)
    oauth_set = oauth_resp.headers.get("set-cookie", "").lower()
    assert "domain=atlas.example.com" in oauth_set
    assert "httponly" in oauth_set
    assert "secure" in oauth_set

    oauth_clear = Response()
    clear_oauth_state_cookie(oauth_clear, domain_cfg)
    oauth_clr = oauth_clear.headers.get("set-cookie", "").lower()
    assert "max-age=0" in oauth_clr
    assert "domain=atlas.example.com" in oauth_clr


def test_enforce_desktop_transport_rejects_browser_headers_and_missing_header() -> None:
    valid_req = SimpleNamespace(
        headers=Headers({DESKTOP_TRANSPORT_HEADER: DESKTOP_TRANSPORT_VALUE})
    )
    enforce_desktop_transport(valid_req)  # type: ignore[arg-type]

    for browser_header in ("Origin", "Sec-Fetch-Site", "Sec-Fetch-Mode", "Cookie"):
        bad_req = SimpleNamespace(
            headers=Headers(
                {
                    DESKTOP_TRANSPORT_HEADER: DESKTOP_TRANSPORT_VALUE,
                    browser_header: "https://app.example.com",
                }
            )
        )
        with pytest.raises(AuthorizationError) as exc_info:
            enforce_desktop_transport(bad_req)  # type: ignore[arg-type]
        assert exc_info.value.code == "DESKTOP_BROWSER_ORIGIN_FORBIDDEN"

    # Also verify case-insensitive dict handling
    dict_bad_req = SimpleNamespace(
        headers={
            DESKTOP_TRANSPORT_HEADER: DESKTOP_TRANSPORT_VALUE,
            "ORIGIN": "https://app.example.com",
        }
    )
    with pytest.raises(AuthorizationError) as dict_exc:
        enforce_desktop_transport(dict_bad_req)  # type: ignore[arg-type]
    assert dict_exc.value.code == "DESKTOP_BROWSER_ORIGIN_FORBIDDEN"

    missing_hdr = SimpleNamespace(headers=Headers({}))
    with pytest.raises(AuthorizationError) as missing_exc:
        enforce_desktop_transport(missing_hdr)  # type: ignore[arg-type]
    assert missing_exc.value.code == "DESKTOP_TRANSPORT_REQUIRED"
