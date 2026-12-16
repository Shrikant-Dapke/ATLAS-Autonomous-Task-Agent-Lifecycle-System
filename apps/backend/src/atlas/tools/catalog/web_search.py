"""Remote web.search tool with pluggable search providers and fail-closed defaults."""

from typing import Any, Protocol

from atlas.core.config import Settings
from atlas.core.errors import PolicyDeniedError, ToolProviderUnavailableError
from atlas.tools.base import BaseTool, ToolDefinition, ToolExecutionContext, ToolExecutionOutput
from atlas.tools.catalog.definitions import BUILTIN_TOOL_DEFINITION_MAP


class SearchProvider(Protocol):
    """Protocol for web search backends."""

    provider_name: str

    async def search(self, query: str, *, max_results: int) -> list[dict[str, str]]:
        """Execute a web search and return normalized `{title, url, snippet}` records."""


class MockSearchProvider:
    """Deterministic search provider permitted strictly when `app_env == 'test'`."""

    provider_name = "mock"

    def __init__(self, settings: Settings, results: list[dict[str, str]] | None = None) -> None:
        if settings.app_env != "test":
            raise ToolProviderUnavailableError(
                message="MockSearchProvider is permitted only in the test environment.",
                code="TOOL_PROVIDER_UNAVAILABLE",
            )
        self._results = results

    async def search(self, query: str, *, max_results: int) -> list[dict[str, str]]:
        if self._results is not None:
            return self._results[:max_results]
        return [
            {
                "title": f"Result {idx + 1} for {query}",
                "url": f"https://example.com/search/{idx + 1}",
                "snippet": f"Deterministic mock search snippet for {query}.",
            }
            for idx in range(min(max_results, 3))
        ]


class WebSearchTool(BaseTool):
    """Executor for `web.search@1.0.0`."""

    definition: ToolDefinition = BUILTIN_TOOL_DEFINITION_MAP[("web.search", "1.0.0")]

    def __init__(self, provider: SearchProvider | None = None) -> None:
        self._provider = provider

    def _resolve_provider(self, settings: Settings) -> SearchProvider:
        if self._provider is not None:
            if (
                getattr(self._provider, "provider_name", None) == "mock"
                and settings.app_env != "test"
            ):
                raise ToolProviderUnavailableError(
                    message="Mock search provider cannot execute outside test mode.",
                    code="TOOL_PROVIDER_UNAVAILABLE",
                )
            return self._provider

        if settings.web_search_provider == "mock":
            return MockSearchProvider(settings)
        if settings.web_search_provider == "none":
            raise ToolProviderUnavailableError(
                message="Web search provider is not configured (WEB_SEARCH_PROVIDER=none).",
                code="TOOL_PROVIDER_UNAVAILABLE",
            )
        raise ToolProviderUnavailableError(
            message=(
                f"Web search provider '{settings.web_search_provider}' adapter is not initialized."
            ),
            code="TOOL_PROVIDER_UNAVAILABLE",
        )

    async def validate(self, arguments: dict[str, Any]) -> dict[str, Any]:
        query = str(arguments["query"]).strip()
        max_results = int(arguments.get("max_results", 5))
        return {"query": query, "max_results": max_results}

    async def execute(
        self, arguments: dict[str, Any], context: ToolExecutionContext
    ) -> ToolExecutionOutput:
        if context.resolved_target not in self.definition.allowed_targets:
            raise PolicyDeniedError(
                message=(
                    f"Tool '{self.definition.name}' cannot run on target "
                    f"'{context.resolved_target.value}'."
                ),
                code="TARGET_NOT_ALLOWED",
            )
        normalized = await self.validate(arguments)
        provider = self._resolve_provider(context.settings)
        results = await provider.search(
            normalized["query"], max_results=normalized["max_results"]
        )
        return ToolExecutionOutput(
            status="completed",
            output={
                "query": normalized["query"],
                "provider": provider.provider_name,
                "results": results[: normalized["max_results"]],
            },
        )
