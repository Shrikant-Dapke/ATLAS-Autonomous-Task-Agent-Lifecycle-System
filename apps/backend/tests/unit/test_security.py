"""Unit tests for Argon2id, JWT tokens, PKCE, and password policy."""

import base64
import hashlib
import uuid
from datetime import UTC, datetime, timedelta

import jwt
import pytest

from atlas.auth.security import (
    create_access_token,
    decode_access_token,
    generate_pkce_pair,
    hash_password,
    hash_token,
    validate_password_strength,
    verify_password,
)
from atlas.core.config import Settings
from atlas.core.errors import AuthenticationError, ValidationError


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
