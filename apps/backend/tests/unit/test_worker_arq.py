"""Unit tests for ARQ worker lifecycle hooks and settings."""

from typing import Any

import pytest

from atlas.workers.settings import (
    WorkerSettings,
    build_redis_settings,
    health_ping_job,
    on_shutdown,
    on_startup,
)


@pytest.mark.asyncio
async def test_arq_worker_lifecycle_hooks_and_health_job() -> None:
    ctx: dict[str, Any] = {}
    await on_startup(ctx)
    res = await health_ping_job(ctx, payload="cycle2")
    assert res == {"status": "ok", "echo": "cycle2"}
    await on_shutdown(ctx)

    redis_settings = build_redis_settings("redis://localhost:6379/2")
    assert redis_settings.host == "localhost"
    assert redis_settings.port == 6379
    assert redis_settings.database == 2
    assert health_ping_job in WorkerSettings.functions
