"""Application configuration loaded from environment variables."""

import hashlib
import ipaddress
import re
from functools import lru_cache
from typing import Literal
from urllib.parse import urlparse

from pydantic import Field, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

DEFAULT_DEV_JWT_SECRET = "dev-only-insecure-secret-change-in-production-min-32-bytes"
_COOKIE_DOMAIN_RE = re.compile(
    r"^\.?([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,63}$"
)


class Settings(BaseSettings):
    """Typed ATLAS backend configuration."""

    model_config = SettingsConfigDict(
        env_file=(".env", "../../.env"),
        env_file_encoding="utf-8",
        extra="ignore",
        case_sensitive=False,
    )

    # Application
    app_name: str = "ATLAS"
    app_version: str = "0.1.0"
    app_env: Literal["development", "test", "staging", "production"] = "development"
    app_debug: bool = False
    log_level: str = "INFO"

    # Database
    database_url: str = "postgresql+asyncpg://atlas:atlas_dev_password@localhost:5433/atlas"

    # Redis
    redis_url: str = "redis://localhost:6379/0"

    # JWT & Session Security
    jwt_secret_key: str = Field(
        default=DEFAULT_DEV_JWT_SECRET,
        min_length=16,
    )
    jwt_algorithm: Literal["HS256", "HS384", "HS512"] = "HS256"
    jwt_access_token_expire_minutes: int = Field(default=15, ge=1, le=120)
    refresh_token_expire_days: int = Field(default=14, ge=1, le=90)
    email_verification_token_expire_hours: int = Field(default=24, ge=1, le=168)
    password_reset_token_expire_minutes: int = Field(default=30, ge=5, le=120)

    # Cookies & CSRF
    cookie_secure: bool = False
    cookie_samesite: Literal["lax", "strict", "none"] = "lax"
    cookie_domain: str | None = Field(default=None, alias="COOKIE_DOMAIN")
    refresh_cookie_name: str = "atlas_refresh_token"
    csrf_cookie_name: str = "atlas_csrf_token"
    oauth_state_cookie_name: str = "atlas_oauth_state"

    # Brute-Force Lockout, Rate Limiting & Proxy Trust
    auth_max_failed_login_attempts: int = Field(default=5, ge=1, le=20)
    auth_lockout_minutes: int = Field(default=15, ge=1, le=1440)
    rate_limit_enabled: bool = True
    rate_limit_fail_closed: bool | None = None
    rate_limit_auth_requests: int = Field(default=20, ge=1)
    rate_limit_auth_window_seconds: int = Field(default=60, ge=1)
    rate_limit_hmac_key: str = ""
    trusted_proxy_ips: list[str] = Field(default_factory=list)

    # CORS & Frontend
    cors_origins: list[str] = Field(
        default_factory=lambda: [
            "http://localhost:3000",
            "http://127.0.0.1:3000",
            "http://localhost:5173",
        ]
    )
    frontend_url: str = "http://localhost:3000"

    # Email (Resend)
    email_provider: Literal["mock", "resend"] = "mock"
    resend_api_key: str = ""
    email_from: str = "ATLAS <noreply@example.com>"

    # Google OAuth 2.0
    google_client_id: str = ""
    google_client_secret: str = ""
    google_redirect_uri: str = "http://localhost:3000/auth/callback/google"
    oauth_state_ttl_seconds: int = Field(default=600, ge=60, le=3600)

    # RBAC Bootstrap
    bootstrap_super_admin_email: str = ""

    # LLM Providers
    llm_default_provider: Literal["gemini", "mock"] = "gemini"
    gemini_api_key: str = ""
    gemini_default_model: str = "gemini-2.5-flash"
    gemini_embedding_model: str = "text-embedding-004"

    @field_validator("cookie_domain", mode="before")
    @classmethod
    def _normalize_cookie_domain(cls, value: object) -> str | None:
        if value is None:
            return None
        if not isinstance(value, str):
            raise ValueError("COOKIE_DOMAIN must be a string or null.")
        stripped = value.strip()
        if not stripped:
            return None
        if len(stripped) > 253 or not _COOKIE_DOMAIN_RE.match(stripped):
            raise ValueError(
                "COOKIE_DOMAIN must be a valid domain name (e.g. 'atlas.example.com' or "
                "'.atlas.example.com') without scheme, port, or path."
            )
        return stripped

    def is_rate_limit_fail_closed(self) -> bool:
        """Return True if Redis outages should fail closed (503) rather than allow requests."""
        if self.rate_limit_fail_closed is not None:
            return self.rate_limit_fail_closed
        return self.app_env in ("staging", "production")

    def get_effective_rate_limit_hmac_key(self) -> str:
        """Return explicit HMAC key or a domain-separated key derived from JWT secret."""
        if self.rate_limit_hmac_key.strip():
            return self.rate_limit_hmac_key
        return hashlib.sha256(
            f"atlas:rate-limit-hmac:{self.jwt_secret_key}".encode()
        ).hexdigest()

    def get_trusted_proxy_networks(
        self,
    ) -> tuple[ipaddress.IPv4Network | ipaddress.IPv6Network, ...]:
        """Parse configured trusted proxy IPs and CIDR ranges into ipaddress networks."""
        networks: list[ipaddress.IPv4Network | ipaddress.IPv6Network] = []
        for raw_entry in self.trusted_proxy_ips:
            entry = raw_entry.strip()
            if entry:
                networks.append(ipaddress.ip_network(entry, strict=False))
        return tuple(networks)

    @model_validator(mode="after")
    def validate_production_security(self) -> "Settings":
        """Enforce secret quality, cookie safety, proxy CIDRs, OAuth parity, and prod guards."""
        # All-environment validations
        for raw_entry in self.trusted_proxy_ips:
            entry = raw_entry.strip()
            if not entry:
                continue
            try:
                ipaddress.ip_network(entry, strict=False)
            except ValueError as exc:
                raise ValueError(f"Invalid TRUSTED_PROXY_IPS entry: {entry!r}") from exc

        if self.cookie_samesite == "none" and not self.cookie_secure:
            raise ValueError("COOKIE_SECURE must be true when COOKIE_SAMESITE='none'.")

        has_google_id = bool(self.google_client_id.strip())
        has_google_secret = bool(self.google_client_secret.strip())
        if has_google_id != has_google_secret:
            raise ValueError(
                "GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must either both be set or both empty."
            )

        for origin in self.cors_origins:
            cleaned = origin.strip()
            if not cleaned or cleaned == "*" or cleaned.lower() == "null" or "*" in cleaned:
                raise ValueError(
                    "CORS_ORIGINS cannot contain '*', 'null', or wildcards when credentials are "
                    "enabled."
                )

        # Staging & production strict guards
        if self.app_env in ("staging", "production"):
            secret_stripped = self.jwt_secret_key.strip()
            secret_lower = secret_stripped.lower()
            if (
                secret_stripped == DEFAULT_DEV_JWT_SECRET
                or "change-this" in secret_lower
                or len(secret_stripped) < 32
                or len(set(secret_stripped)) < 10
            ):
                raise ValueError(
                    "JWT_SECRET_KEY must be a unique high-entropy >=32-character secret in "
                    "staging/production."
                )
            if self.app_debug:
                raise ValueError("APP_DEBUG must be false in staging/production.")
            if not self.rate_limit_enabled:
                raise ValueError("RATE_LIMIT_ENABLED must be true in staging/production.")
            if self.rate_limit_fail_closed is False:
                raise ValueError("RATE_LIMIT_FAIL_CLOSED cannot be false in staging/production.")
            if not self.cookie_secure:
                raise ValueError("COOKIE_SECURE must be true in staging/production.")
            for origin in self.cors_origins:
                parsed = urlparse(origin.strip())
                if parsed.scheme != "https" or not parsed.netloc:
                    raise ValueError(
                        f"CORS_ORIGINS entries must use https:// in staging/production: {origin!r}"
                    )
            parsed_frontend = urlparse(self.frontend_url.strip())
            if parsed_frontend.scheme != "https" or not parsed_frontend.netloc:
                raise ValueError("FRONTEND_URL must use https:// in staging/production.")
            if self.google_client_id.strip():
                parsed_redirect = urlparse(self.google_redirect_uri.strip())
                if parsed_redirect.scheme != "https" or not parsed_redirect.netloc:
                    raise ValueError(
                        "GOOGLE_REDIRECT_URI must use https:// when Google OAuth is enabled "
                        "in staging/production."
                    )
            if self.email_provider == "resend" and not self.resend_api_key.strip():
                raise ValueError(
                    "RESEND_API_KEY must be configured when EMAIL_PROVIDER=resend in "
                    "staging/production."
                )
            hmac_stripped = self.rate_limit_hmac_key.strip()
            if (
                not hmac_stripped
                or len(hmac_stripped) < 16
                or len(set(hmac_stripped)) < 8
                or hmac_stripped == secret_stripped
            ):
                raise ValueError(
                    "RATE_LIMIT_HMAC_KEY must be explicitly set (>=16 chars, high-entropy, "
                    "and distinct from JWT_SECRET_KEY) in staging/production."
                )
        elif self.rate_limit_hmac_key and len(self.rate_limit_hmac_key.strip()) < 16:
            raise ValueError(
                "RATE_LIMIT_HMAC_KEY must be at least 16 characters when explicitly set."
            )
        return self


@lru_cache
def get_settings() -> Settings:
    """Return cached settings instance."""
    return Settings()
