"""Opt-in live Gemini embedding and memory-extraction integration smoke tests.

Skipped by default in CI and local regression runs. To run explicitly:
    $env:ATLAS_RUN_LIVE_GEMINI_TESTS = "1"
    uv run --directory apps/backend pytest -v tests/integration/test_gemini_live_opt_in.py
"""

from __future__ import annotations

import os

import pytest

from atlas.core.config import Settings
from atlas.memory.extraction import ExtractedMemoryBatch
from atlas.providers import GeminiAdapter, LLMMessage, LLMRequest


def _require_live_gemini_opt_in() -> tuple[Settings, str]:
    if os.getenv("ATLAS_RUN_LIVE_GEMINI_TESTS", "").strip() != "1":
        pytest.skip(
            "Set ATLAS_RUN_LIVE_GEMINI_TESTS=1 to run opt-in live Gemini tests."
        )
    settings = Settings()
    api_key = os.getenv("GEMINI_API_KEY", "").strip() or settings.gemini_api_key.strip()
    if not api_key:
        pytest.skip("GEMINI_API_KEY is not configured.")
    return settings, api_key


@pytest.mark.integration
@pytest.mark.live_llm
@pytest.mark.asyncio
async def test_live_gemini_embedding_768_dimensions_opt_in() -> None:
    settings, api_key = _require_live_gemini_opt_in()
    adapter = GeminiAdapter(
        api_key=api_key,
        default_model=settings.gemini_default_model,
        embedding_model=settings.gemini_embedding_model,
        embedding_dimensions=768,
    )
    res = await adapter.embed(
        ["ATLAS hybrid memory retrieval smoke test."],
        output_dimensionality=768,
    )
    assert res.provider == "gemini"
    assert res.model == settings.gemini_embedding_model
    assert len(res.embeddings) == 1
    assert res.dimensions == 768
    assert len(res.embeddings[0]) == 768


@pytest.mark.integration
@pytest.mark.live_llm
@pytest.mark.asyncio
async def test_live_gemini_structured_extraction_opt_in() -> None:
    settings, api_key = _require_live_gemini_opt_in()
    adapter = GeminiAdapter(
        api_key=api_key,
        default_model=settings.gemini_default_model,
    )
    req = LLMRequest(
        messages=[
            LLMMessage(
                role="user",
                content=(
                    "Extract durable memory candidates as JSON matching the schema. "
                    "Task summary: Completed release verification. Always check canary "
                    "error rates for 15 minutes before full rollout."
                ),
            )
        ]
    )
    res = await adapter.generate_structured(req, ExtractedMemoryBatch)
    assert isinstance(res.structured_output, ExtractedMemoryBatch)
    assert res.provider == "gemini"
