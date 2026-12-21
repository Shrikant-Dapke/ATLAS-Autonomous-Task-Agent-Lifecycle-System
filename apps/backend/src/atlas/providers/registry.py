"""Provider registry keeping ATLAS provider-agnostic for Gemini, Mock, and future adapters."""

from atlas.core.config import Settings
from atlas.providers.base import LLMProvider
from atlas.providers.gemini import GeminiAdapter
from atlas.providers.mock import MockLLMProvider


class ProviderRegistry:
    """Registry mapping provider names to configured LLMProvider instances."""

    def __init__(self) -> None:
        self._providers: dict[str, LLMProvider] = {}

    def register(self, provider: LLMProvider) -> None:
        self._providers[provider.provider_name] = provider

    def get(self, name: str) -> LLMProvider:
        if name not in self._providers:
            raise KeyError(f"LLM provider '{name}' is not registered")
        return self._providers[name]

    def list_names(self) -> list[str]:
        return sorted(self._providers.keys())


def create_default_provider_registry(settings: Settings) -> ProviderRegistry:
    """Create the M1 provider registry (Gemini + Mock; extensible for Ollama/OpenAI/Anthropic)."""
    registry = ProviderRegistry()
    registry.register(MockLLMProvider())
    registry.register(
        GeminiAdapter(
            api_key=settings.gemini_api_key,
            default_model=settings.gemini_default_model,
            embedding_model=settings.gemini_embedding_model,
            embedding_dimensions=settings.memory_embedding_dimensions,
        )
    )
    return registry
