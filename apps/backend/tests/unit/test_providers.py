"""Unit tests for LLMProvider abstraction, MockLLMProvider, GeminiAdapter, and Registry."""

from types import SimpleNamespace

import pytest
from google.genai import errors as genai_errors
from pydantic import BaseModel, Field

from atlas.core.config import (
    DEFAULT_EMBEDDING_DIMENSIONS,
    DEFAULT_GEMINI_EMBEDDING_MODEL,
    DEFAULT_GEMINI_MODEL,
    Settings,
)
from atlas.providers import (
    GeminiAdapter,
    LLMMessage,
    LLMRequest,
    MockLLMProvider,
    create_default_provider_registry,
)
from atlas.providers.errors import (
    ProviderAuthError,
    ProviderRateLimitError,
    ProviderValidationError,
)


class SamplePlanStep(BaseModel):
    step_id: str
    summary: str
    estimated_seconds: int = Field(ge=1)


class _FakeAsyncModels:
    def __init__(self) -> None:
        self.last_call: dict[str, object] = {}
        self.next_text: str = "Hello from Gemini"
        self.next_error: Exception | None = None
        self.next_embeddings: list[list[float]] = [[0.1, 0.2, 0.3]]

    async def generate_content(self, *, model: str, contents: object, config: object) -> object:
        self.last_call = {"model": model, "contents": contents, "config": config}
        if self.next_error is not None:
            raise self.next_error
        return SimpleNamespace(
            text=self.next_text,
            usage_metadata=SimpleNamespace(
                prompt_token_count=12,
                candidates_token_count=8,
                total_token_count=20,
            ),
            candidates=[SimpleNamespace(finish_reason="STOP")],
        )

    async def embed_content(
        self, *, model: str, contents: object, config: object | None = None
    ) -> object:
        self.last_call = {"model": model, "contents": contents, "config": config}
        if self.next_error is not None:
            raise self.next_error
        return SimpleNamespace(
            embeddings=[SimpleNamespace(values=vec) for vec in self.next_embeddings]
        )

    async def get(self, *, model: str) -> object:
        if self.next_error is not None:
            raise self.next_error
        return SimpleNamespace(name=model)


class _FakeGeminiClient:
    def __init__(self, models: _FakeAsyncModels) -> None:
        self.aio = SimpleNamespace(models=models)


@pytest.mark.asyncio
async def test_mock_provider_generate_structured_embed_and_health() -> None:
    provider = MockLLMProvider(
        structured_payload={
            "step_id": "step-1",
            "summary": "Inspect logs",
            "estimated_seconds": 15,
        }
    )
    req = LLMRequest(messages=[LLMMessage(role="user", content="Create one step")])

    gen = await provider.generate(req)
    assert gen.provider == "mock"
    assert gen.usage.total_tokens > 0

    structured = await provider.generate_structured(req, SamplePlanStep)
    assert isinstance(structured.structured_output, SamplePlanStep)
    assert structured.structured_output.step_id == "step-1"

    emb = await provider.embed(["hello world"])
    assert emb.dimensions == 8
    assert len(emb.embeddings[0]) == 8

    emb_768 = await provider.embed(["hello world"], output_dimensionality=768)
    assert emb_768.dimensions == 768
    assert len(emb_768.embeddings[0]) == 768

    health = await provider.health_check()
    assert health.healthy is True


@pytest.mark.asyncio
async def test_mock_provider_raises_validation_error_on_bad_schema() -> None:
    provider = MockLLMProvider(raw_structured_json='{"step_id": "s1", "estimated_seconds": -5}')
    req = LLMRequest(messages=[LLMMessage(role="user", content="Invalid")])

    with pytest.raises(ProviderValidationError):
        await provider.generate_structured(req, SamplePlanStep)


@pytest.mark.asyncio
async def test_gemini_adapter_generate_and_structured_output() -> None:
    models = _FakeAsyncModels()
    models.next_text = '{"step_id": "g-1", "summary": "Verify schema", "estimated_seconds": 30}'
    adapter = GeminiAdapter(
        api_key="test-key",
        default_model=DEFAULT_GEMINI_MODEL,
        client=_FakeGeminiClient(models),
    )

    req = LLMRequest(
        system_prompt="Be precise.",
        messages=[LLMMessage(role="user", content="Return a step")],
    )
    res = await adapter.generate_structured(req, SamplePlanStep)
    assert res.provider == "gemini"
    assert res.model == DEFAULT_GEMINI_MODEL
    assert isinstance(res.structured_output, SamplePlanStep)
    assert res.structured_output.estimated_seconds == 30
    assert res.usage.total_tokens == 20
    assert models.last_call["config"].response_mime_type == "application/json"
    assert models.last_call["config"].response_schema is SamplePlanStep

    emb = await adapter.embed(["atlas memory"])
    assert emb.model == DEFAULT_GEMINI_EMBEDDING_MODEL
    assert DEFAULT_GEMINI_EMBEDDING_MODEL == "gemini-embedding-001"
    assert models.last_call["model"] == "gemini-embedding-001"
    assert models.last_call["config"].output_dimensionality == DEFAULT_EMBEDDING_DIMENSIONS
    assert emb.dimensions == 3
    assert emb.embeddings == [[0.1, 0.2, 0.3]]

    await adapter.embed(["atlas memory"], output_dimensionality=512)
    assert models.last_call["config"].output_dimensionality == 512

    health = await adapter.health_check()
    assert health.healthy is True


@pytest.mark.asyncio
async def test_gemini_adapter_error_mapping_and_invalid_json() -> None:
    models = _FakeAsyncModels()
    adapter = GeminiAdapter(api_key="test-key", client=_FakeGeminiClient(models))
    req = LLMRequest(messages=[LLMMessage(role="user", content="Test")])

    models.next_text = "not-json"
    with pytest.raises(ProviderValidationError):
        await adapter.generate_structured(req, SamplePlanStep)

    models.next_error = genai_errors.APIError(401, {"error": {"message": "bad key"}}, None)
    with pytest.raises(ProviderAuthError):
        await adapter.generate(req)

    models.next_error = genai_errors.APIError(429, {"error": {"message": "quota"}}, None)
    with pytest.raises(ProviderRateLimitError):
        await adapter.generate(req)


def test_default_provider_registry_contains_mock_and_gemini() -> None:
    registry = create_default_provider_registry(Settings(gemini_api_key="abc"))
    assert registry.list_names() == ["gemini", "mock"]
