"""Google Gemini LLM provider adapter implementing ATLAS LLMProvider."""

import time
from typing import Any

from google import genai
from google.genai import errors as genai_errors
from google.genai import types as genai_types
from pydantic import ValidationError as PydanticValidationError

from atlas.core.config import (
    DEFAULT_EMBEDDING_DIMENSIONS,
    DEFAULT_GEMINI_EMBEDDING_MODEL,
    DEFAULT_GEMINI_MODEL,
)
from atlas.providers.base import (
    EmbeddingResponse,
    LLMProvider,
    LLMRequest,
    LLMResponse,
    ProviderHealth,
    SchemaT,
    TokenUsage,
)
from atlas.providers.errors import (
    ProviderAuthError,
    ProviderRateLimitError,
    ProviderUnavailableError,
    ProviderValidationError,
)


class GeminiAdapter(LLMProvider):
    """Provider adapter for Google Gemini via the `google-genai` async SDK."""

    provider_name = "gemini"
    deployment_scope = "cloud"

    def __init__(
        self,
        *,
        api_key: str,
        default_model: str = DEFAULT_GEMINI_MODEL,
        embedding_model: str = DEFAULT_GEMINI_EMBEDDING_MODEL,
        embedding_dimensions: int = DEFAULT_EMBEDDING_DIMENSIONS,
        client: Any | None = None,
    ) -> None:
        self._api_key = api_key
        self._default_model = default_model
        self._embedding_model = embedding_model
        self._embedding_dimensions = embedding_dimensions
        self._client = client

    def _get_client(self) -> Any:
        if self._client is not None:
            return self._client
        if not self._api_key:
            raise ProviderAuthError(
                self.provider_name,
                "GEMINI_API_KEY is not configured.",
                status_code=401,
            )
        self._client = genai.Client(api_key=self._api_key)
        return self._client

    @staticmethod
    def _build_contents(request: LLMRequest) -> list[genai_types.Content]:
        contents: list[genai_types.Content] = []
        for msg in request.messages:
            if msg.role == "system":
                continue
            role = "model" if msg.role == "assistant" else "user"
            contents.append(
                genai_types.Content(
                    role=role,
                    parts=[genai_types.Part.from_text(text=msg.content)],
                )
            )
        if not contents:
            contents.append(
                genai_types.Content(
                    role="user",
                    parts=[genai_types.Part.from_text(text=request.messages[0].content)],
                )
            )
        return contents

    @staticmethod
    def _extract_system_instruction(request: LLMRequest) -> str | None:
        system_parts = [msg.content for msg in request.messages if msg.role == "system"]
        if request.system_prompt:
            system_parts.insert(0, request.system_prompt)
        return "\n\n".join(system_parts) if system_parts else None

    @staticmethod
    def _extract_usage(response: Any) -> TokenUsage:
        usage = getattr(response, "usage_metadata", None)
        if usage is None:
            return TokenUsage()
        prompt_tokens = int(getattr(usage, "prompt_token_count", 0) or 0)
        completion_tokens = int(getattr(usage, "candidates_token_count", 0) or 0)
        total_tokens = int(getattr(usage, "total_token_count", 0) or 0)
        if total_tokens == 0:
            total_tokens = prompt_tokens + completion_tokens
        return TokenUsage(
            prompt_tokens=prompt_tokens,
            completion_tokens=completion_tokens,
            total_tokens=total_tokens,
        )

    @staticmethod
    def _extract_finish_reason(response: Any) -> str | None:
        candidates = getattr(response, "candidates", None) or []
        if not candidates:
            return None
        reason = getattr(candidates[0], "finish_reason", None)
        return str(reason) if reason is not None else None

    def _map_api_error(self, exc: genai_errors.APIError) -> Exception:
        code = getattr(exc, "code", None)
        message = str(exc)
        if code in (401, 403):
            return ProviderAuthError(self.provider_name, message, status_code=code)
        if code == 429:
            return ProviderRateLimitError(self.provider_name, message, status_code=code)
        return ProviderUnavailableError(self.provider_name, message, status_code=code)

    async def generate(self, request: LLMRequest) -> LLMResponse:
        client = self._get_client()
        model = request.model or self._default_model
        config = genai_types.GenerateContentConfig(
            temperature=request.temperature,
            max_output_tokens=request.max_tokens,
            system_instruction=self._extract_system_instruction(request),
        )
        started = time.perf_counter()
        try:
            response = await client.aio.models.generate_content(
                model=model,
                contents=self._build_contents(request),
                config=config,
            )
        except genai_errors.APIError as exc:
            raise self._map_api_error(exc) from exc
        except Exception as exc:
            raise ProviderUnavailableError(self.provider_name, str(exc)) from exc

        latency_ms = round((time.perf_counter() - started) * 1000, 2)
        text = getattr(response, "text", None) or ""
        return LLMResponse(
            provider=self.provider_name,
            model=model,
            content=text,
            structured_output=None,
            usage=self._extract_usage(response),
            latency_ms=latency_ms,
            finish_reason=self._extract_finish_reason(response),
        )

    async def generate_structured(
        self, request: LLMRequest, schema: type[SchemaT]
    ) -> LLMResponse:
        client = self._get_client()
        model = request.model or self._default_model
        config = genai_types.GenerateContentConfig(
            temperature=request.temperature,
            max_output_tokens=request.max_tokens,
            system_instruction=self._extract_system_instruction(request),
            response_mime_type="application/json",
            response_schema=schema,
        )
        started = time.perf_counter()
        try:
            response = await client.aio.models.generate_content(
                model=model,
                contents=self._build_contents(request),
                config=config,
            )
        except genai_errors.APIError as exc:
            raise self._map_api_error(exc) from exc
        except Exception as exc:
            raise ProviderUnavailableError(self.provider_name, str(exc)) from exc

        latency_ms = round((time.perf_counter() - started) * 1000, 2)
        raw_text = getattr(response, "text", None) or ""
        if not raw_text:
            raise ProviderValidationError(
                self.provider_name,
                "Gemini returned empty response for structured output.",
            )

        try:
            validated = schema.model_validate_json(raw_text)
        except PydanticValidationError as exc:
            raise ProviderValidationError(
                self.provider_name,
                f"Gemini structured output failed Pydantic validation: {exc}",
            ) from exc

        return LLMResponse(
            provider=self.provider_name,
            model=model,
            content=raw_text,
            structured_output=validated,
            usage=self._extract_usage(response),
            latency_ms=latency_ms,
            finish_reason=self._extract_finish_reason(response),
        )

    async def embed(
        self,
        texts: list[str],
        model: str | None = None,
        *,
        output_dimensionality: int | None = None,
    ) -> EmbeddingResponse:
        client = self._get_client()
        target_model = model or self._embedding_model
        target_dims = output_dimensionality or self._embedding_dimensions
        config = genai_types.EmbedContentConfig(output_dimensionality=target_dims)
        started = time.perf_counter()
        try:
            response = await client.aio.models.embed_content(
                model=target_model,
                contents=texts,
                config=config,
            )
        except genai_errors.APIError as exc:
            raise self._map_api_error(exc) from exc
        except Exception as exc:
            raise ProviderUnavailableError(self.provider_name, str(exc)) from exc

        latency_ms = round((time.perf_counter() - started) * 1000, 2)
        raw_embeddings = getattr(response, "embeddings", None) or []
        vectors = [list(getattr(item, "values", []) or []) for item in raw_embeddings]
        dims = len(vectors[0]) if vectors else 0
        return EmbeddingResponse(
            provider=self.provider_name,
            model=target_model,
            embeddings=vectors,
            dimensions=dims,
            latency_ms=latency_ms,
        )

    async def health_check(self) -> ProviderHealth:
        if self._client is None and not self._api_key:
            return ProviderHealth(
                provider=self.provider_name,
                healthy=False,
                detail="GEMINI_API_KEY is not configured.",
            )
        started = time.perf_counter()
        try:
            client = self._get_client()
            await client.aio.models.get(model=self._default_model)
            latency_ms = round((time.perf_counter() - started) * 1000, 2)
            return ProviderHealth(
                provider=self.provider_name,
                healthy=True,
                latency_ms=latency_ms,
                detail=f"Model {self._default_model} reachable",
            )
        except Exception as exc:
            latency_ms = round((time.perf_counter() - started) * 1000, 2)
            return ProviderHealth(
                provider=self.provider_name,
                healthy=False,
                latency_ms=latency_ms,
                detail=str(exc),
            )
