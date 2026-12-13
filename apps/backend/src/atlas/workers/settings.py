"""ARQ background worker configuration for M1 queue connectivity bootstrap."""

from typing import Any

from arq.connections import RedisSettings

from atlas.core.config import get_settings
from atlas.core.logging import configure_logging, get_logger

logger = get_logger(__name__)


async def health_ping_job(ctx: dict[str, Any], payload: str = "ping") -> dict[str, str]:
    """Minimal ARQ job proving Redis + worker execution connectivity."""
    logger.info("arq_health_ping_job", payload=payload)
    return {"status": "ok", "echo": payload}


async def on_startup(ctx: dict[str, Any]) -> None:
    """Worker startup hook."""
    settings = get_settings()
    configure_logging(settings.log_level)
    logger.info("arq_worker_started", env=settings.app_env)


async def on_shutdown(ctx: dict[str, Any]) -> None:
    """Worker shutdown hook."""
    logger.info("arq_worker_stopped")


def build_redis_settings(redis_url: str | None = None) -> RedisSettings:
    """Parse a Redis URL into ARQ RedisSettings."""
    url = redis_url or get_settings().redis_url
    return RedisSettings.from_dsn(url)


class WorkerSettings:
    """ARQ worker entrypoint: `arq atlas.workers.settings.WorkerSettings`."""

    functions = [health_ping_job]
    on_startup = on_startup
    on_shutdown = on_shutdown
    redis_settings = build_redis_settings()
