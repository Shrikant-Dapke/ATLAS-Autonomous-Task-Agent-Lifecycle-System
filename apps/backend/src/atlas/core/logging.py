"""Structured JSON logging with request correlation and secret redaction."""

import logging
import sys
from typing import Any

import structlog

SENSITIVE_KEYS = frozenset(
    {
        "password",
        "current_password",
        "new_password",
        "password_hash",
        "token",
        "access_token",
        "refresh_token",
        "refresh_token_hash",
        "token_hash",
        "id_token",
        "authorization",
        "cookie",
        "set-cookie",
        "x-csrf-token",
        "api_key",
        "secret",
        "jwt_secret_key",
        "resend_api_key",
        "gemini_api_key",
        "google_client_secret",
        "code_verifier",
        "oauth_state",
        "atlas_refresh_token",
        "atlas_csrf_token",
        "atlas_oauth_state",
        "rate_limit_hmac_key",
        "client_secret",
        "x-atlas-desktop-client",
        "x-api-key",
        "bridge_ticket",
        "ticket",
        "bridge_token",
        "device_private_key",
        "private_key",
        "web_search_api_key",
        "execution_input_encryption_key",
        "input_ciphertext",
        "raw_arguments",
        "decrypted_input",
        "signature",
        "env",
        "env_vars",
        "stdin",
        "raw_content",
    }
)


def _redact_value(value: Any) -> Any:
    """Recursively redact sensitive keys inside nested dicts and lists."""
    if isinstance(value, dict):
        return {
            k: ("[REDACTED]" if str(k).lower() in SENSITIVE_KEYS else _redact_value(v))
            for k, v in value.items()
        }
    if isinstance(value, list):
        return [_redact_value(item) for item in value]
    return value


def redact_sensitive_fields(
    _logger: Any, _method_name: str, event_dict: dict[str, Any]
) -> dict[str, Any]:
    """Structlog processor that redacts sensitive fields before serialization."""
    return _redact_value(event_dict)


def configure_logging(log_level: str = "INFO") -> None:
    """Configure stdlib and structlog for structured JSON output."""
    numeric_level = getattr(logging, log_level.upper(), logging.INFO)

    shared_processors: list[structlog.types.Processor] = [
        structlog.contextvars.merge_contextvars,
        structlog.stdlib.add_log_level,
        structlog.stdlib.add_logger_name,
        structlog.processors.TimeStamper(fmt="iso", utc=True),
        redact_sensitive_fields,
        structlog.processors.StackInfoRenderer(),
        structlog.processors.format_exc_info,
    ]

    structlog.configure(
        processors=[
            *shared_processors,
            structlog.stdlib.ProcessorFormatter.wrap_for_formatter,
        ],
        logger_factory=structlog.stdlib.LoggerFactory(),
        wrapper_class=structlog.stdlib.BoundLogger,
        cache_logger_on_first_use=True,
    )

    formatter = structlog.stdlib.ProcessorFormatter(
        foreign_pre_chain=shared_processors,
        processors=[
            structlog.stdlib.ProcessorFormatter.remove_processors_meta,
            structlog.processors.JSONRenderer(),
        ],
    )

    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(formatter)

    root_logger = logging.getLogger()
    root_logger.handlers.clear()
    root_logger.addHandler(handler)
    root_logger.setLevel(numeric_level)

    for noisy in ("uvicorn.access", "httpx"):
        logging.getLogger(noisy).setLevel(logging.WARNING)


def get_logger(name: str) -> structlog.stdlib.BoundLogger:
    """Return a bound structlog logger."""
    return structlog.get_logger(name)
