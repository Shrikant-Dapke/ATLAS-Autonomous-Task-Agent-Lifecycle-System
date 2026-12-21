"""Provider-agnostic LLM contracts and abstract base interface."""

from abc import ABC, abstractmethod
from typing import Any, Literal, TypeVar

from pydantic import BaseModel, Field

SchemaT = TypeVar("SchemaT", bound=BaseModel)


class LLMMessage(BaseModel):
    """Single conversation message sent to a model provider."""

    role: Literal["system", "user", "assistant"]
    content: str = Field(min_length=1)


class LLMRequest(BaseModel):
    """Normalized model inference request."""

    messages: list[LLMMessage] = Field(min_length=1)
    model: str | None = None
    system_prompt: str | None = None
    temperature: float = Field(default=0.2, ge=0.0, le=2.0)
    max_tokens: int | None = Field(default=None, ge=1)
    metadata: dict[str, Any] = Field(default_factory=dict)


class TokenUsage(BaseModel):
    """Token consumption metrics returned by a provider."""

    prompt_tokens: int = 0
    completion_tokens: int = 0
    total_tokens: int = 0


class LLMResponse(BaseModel):
    """Normalized model inference response (Section 11.1)."""

    provider: str
    model: str
    content: str
    structured_output: Any | None = None
    usage: TokenUsage = Field(default_factory=TokenUsage)
    latency_ms: float = 0.0
    finish_reason: str | None = None
    error: str | None = None


class EmbeddingResponse(BaseModel):
    """Normalized embedding response."""

    provider: str
    model: str
    embeddings: list[list[float]]
    dimensions: int
    latency_ms: float = 0.0


class ProviderHealth(BaseModel):
    """Provider readiness and connectivity report."""

    provider: str
    healthy: bool
    latency_ms: float = 0.0
    detail: str | None = None


class LLMProvider(ABC):
    """Abstract interface implemented by all ATLAS LLM provider adapters."""

    provider_name: str
    deployment_scope: Literal["local", "cloud", "test", "unknown"] = "unknown"

    @abstractmethod
    async def generate(self, request: LLMRequest) -> LLMResponse:
        """Generate a free-form text completion."""

    @abstractmethod
    async def generate_structured(
        self, request: LLMRequest, schema: type[SchemaT]
    ) -> LLMResponse:
        """Generate and validate a response conforming to `schema`."""

    @abstractmethod
    async def embed(
        self,
        texts: list[str],
        model: str | None = None,
        *,
        output_dimensionality: int | None = None,
    ) -> EmbeddingResponse:
        """Generate dense vector embeddings for `texts`."""

    @abstractmethod
    async def health_check(self) -> ProviderHealth:
        """Verify provider configuration and reachability."""
