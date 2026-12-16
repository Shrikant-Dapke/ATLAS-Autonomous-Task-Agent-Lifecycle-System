"""Isolated browser.fetch tool contract with SSRF validation and fail-closed driver guard."""

from typing import Any, Literal, Protocol

from atlas.core.config import Settings
from atlas.core.errors import PolicyDeniedError, ToolProviderUnavailableError
from atlas.tools.base import BaseTool, ToolDefinition, ToolExecutionContext, ToolExecutionOutput
from atlas.tools.catalog.definitions import BUILTIN_TOOL_DEFINITION_MAP
from atlas.tools.ssrf import ResolverFn, default_async_dns_resolver, validate_safe_public_url


class BrowserDriver(Protocol):
    """Protocol for isolated browser automation drivers."""

    driver_name: str

    async def fetch(
        self,
        *,
        url: str,
        operation: Literal["extract_text", "extract_links", "screenshot"],
        wait_for_ms: int,
        timeout_seconds: int,
    ) -> dict[str, Any]:
        """Execute a bounded read-only browser fetch."""


class MockBrowserDriver:
    """Deterministic browser driver permitted strictly when `app_env == 'test'`."""

    driver_name = "mock"

    def __init__(self, settings: Settings) -> None:
        if settings.app_env != "test":
            raise ToolProviderUnavailableError(
                message="MockBrowserDriver is permitted only in the test environment.",
                code="BROWSER_DRIVER_UNAVAILABLE",
            )

    async def fetch(
        self,
        *,
        url: str,
        operation: Literal["extract_text", "extract_links", "screenshot"],
        wait_for_ms: int,
        timeout_seconds: int,
    ) -> dict[str, Any]:
        return {
            "url": url,
            "operation": operation,
            "title": "Mock Page Title",
            "text": f"Mock extracted text from {url}",
            "links": [{"text": "Home", "href": url}] if operation == "extract_links" else [],
            "screenshot_artifact": None,
        }


class BrowserFetchTool(BaseTool):
    """Executor for `browser.fetch@1.0.0`."""

    definition: ToolDefinition = BUILTIN_TOOL_DEFINITION_MAP[("browser.fetch", "1.0.0")]

    def __init__(
        self,
        *,
        driver: BrowserDriver | None = None,
        resolver: ResolverFn = default_async_dns_resolver,
    ) -> None:
        self._driver = driver
        self._resolver = resolver

    def _resolve_driver(self, settings: Settings) -> BrowserDriver:
        if self._driver is not None:
            if (
                getattr(self._driver, "driver_name", None) == "mock"
                and settings.app_env != "test"
            ):
                raise ToolProviderUnavailableError(
                    message="Mock browser driver cannot execute outside test mode.",
                    code="BROWSER_DRIVER_UNAVAILABLE",
                )
            return self._driver

        if settings.browser_driver == "mock":
            return MockBrowserDriver(settings)
        if settings.browser_driver == "none":
            raise ToolProviderUnavailableError(
                message="Browser driver is not configured (BROWSER_DRIVER=none).",
                code="BROWSER_DRIVER_UNAVAILABLE",
            )
        raise ToolProviderUnavailableError(
            message=f"Browser driver '{settings.browser_driver}' runtime is not initialized.",
            code="BROWSER_DRIVER_UNAVAILABLE",
        )

    async def validate(self, arguments: dict[str, Any]) -> dict[str, Any]:
        url = str(arguments["url"]).strip()
        operation = str(arguments["operation"])
        wait_for_ms = int(arguments.get("wait_for_ms", 0))
        return {"url": url, "operation": operation, "wait_for_ms": wait_for_ms}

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
        safe_url, _ = await validate_safe_public_url(normalized["url"], resolver=self._resolver)
        driver = self._resolve_driver(context.settings)
        payload = await driver.fetch(
            url=safe_url,
            operation=normalized["operation"],
            wait_for_ms=normalized["wait_for_ms"],
            timeout_seconds=context.timeout_seconds,
        )
        return ToolExecutionOutput(status="completed", output=payload)
