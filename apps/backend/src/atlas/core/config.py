"""Application configuration loaded from environment variables."""

import hashlib
import ipaddress
import re
from functools import lru_cache
from pathlib import Path
from typing import Literal
from urllib.parse import urlparse, urlsplit

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from pydantic import Field, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

DEFAULT_DEV_JWT_SECRET = "dev-only-insecure-secret-change-in-production-min-32-bytes"
DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite"
DEFAULT_GEMINI_EMBEDDING_MODEL = "gemini-embedding-001"
DEFAULT_EMBEDDING_DIMENSIONS = 768
PROJECT_ROOT = Path(__file__).resolve().parents[5]
ROOT_ENV_FILE = PROJECT_ROOT / ".env"
BACKEND_ENV_FILE = PROJECT_ROOT / "apps" / "backend" / ".env"
_COOKIE_DOMAIN_RE = re.compile(
    r"^\.?([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,63}$"
)


class Settings(BaseSettings):
    """Typed ATLAS backend configuration."""

    model_config = SettingsConfigDict(
        env_file=(ROOT_ENV_FILE, BACKEND_ENV_FILE),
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
    gemini_default_model: str = DEFAULT_GEMINI_MODEL
    gemini_embedding_model: str = DEFAULT_GEMINI_EMBEDDING_MODEL

    # Milestone 3 — Tools, Execution, Approvals, Bridge & Sandbox
    artifacts_dir: str = "./data/artifacts"
    artifact_max_bytes: int = Field(default=10_485_760, ge=1024, le=104_857_600)
    execution_input_encryption_key: str = ""
    execution_input_key_version: str = "v1"
    approval_default_ttl_seconds: int = Field(default=900, ge=60, le=86400)
    approval_max_ttl_seconds: int = Field(default=86400, ge=60, le=604800)
    execution_default_timeout_seconds: int = Field(default=30, ge=1, le=300)
    execution_max_timeout_seconds: int = Field(default=300, ge=1, le=600)
    execution_max_output_bytes: int = Field(default=65_536, ge=1024, le=1_048_576)
    execution_rate_limit_per_hour: int = Field(default=120, ge=1)
    execution_max_concurrent_per_user: int = Field(default=5, ge=1, le=50)
    bridge_ticket_ttl_seconds: int = Field(default=30, ge=5, le=120)
    bridge_heartbeat_interval_seconds: int = Field(default=15, ge=5, le=60)
    bridge_presence_ttl_seconds: int = Field(default=45, ge=15, le=300)
    bridge_handshake_timeout_seconds: int = Field(default=5, ge=2, le=30)
    bridge_require_wss: bool | None = None
    sandbox_driver: Literal["docker", "fake"] = "docker"
    sandbox_python_image: str = "atlas-sandbox-python:m3"
    sandbox_terminal_image: str = "atlas-sandbox-terminal:m3"
    sandbox_cpu_limit: float = Field(default=0.5, gt=0.0, le=4.0)
    sandbox_memory_mb: int = Field(default=256, ge=64, le=4096)
    sandbox_pids_limit: int = Field(default=64, ge=16, le=512)
    sandbox_tmpfs_mb: int = Field(default=64, ge=16, le=512)
    sandbox_work_dir: str = ""
    web_search_provider: Literal["none", "mock", "brave", "serper", "tavily"] = "none"
    web_search_api_key: str = ""
    browser_driver: Literal["none", "playwright", "mock"] = "none"

    # Intelligence & Planning
    planning_max_steps: int = Field(default=20, ge=1, le=50)
    planning_max_repair_attempts: int = Field(default=1, ge=0, le=3)
    task_default_max_retries: int = Field(default=2, ge=0, le=10)
    task_default_max_replans: int = Field(default=2, ge=0, le=5)

    # Milestone 5 — Realtime Task Event Stream
    realtime_ticket_ttl_seconds: int = Field(default=30, ge=5, le=120)
    realtime_max_connections_per_user: int = Field(default=10, ge=1, le=100)
    realtime_max_connection_seconds: int = Field(default=900, ge=60, le=7200)
    realtime_reconcile_interval_seconds: float = Field(default=5.0, ge=0.05, le=60.0)
    realtime_empty_wakeup_recheck_ms: int = Field(default=150, ge=10, le=5000)
    realtime_heartbeat_interval_seconds: float = Field(default=20.0, ge=0.1, le=120.0)
    realtime_session_recheck_seconds: float = Field(default=30.0, ge=0.1, le=300.0)
    realtime_handshake_timeout_seconds: float = Field(default=10.0, ge=0.1, le=30.0)
    realtime_ticket_rate_limit_per_minute: int = Field(default=30, ge=1, le=600)
    realtime_require_wss: bool | None = None
    realtime_allowed_origins: list[str] | None = None

    # Milestone 6 — Memory & Knowledge Core
    knowledge_dir: str = "./data/knowledge"
    knowledge_max_bytes: int = Field(default=5_242_880, ge=1024, le=20_971_520)
    knowledge_max_pdf_pages: int = Field(default=100, ge=1, le=500)
    knowledge_max_text_chars: int = Field(default=500_000, ge=1000, le=2_000_000)
    knowledge_max_chunks_per_doc: int = Field(default=500, ge=1, le=2000)
    knowledge_chunk_size_chars: int = Field(default=1000, ge=200, le=4000)
    knowledge_chunk_overlap_chars: int = Field(default=150, ge=0, le=1000)
    knowledge_inline_index_max_bytes: int = Field(default=262_144, ge=0, le=5_242_880)
    memory_cloud_embeddings_enabled: bool = True
    memory_embedding_dimensions: int = Field(
        default=DEFAULT_EMBEDDING_DIMENSIONS, ge=8, le=3072
    )
    memory_retrieval_max_memories: int = Field(default=8, ge=1, le=50)
    memory_retrieval_max_chunks: int = Field(default=6, ge=1, le=50)
    memory_context_max_chars: int = Field(default=6000, ge=500, le=24000)
    memory_excerpt_max_chars: int = Field(default=800, ge=100, le=2000)

    @field_validator("bridge_require_wss", "realtime_require_wss", mode="before")
    @classmethod
    def _normalize_optional_bool(cls, value: object) -> object:
        if isinstance(value, str) and not value.strip():
            return None
        return value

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

    def is_bridge_wss_required(self) -> bool:
        """Return True when the desktop WebSocket bridge must enforce wss://."""
        if self.bridge_require_wss is not None:
            return self.bridge_require_wss
        return self.app_env in ("staging", "production")

    def is_realtime_wss_required(self) -> bool:
        """Return True when the browser task-event WebSocket must enforce wss://."""
        if self.realtime_require_wss is not None:
            return self.realtime_require_wss
        return self.app_env in ("staging", "production")

    def get_realtime_allowed_origins(self) -> list[str]:
        """Return explicit realtime Origin allowlist or inherit CORS_ORIGINS."""
        if self.realtime_allowed_origins is not None:
            return self.realtime_allowed_origins
        return self.cors_origins

    def get_execution_input_key_material(self) -> tuple[bytes, str]:
        """Derive a 32-byte AES-256-GCM key and key-version tag for execution inputs."""
        explicit = self.execution_input_encryption_key.strip()
        if explicit:
            ikm = explicit.encode("utf-8")
            info = b"atlas:execution-input-aead:explicit"
            version_tag = f"explicit:{self.execution_input_key_version}"
        else:
            ikm = self.jwt_secret_key.encode("utf-8")
            info = b"atlas:execution-input-aead:derived"
            version_tag = f"derived:{self.execution_input_key_version}"
        key = HKDF(
            algorithm=hashes.SHA256(),
            length=32,
            salt=b"atlas-exec-input-kdf-v1",
            info=info,
        ).derive(ikm)
        return key, version_tag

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

        if self.realtime_allowed_origins is not None:
            for origin in self.realtime_allowed_origins:
                cleaned = origin.strip()
                if (
                    not cleaned
                    or cleaned == "*"
                    or cleaned.lower() == "null"
                    or "*" in cleaned
                ):
                    raise ValueError(
                        "REALTIME_ALLOWED_ORIGINS cannot contain '*', 'null', or wildcards."
                    )
                parsed_rt = urlsplit(cleaned)
                try:
                    _ = parsed_rt.port
                except ValueError as exc:
                    raise ValueError(
                        f"REALTIME_ALLOWED_ORIGINS entry has invalid port: {origin!r}"
                    ) from exc
                if (
                    parsed_rt.scheme.lower() not in ("http", "https")
                    or not parsed_rt.hostname
                    or parsed_rt.username is not None
                    or parsed_rt.password is not None
                    or parsed_rt.query
                    or parsed_rt.fragment
                    or parsed_rt.path not in ("", "/")
                ):
                    raise ValueError(
                        "REALTIME_ALLOWED_ORIGINS entries must be exact scheme://host[:port] "
                        f"origins without path, query, fragment, or userinfo: {origin!r}"
                    )

        if self.approval_default_ttl_seconds > self.approval_max_ttl_seconds:
            raise ValueError(
                "APPROVAL_DEFAULT_TTL_SECONDS cannot exceed APPROVAL_MAX_TTL_SECONDS."
            )
        if self.execution_default_timeout_seconds > self.execution_max_timeout_seconds:
            raise ValueError(
                "EXECUTION_DEFAULT_TIMEOUT_SECONDS cannot exceed EXECUTION_MAX_TIMEOUT_SECONDS."
            )
        if self.knowledge_chunk_overlap_chars >= self.knowledge_chunk_size_chars:
            raise ValueError(
                "KNOWLEDGE_CHUNK_OVERLAP_CHARS must be strictly less than "
                "KNOWLEDGE_CHUNK_SIZE_CHARS."
            )
        if self.bridge_presence_ttl_seconds <= self.bridge_heartbeat_interval_seconds:
            raise ValueError(
                "BRIDGE_PRESENCE_TTL_SECONDS must exceed BRIDGE_HEARTBEAT_INTERVAL_SECONDS."
            )
        enc_stripped = self.execution_input_encryption_key.strip()
        if enc_stripped and len(enc_stripped) < 32:
            raise ValueError(
                "EXECUTION_INPUT_ENCRYPTION_KEY must be at least 32 characters when explicitly set."
            )

        if self.app_env != "test":
            if self.sandbox_driver == "fake":
                raise ValueError("SANDBOX_DRIVER='fake' is permitted only when APP_ENV='test'.")
            if self.web_search_provider == "mock":
                raise ValueError(
                    "WEB_SEARCH_PROVIDER='mock' is permitted only when APP_ENV='test'."
                )
            if self.browser_driver == "mock":
                raise ValueError("BROWSER_DRIVER='mock' is permitted only when APP_ENV='test'.")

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
            if self.bridge_require_wss is False:
                raise ValueError("BRIDGE_REQUIRE_WSS cannot be false in staging/production.")
            if self.realtime_require_wss is False:
                raise ValueError("REALTIME_REQUIRE_WSS cannot be false in staging/production.")
            if self.realtime_allowed_origins is not None:
                for origin in self.realtime_allowed_origins:
                    parsed_rt = urlsplit(origin.strip())
                    if parsed_rt.scheme.lower() != "https" or not parsed_rt.hostname:
                        raise ValueError(
                            "REALTIME_ALLOWED_ORIGINS entries must use https:// in "
                            f"staging/production: {origin!r}"
                        )
            if (
                self.web_search_provider in ("brave", "serper", "tavily")
                and not self.web_search_api_key.strip()
            ):
                raise ValueError(
                    "WEB_SEARCH_API_KEY must be set when WEB_SEARCH_PROVIDER is enabled in "
                    "staging/production."
                )
            if (
                not enc_stripped
                or len(enc_stripped) < 32
                or "change-this" in enc_stripped.lower()
                or len(set(enc_stripped)) < 10
                or enc_stripped in (secret_stripped, hmac_stripped)
            ):
                raise ValueError(
                    "EXECUTION_INPUT_ENCRYPTION_KEY must be explicitly configured "
                    "(>=32 chars, high-entropy, and distinct from JWT_SECRET_KEY and "
                    "RATE_LIMIT_HMAC_KEY) in staging/production."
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
