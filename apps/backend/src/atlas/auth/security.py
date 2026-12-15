"""Cryptographic primitives, password hashing, JWTs, PKCE, and CSRF/cookie helpers."""

import base64
import contextlib
import hashlib
import hmac
import secrets
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerifyMismatchError
from fastapi import Request, Response

from atlas.core.config import Settings
from atlas.core.errors import AuthenticationError, AuthorizationError, ValidationError

_password_hasher = PasswordHasher(
    time_cost=3,
    memory_cost=65536,
    parallelism=4,
    hash_len=32,
    salt_len=16,
)
_DUMMY_ARGON2_HASH = _password_hasher.hash("atlas-constant-time-dummy-password-999")


def as_utc(dt: datetime | None) -> datetime | None:
    """Normalize naive datetimes (e.g. from SQLite) to UTC-aware datetimes."""
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=UTC)
    return dt.astimezone(UTC)


def normalize_email(email: str) -> str:
    """Normalize an email address for case-insensitive lookup."""
    return email.strip().lower()


def validate_password_strength(password: str) -> None:
    """Enforce baseline password complexity policy."""
    if len(password) < 10 or len(password) > 128:
        raise ValidationError(
            message="Password must be between 10 and 128 characters long.",
            code="WEAK_PASSWORD",
            details={"min_length": 10, "max_length": 128},
        )
    has_letter = any(ch.isalpha() for ch in password)
    has_digit = any(ch.isdigit() for ch in password)
    if not (has_letter and has_digit):
        raise ValidationError(
            message="Password must include at least one letter and one number.",
            code="WEAK_PASSWORD",
        )


def hash_password(password: str) -> str:
    """Hash a plaintext password using Argon2id."""
    return _password_hasher.hash(password)


def verify_password(password: str, password_hash: str | None) -> bool:
    """Verify a password against an Argon2id hash with constant-path dummy fallback."""
    if not password_hash:
        with contextlib.suppress(VerifyMismatchError, InvalidHashError):
            _password_hasher.verify(_DUMMY_ARGON2_HASH, password)
        return False
    try:
        return _password_hasher.verify(password_hash, password)
    except (VerifyMismatchError, InvalidHashError):
        return False


def needs_password_rehash(password_hash: str) -> bool:
    """Return True if Argon2id parameters were upgraded since hashing."""
    return _password_hasher.check_needs_rehash(password_hash)


def generate_opaque_token(num_bytes: int = 32) -> str:
    """Generate a URL-safe cryptographically random token."""
    return secrets.token_urlsafe(num_bytes)


def hash_token(raw_token: str) -> str:
    """Return SHA-256 hex digest of an opaque token."""
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


def hmac_identifier(value: str, secret_key: str) -> str:
    """Return a keyed HMAC-SHA256 identifier prefix for normalized email/PII rate-limit keys."""
    normalized = normalize_email(value).encode("utf-8")
    return hmac.new(secret_key.encode("utf-8"), normalized, hashlib.sha256).hexdigest()[:24]


@dataclass(frozen=True)
class AccessTokenClaims:
    user_id: uuid.UUID
    session_id: uuid.UUID
    jti: str
    expires_at: datetime


def create_access_token(
    user_id: uuid.UUID, session_id: uuid.UUID, settings: Settings
) -> tuple[str, int]:
    """Create a short-lived signed JWT access token. Returns (token, expires_in_seconds)."""
    now = datetime.now(UTC)
    expires_delta = timedelta(minutes=settings.jwt_access_token_expire_minutes)
    exp = now + expires_delta
    payload = {
        "sub": str(user_id),
        "sid": str(session_id),
        "jti": str(uuid.uuid4()),
        "type": "access",
        "iat": int(now.timestamp()),
        "exp": int(exp.timestamp()),
    }
    encoded = jwt.encode(payload, settings.jwt_secret_key, algorithm=settings.jwt_algorithm)
    return encoded, int(expires_delta.total_seconds())


def decode_access_token(token: str, settings: Settings) -> AccessTokenClaims:
    """Validate and decode a JWT access token."""
    try:
        payload = jwt.decode(
            token,
            settings.jwt_secret_key,
            algorithms=[settings.jwt_algorithm],
            options={"require": ["sub", "sid", "jti", "exp", "iat", "type"]},
        )
    except jwt.ExpiredSignatureError as exc:
        raise AuthenticationError(message="Access token expired", code="TOKEN_EXPIRED") from exc
    except jwt.InvalidTokenError as exc:
        raise AuthenticationError(message="Invalid access token", code="INVALID_TOKEN") from exc

    if payload.get("type") != "access":
        raise AuthenticationError(message="Invalid token type", code="INVALID_TOKEN")

    try:
        return AccessTokenClaims(
            user_id=uuid.UUID(str(payload["sub"])),
            session_id=uuid.UUID(str(payload["sid"])),
            jti=str(payload["jti"]),
            expires_at=datetime.fromtimestamp(int(payload["exp"]), tz=UTC),
        )
    except (ValueError, KeyError, TypeError) as exc:
        raise AuthenticationError(message="Malformed token claims", code="INVALID_TOKEN") from exc


def generate_pkce_pair() -> tuple[str, str]:
    """Generate RFC 7636 PKCE (code_verifier, S256 code_challenge)."""
    code_verifier = secrets.token_urlsafe(48)
    digest = hashlib.sha256(code_verifier.encode("ascii")).digest()
    code_challenge = base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")
    return code_verifier, code_challenge


DESKTOP_TRANSPORT_HEADER = "X-ATLAS-Desktop-Client"
DESKTOP_TRANSPORT_VALUE = "electron-ipc"
# Browser-enforced forbidden headers absent from non-browser Node/Electron fetch requests
# (Note: Undici/Electron main-process fetch sets `sec-fetch-mode: cors`, never Origin/Site/Dest).
BROWSER_FORBIDDEN_HEADERS = (
    "origin",
    "sec-fetch-site",
    "sec-fetch-dest",
    "sec-fetch-user",
    "cookie",
)


def _cookie_domain_kwargs(settings: Settings) -> dict[str, str]:
    return {"domain": settings.cookie_domain} if settings.cookie_domain else {}


def set_auth_cookies(
    response: Response, refresh_token: str, settings: Settings
) -> str:
    """Set HttpOnly refresh cookie and readable double-submit CSRF cookie (host-only by default)."""
    csrf_token = generate_opaque_token(24)
    max_age = settings.refresh_token_expire_days * 24 * 60 * 60
    domain_kwargs = _cookie_domain_kwargs(settings)

    response.set_cookie(
        key=settings.refresh_cookie_name,
        value=refresh_token,
        max_age=max_age,
        httponly=True,
        secure=settings.cookie_secure,
        samesite=settings.cookie_samesite,
        path="/api/v1/auth",
        **domain_kwargs,
    )
    response.set_cookie(
        key=settings.csrf_cookie_name,
        value=csrf_token,
        max_age=max_age,
        httponly=False,
        secure=settings.cookie_secure,
        samesite=settings.cookie_samesite,
        path="/",
        **domain_kwargs,
    )
    return csrf_token


def clear_auth_cookies(response: Response, settings: Settings) -> None:
    """Clear refresh and CSRF cookies with matching attributes."""
    domain_kwargs = _cookie_domain_kwargs(settings)
    response.delete_cookie(
        key=settings.refresh_cookie_name,
        path="/api/v1/auth",
        secure=settings.cookie_secure,
        httponly=True,
        samesite=settings.cookie_samesite,
        **domain_kwargs,
    )
    response.delete_cookie(
        key=settings.csrf_cookie_name,
        path="/",
        secure=settings.cookie_secure,
        httponly=False,
        samesite=settings.cookie_samesite,
        **domain_kwargs,
    )


def set_oauth_state_cookie(
    response: Response, binding_token: str, settings: Settings
) -> None:
    """Bind Google OAuth state to the originating browser session via an HttpOnly cookie."""
    domain_kwargs = _cookie_domain_kwargs(settings)
    response.set_cookie(
        key=settings.oauth_state_cookie_name,
        value=binding_token,
        max_age=settings.oauth_state_ttl_seconds,
        httponly=True,
        secure=settings.cookie_secure,
        samesite="lax",
        path="/api/v1/auth/oauth/google/callback",
        **domain_kwargs,
    )


def clear_oauth_state_cookie(response: Response, settings: Settings) -> None:
    """Clear the OAuth state binding cookie after callback completion or failure."""
    domain_kwargs = _cookie_domain_kwargs(settings)
    response.delete_cookie(
        key=settings.oauth_state_cookie_name,
        path="/api/v1/auth/oauth/google/callback",
        secure=settings.cookie_secure,
        httponly=True,
        samesite="lax",
        **domain_kwargs,
    )


def enforce_csrf_if_cookie_present(request: Request, settings: Settings) -> None:
    """Enforce double-submit CSRF header when browser auth/CSRF cookies are present."""
    has_refresh_cookie = bool(request.cookies.get(settings.refresh_cookie_name))
    csrf_cookie = request.cookies.get(settings.csrf_cookie_name)
    if not has_refresh_cookie and not csrf_cookie:
        return
    csrf_header = request.headers.get("X-CSRF-Token")
    if not csrf_cookie or not csrf_header or not hmac.compare_digest(csrf_cookie, csrf_header):
        raise AuthorizationError(
            message="Invalid or missing CSRF token", code="CSRF_VALIDATION_FAILED"
        )


def extract_web_refresh_cookie_with_csrf_check(
    request: Request, settings: Settings
) -> str:
    """Read HttpOnly refresh cookie and enforce double-submit CSRF validation (web only)."""
    cookie_refresh = request.cookies.get(settings.refresh_cookie_name)
    if not cookie_refresh:
        raise AuthenticationError(
            message="Refresh token missing", code="REFRESH_TOKEN_MISSING"
        )

    csrf_cookie = request.cookies.get(settings.csrf_cookie_name)
    csrf_header = request.headers.get("X-CSRF-Token")
    if not csrf_cookie or not csrf_header or not hmac.compare_digest(csrf_cookie, csrf_header):
        raise AuthorizationError(
            message="Invalid or missing CSRF token", code="CSRF_VALIDATION_FAILED"
        )

    return cookie_refresh


def enforce_desktop_transport(request: Request) -> None:
    """Reject browser-originated requests and require desktop IPC transport identification.

    Note: `X-ATLAS-Desktop-Client: electron-ipc` is a transport-identification header and NOT
    cryptographic attestation of a genuine Electron binary. Browser JavaScript isolation relies
    on rejecting forbidden browser headers (`Origin`, `Sec-Fetch-*`, `Cookie`) plus CORS and
    desktop-channel session isolation.
    """
    lower_headers = {k.lower(): v for k, v in request.headers.items()}
    for header_name in BROWSER_FORBIDDEN_HEADERS:
        if header_name in lower_headers:
            raise AuthorizationError(
                message=(
                    "Desktop authentication endpoints are not accessible from browser contexts."
                ),
                code="DESKTOP_BROWSER_ORIGIN_FORBIDDEN",
            )

    if lower_headers.get(DESKTOP_TRANSPORT_HEADER.lower()) != DESKTOP_TRANSPORT_VALUE:
        raise AuthorizationError(
            message="Desktop IPC transport header required.",
            code="DESKTOP_TRANSPORT_REQUIRED",
        )
