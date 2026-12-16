"""Optional live Gemini integration test (runs when GEMINI_API_KEY is configured)."""

import os

import pytest
from pydantic import BaseModel

from atlas.core.config import Settings
from atlas.providers import GeminiAdapter, LLMMessage, LLMRequest


class LivePingSchema(BaseModel):
    status: str
    number: int


@pytest.mark.live_llm
@pytest.mark.asyncio
async def test_gemini_live_structured_output() -> None:
    settings = Settings()
    api_key = os.getenv("GEMINI_API_KEY", "").strip() or settings.gemini_api_key.strip()
    if not api_key:
        pytest.skip("GEMINI_API_KEY not set; skipping live Gemini API test")

    adapter = GeminiAdapter(
        api_key=api_key,
        default_model=settings.gemini_default_model,
    )
    req = LLMRequest(
        messages=[
            LLMMessage(
                role="user",
                content="Respond with JSON where status is 'ok' and number is 42.",
            )
        ]
    )
    result = await adapter.generate_structured(req, LivePingSchema)
    assert isinstance(result.structured_output, LivePingSchema)
    assert result.provider == "gemini"
    assert result.model == settings.gemini_default_model
