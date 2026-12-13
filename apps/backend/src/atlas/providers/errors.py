"""Normalized exceptions for ATLAS LLM providers."""


class ProviderError(Exception):
    """Base error raised by LLM provider adapters."""

    def __init__(self, provider: str, message: str, status_code: int | None = None) -> None:
        super().__init__(message)
        self.provider = provider
        self.message = message
        self.status_code = status_code


class ProviderAuthError(ProviderError):
    """Raised when provider credentials are missing or rejected."""


class ProviderRateLimitError(ProviderError):
    """Raised when provider rate limits or quotas are exceeded."""


class ProviderValidationError(ProviderError):
    """Raised when provider output fails schema or contract validation."""


class ProviderUnavailableError(ProviderError):
    """Raised when provider endpoint is unreachable or returns server error."""
