"""Secret scrubbing and strict fail-closed cloud embedding privacy gate."""

from __future__ import annotations

import asyncio
import hashlib
import re
from collections.abc import Sequence
from dataclasses import dataclass

from atlas.core.config import Settings
from atlas.core.logging import get_logger
from atlas.execution.crypto import _SECRET_VALUE_PATTERNS
from atlas.providers.base import LLMProvider
from atlas.providers.errors import ProviderError
from atlas.providers.registry import ProviderRegistry
from atlas.tools.enums import DataClassification

logger = get_logger(__name__)

CLOUD_BLOCKED_CLASSIFICATIONS: frozenset[DataClassification] = frozenset(
    {
        DataClassification.LOCAL_PRIVATE,
        DataClassification.CONFIDENTIAL,
    }
)
CLOUD_ALLOWED_CLASSIFICATIONS: frozenset[DataClassification] = frozenset(
    {
        DataClassification.PUBLIC,
        DataClassification.INTERNAL,
    }
)

_EXTRA_SECRET_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(
        r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----"
    ),
    re.compile(r"\bAKIA[0-9A-Z]{16}\b"),
    re.compile(
        r"(?i)\b(password|passwd|secret|api[_-]?key|access[_-]?token|refresh[_-]?token)"
        r"\s*[:=]\s*['\"]?([^\s'\",;]{6,})['\"]?"
    ),
)

_EMBED_TIMEOUT_SECONDS = 15.0


@dataclass(frozen=True)
class EmbeddingResult:
    """Result of privacy-gated embedding generation."""

    vector: list[float] | None
    status: str  # "ready" | "skipped_policy" | "failed"
    provider: str | None = None
    model: str | None = None
    dimensions: int | None = None


def scrub_memory_text(text: str) -> tuple[str, bool]:
    """Redact secret-like tokens and key/value credentials inline, preserving surrounding prose."""
    redacted = False
    current = text

    for pattern in _EXTRA_SECRET_PATTERNS:
        if pattern.pattern.startswith("(?i)\\b(password"):
            def _replace_kv(match: re.Match[str]) -> str:
                nonlocal redacted
                redacted = True
                return f"{match.group(1)}=[REDACTED]"

            current = pattern.sub(_replace_kv, current)
        else:
            def _replace_span(_match: re.Match[str]) -> str:
                nonlocal redacted
                redacted = True
                return "[REDACTED]"

            current = pattern.sub(_replace_span, current)

    for pattern in _SECRET_VALUE_PATTERNS:
        def _replace_crypto(_match: re.Match[str]) -> str:
            nonlocal redacted
            redacted = True
            return "[REDACTED]"

        current = pattern.sub(_replace_crypto, current)

    return current, redacted


def compute_content_hash(title: str | None, content: str) -> str:
    """Compute SHA-256 hex digest of normalized memory title + content."""
    norm_title = " ".join((title or "").strip().lower().split())
    norm_content = " ".join(content.strip().split())
    canonical = f"{norm_title}\n{norm_content}".encode()
    return hashlib.sha256(canonical).hexdigest()


def _resolve_embedding_provider(
    *,
    settings: Settings,
    provider_registry: ProviderRegistry,
) -> LLMProvider | None:
    """Resolve the active embedding provider without crashing if unconfigured."""
    try:
        provider = provider_registry.get(settings.llm_default_provider)
    except KeyError:
        return None
    scope = getattr(provider, "deployment_scope", "unknown")
    if scope == "test" and settings.app_env != "test":
        return None
    if scope not in ("local", "cloud", "test"):
        return None
    return provider


def _is_cloud_embedding_permitted(
    *,
    provider: LLMProvider,
    settings: Settings,
    user_data_sharing_opt_in: bool,
) -> bool:
    scope = getattr(provider, "deployment_scope", "unknown")
    if scope == "local":
        return True
    if scope in ("cloud", "test"):
        return bool(settings.memory_cloud_embeddings_enabled and user_data_sharing_opt_in)
    return False


class EmbeddingService:
    """Enforces ATLAS cloud-embedding privacy policies before calling any provider."""

    @staticmethod
    async def embed_text(
        text: str,
        *,
        data_classification: DataClassification,
        user_data_sharing_opt_in: bool,
        settings: Settings,
        provider_registry: ProviderRegistry,
    ) -> EmbeddingResult:
        provider = _resolve_embedding_provider(
            settings=settings, provider_registry=provider_registry
        )
        if provider is None:
            return EmbeddingResult(vector=None, status="skipped_policy")

        scope = getattr(provider, "deployment_scope", "unknown")
        # Fail-closed gate: confidential and local_private NEVER leave the machine.
        if data_classification in CLOUD_BLOCKED_CLASSIFICATIONS and scope != "local":
            return EmbeddingResult(vector=None, status="skipped_policy")

        if not _is_cloud_embedding_permitted(
            provider=provider,
            settings=settings,
            user_data_sharing_opt_in=user_data_sharing_opt_in,
        ):
            return EmbeddingResult(vector=None, status="skipped_policy")

        scrubbed, _ = scrub_memory_text(text)
        target_dims = settings.memory_embedding_dimensions
        try:
            resp = await asyncio.wait_for(
                provider.embed([scrubbed], output_dimensionality=target_dims),
                timeout=_EMBED_TIMEOUT_SECONDS,
            )
        except (ProviderError, TimeoutError, Exception) as exc:
            logger.warning(
                "memory_embedding_failed",
                provider=provider.provider_name,
                error=type(exc).__name__,
            )
            return EmbeddingResult(
                vector=None,
                status="failed",
                provider=provider.provider_name,
            )

        if not resp.embeddings or len(resp.embeddings[0]) != target_dims:
            logger.warning(
                "memory_embedding_dimension_mismatch",
                provider=resp.provider,
                expected=target_dims,
                actual=len(resp.embeddings[0]) if resp.embeddings else 0,
            )
            return EmbeddingResult(
                vector=None,
                status="failed",
                provider=resp.provider,
                model=resp.model,
                dimensions=len(resp.embeddings[0]) if resp.embeddings else 0,
            )

        return EmbeddingResult(
            vector=[float(v) for v in resp.embeddings[0]],
            status="ready",
            provider=resp.provider,
            model=resp.model,
            dimensions=target_dims,
        )

    @staticmethod
    async def embed_query(
        query: str,
        *,
        allowed_classifications: Sequence[DataClassification],
        user_data_sharing_opt_in: bool,
        settings: Settings,
        provider_registry: ProviderRegistry,
    ) -> EmbeddingResult:
        provider = _resolve_embedding_provider(
            settings=settings, provider_registry=provider_registry
        )
        if provider is None:
            return EmbeddingResult(vector=None, status="skipped_policy")

        scope = getattr(provider, "deployment_scope", "unknown")
        if scope != "local" and not any(
            cls in CLOUD_ALLOWED_CLASSIFICATIONS for cls in allowed_classifications
        ):
            # Query targets strictly confidential / local_private data — do not send to cloud.
            return EmbeddingResult(vector=None, status="skipped_policy")

        if not _is_cloud_embedding_permitted(
            provider=provider,
            settings=settings,
            user_data_sharing_opt_in=user_data_sharing_opt_in,
        ):
            return EmbeddingResult(vector=None, status="skipped_policy")

        scrubbed, _ = scrub_memory_text(query)
        target_dims = settings.memory_embedding_dimensions
        try:
            resp = await asyncio.wait_for(
                provider.embed([scrubbed], output_dimensionality=target_dims),
                timeout=_EMBED_TIMEOUT_SECONDS,
            )
        except (ProviderError, TimeoutError, Exception) as exc:
            logger.warning(
                "memory_query_embedding_failed",
                provider=provider.provider_name,
                error=type(exc).__name__,
            )
            return EmbeddingResult(
                vector=None,
                status="failed",
                provider=provider.provider_name,
            )

        if not resp.embeddings or len(resp.embeddings[0]) != target_dims:
            return EmbeddingResult(
                vector=None,
                status="failed",
                provider=resp.provider,
                model=resp.model,
                dimensions=len(resp.embeddings[0]) if resp.embeddings else 0,
            )

        return EmbeddingResult(
            vector=[float(v) for v in resp.embeddings[0]],
            status="ready",
            provider=resp.provider,
            model=resp.model,
            dimensions=target_dims,
        )
