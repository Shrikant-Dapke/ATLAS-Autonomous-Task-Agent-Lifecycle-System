"""Deterministic mock LLM provider for offline tests and CI baselines."""

import hashlib
import json
from typing import Any

from pydantic import ValidationError as PydanticValidationError

from atlas.providers.base import (
    EmbeddingResponse,
    LLMProvider,
    LLMRequest,
    LLMResponse,
    ProviderHealth,
    SchemaT,
    TokenUsage,
)
from atlas.providers.errors import ProviderValidationError


class MockLLMProvider(LLMProvider):
    """Deterministic in-memory provider implementing the full LLMProvider contract."""

    provider_name = "mock"
    deployment_scope = "test"

    def __init__(
        self,
        *,
        default_model: str = "mock-model-v1",
        text_response: str = "Mock ATLAS response",
        raw_structured_json: str | None = None,
        structured_payload: dict[str, Any] | None = None,
        embedding_dim: int = 8,
    ) -> None:
        self._default_model = default_model
        self._text_response = text_response
        self._raw_structured_json = raw_structured_json
        self._structured_payload = structured_payload
        self._embedding_dim = embedding_dim

    async def generate(self, request: LLMRequest) -> LLMResponse:
        model = request.model or self._default_model
        prompt_tokens = sum(len(m.content.split()) for m in request.messages)
        completion_tokens = len(self._text_response.split())
        return LLMResponse(
            provider=self.provider_name,
            model=model,
            content=self._text_response,
            structured_output=None,
            usage=TokenUsage(
                prompt_tokens=prompt_tokens,
                completion_tokens=completion_tokens,
                total_tokens=prompt_tokens + completion_tokens,
            ),
            latency_ms=1.0,
            finish_reason="stop",
        )

    async def generate_structured(
        self, request: LLMRequest, schema: type[SchemaT]
    ) -> LLMResponse:
        model = request.model or self._default_model
        try:
            if self._raw_structured_json is not None:
                parsed = schema.model_validate_json(self._raw_structured_json)
                raw_text = self._raw_structured_json
            elif self._structured_payload is not None:
                parsed = schema.model_validate(self._structured_payload)
                raw_text = parsed.model_dump_json()
            else:
                raise ProviderValidationError(
                    self.provider_name,
                    "MockLLMProvider has no structured_payload or raw_structured_json configured",
                )
        except PydanticValidationError as exc:
            raise ProviderValidationError(
                self.provider_name,
                f"Structured output failed schema validation: {exc}",
            ) from exc

        prompt_tokens = sum(len(m.content.split()) for m in request.messages)
        completion_tokens = max(1, len(raw_text.split()))
        return LLMResponse(
            provider=self.provider_name,
            model=model,
            content=raw_text,
            structured_output=parsed,
            usage=TokenUsage(
                prompt_tokens=prompt_tokens,
                completion_tokens=completion_tokens,
                total_tokens=prompt_tokens + completion_tokens,
            ),
            latency_ms=1.0,
            finish_reason="stop",
        )

    async def embed(
        self,
        texts: list[str],
        model: str | None = None,
        *,
        output_dimensionality: int | None = None,
    ) -> EmbeddingResponse:
        dims = output_dimensionality or self._embedding_dim
        vectors: list[list[float]] = []
        for text in texts:
            digest = hashlib.sha256(text.encode("utf-8")).digest()
            vec = [round(digest[i % len(digest)] / 255.0, 6) for i in range(dims)]
            vectors.append(vec)
        return EmbeddingResponse(
            provider=self.provider_name,
            model=model or f"{self._default_model}-embed",
            embeddings=vectors,
            dimensions=dims,
            latency_ms=0.5,
        )

    async def health_check(self) -> ProviderHealth:
        return ProviderHealth(
            provider=self.provider_name,
            healthy=True,
            latency_ms=0.1,
            detail=json.dumps({"default_model": self._default_model}),
        )
