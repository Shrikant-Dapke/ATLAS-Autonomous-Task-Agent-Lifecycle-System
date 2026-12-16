"""Sandbox driver protocol and test-only fake driver."""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import Protocol, runtime_checkable

from atlas.core.config import Settings
from atlas.core.errors import SandboxUnavailableError
from atlas.sandbox.models import SandboxResult, SandboxSpec

FakeHandler = Callable[[SandboxSpec], SandboxResult | Awaitable[SandboxResult]]


@runtime_checkable
class SandboxDriver(Protocol):
    """Protocol implemented by isolated sandbox execution drivers."""

    async def run(self, spec: SandboxSpec) -> SandboxResult:
        """Execute a sandbox specification and return its result."""
        ...


class FakeSandboxDriver:
    """Deterministic in-memory sandbox driver strictly restricted to tests."""

    def __init__(
        self,
        settings: Settings,
        handler: FakeHandler | None = None,
    ) -> None:
        if settings.app_env != "test":
            raise SandboxUnavailableError(
                "FakeSandboxDriver is strictly permitted only when APP_ENV='test'."
            )
        self._settings = settings
        self._handler = handler
        self.recorded_specs: list[SandboxSpec] = []

    async def run(self, spec: SandboxSpec) -> SandboxResult:
        """Execute the configured fake handler after verifying test environment."""
        if self._settings.app_env != "test":
            raise SandboxUnavailableError(
                "FakeSandboxDriver cannot execute outside APP_ENV='test'."
            )
        self.recorded_specs.append(spec)
        if self._handler is not None:
            result = self._handler(spec)
            if isinstance(result, SandboxResult):
                return result
            return await result
        return SandboxResult(exit_code=0, stdout="", stderr="")
