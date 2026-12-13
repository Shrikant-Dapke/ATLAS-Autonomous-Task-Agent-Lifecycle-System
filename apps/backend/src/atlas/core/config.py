"""Application configuration loaded from environment variables."""

from functools import lru_cache
from typing import Literal

from pydantic import Field, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

DEFAULT_DEV_JWT_SECRET = "dev-only-insecure-secret-change-in-production-min-32-bytes"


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
    jwt_algorithm: str = "HS256"
    jwt_access_token_expire_minutes: int = Field(default=15, ge=1, le=120)
    refresh_token_expire_days: int = Field(default=14, ge=1, le=90)
    email_verification_token_expire_hours: int = Field(default=24, ge=1, le=168)
    password_reset_token_expire_minutes: int = Field(default=30, ge=5, le=120)

    # Cookies & CSRF
    cookie_secure: bool = False
    cookie_samesite: Literal["lax", "strict", "none"] = "lax"
    refresh_cookie_name: str = "atlas_refresh_token"
    csrf_cookie_name: str = "atlas_csrf_token"

    # Brute-Force Lockout, Rate Limiting & Proxy Trust
    auth_max_failed_login_attempts: int = Field(default=5, ge=1, le=20)
    auth_lockout_minutes: int = Field(default=15, ge=1, le=1440)
    rate_limit_enabled: bool = True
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

    # LLM Providers
    llm_default_provider: Literal["gemini", "mock"] = "gemini"
    gemini_api_key: str = ""
    gemini_default_model: str = "gemini-2.5-flash"
    gemini_embedding_model: str = "text-embedding-004"

    @model_validator(mode="after")
    def validate_production_security(self) -> "Settings":
        """Enforce non-default secrets, secure cookies, and safe CORS in staging/production."""
        if self.app_env in ("staging", "production"):
            secret_lower = self.jwt_secret_key.lower()
            if (
                self.jwt_secret_key == DEFAULT_DEV_JWT_SECRET
                or "change-this" in secret_lower
                or len(self.jwt_secret_key) < 32
            ):
                raise ValueError(
                    "JWT_SECRET_KEY must be a unique >=32-character secret in staging/production."
                )
            if not self.cookie_secure:
                raise ValueError("COOKIE_SECURE must be true in staging/production.")
            if "*" in self.cors_origins:
                raise ValueError(
                    "CORS_ORIGINS cannot contain '*' when credentialed cookies are enabled."
                )
            if self.email_provider == "resend" and not self.resend_api_key.strip():
                raise ValueError(
                    "RESEND_API_KEY must be configured when EMAIL_PROVIDER=resend in "
                    "staging/production."
                )
            if self.rate_limit_hmac_key and len(self.rate_limit_hmac_key) < 16:
                raise ValueError(
                    "RATE_LIMIT_HMAC_KEY must be at least 16 characters when explicitly set."
                )
        return self


@lru_cache
def get_settings() -> Settings:
    """Return cached settings instance."""
    return Settings()
