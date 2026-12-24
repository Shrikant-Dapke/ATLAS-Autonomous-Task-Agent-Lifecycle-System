"""ARQ background worker configuration for M1 queue connectivity bootstrap."""

from typing import Any

from arq import cron
from arq.connections import RedisSettings

from atlas.bridge.manager import BridgeConnectionManager
from atlas.core.config import get_settings
from atlas.core.logging import configure_logging, get_logger
from atlas.db.redis import close_redis, init_redis
from atlas.db.session import close_db, init_db
from atlas.execution.artifacts import ArtifactStore
from atlas.knowledge.storage import KnowledgeStorage
from atlas.providers.registry import create_default_provider_registry
from atlas.tools.registry import ToolRegistry
from atlas.workers.jobs import (
    advance_task_job,
    execute_tool_job,
    expire_approvals_job,
    expire_memories_job,
    extract_task_memories_job,
    index_knowledge_document_job,
    plan_task_job,
)

logger = get_logger(__name__)


async def health_ping_job(ctx: dict[str, Any], payload: str = "ping") -> dict[str, str]:
    """Minimal ARQ job proving Redis + worker execution connectivity."""
    logger.info("arq_health_ping_job", payload=payload)
    return {"status": "ok", "echo": payload}


async def on_startup(ctx: dict[str, Any]) -> None:
    """Worker startup hook initializing lazy DB/Redis pools and M3 runtime dependencies."""
    settings = get_settings()
    configure_logging(settings.log_level)
    _, session_factory = init_db(settings.database_url)
    redis_client = init_redis(settings.redis_url)
    bridge_manager = BridgeConnectionManager(
        presence_ttl_seconds=settings.bridge_presence_ttl_seconds
    )
    if "redis" in ctx and hasattr(ctx["redis"], "enqueue_job"):
        ctx["arq_pool"] = ctx["redis"]
    ctx["settings"] = settings
    ctx["session_factory"] = session_factory
    ctx["redis"] = redis_client
    ctx["bridge_manager"] = bridge_manager
    ctx["tool_registry"] = ToolRegistry(bridge_manager=bridge_manager)
    ctx["provider_registry"] = create_default_provider_registry(settings)
    ctx["artifact_store"] = ArtifactStore(
        settings.artifacts_dir, max_bytes=settings.artifact_max_bytes
    )
    ctx["knowledge_storage"] = KnowledgeStorage(
        settings.knowledge_dir, max_bytes=settings.knowledge_max_bytes
    )
    logger.info("arq_worker_started", env=settings.app_env)


async def on_shutdown(ctx: dict[str, Any]) -> None:
    """Worker shutdown hook."""
    await close_redis()
    await close_db()
    logger.info("arq_worker_stopped")


def build_redis_settings(redis_url: str | None = None) -> RedisSettings:
    """Parse a Redis URL into ARQ RedisSettings."""
    url = redis_url or get_settings().redis_url
    return RedisSettings.from_dsn(url)


class WorkerSettings:
    """ARQ worker entrypoint: `arq atlas.workers.settings.WorkerSettings`."""

    functions = [
        health_ping_job,
        execute_tool_job,
        expire_approvals_job,
        expire_memories_job,
        extract_task_memories_job,
        index_knowledge_document_job,
        plan_task_job,
        advance_task_job,
    ]
    cron_jobs = [
        cron(expire_approvals_job, second=0),
        cron(expire_memories_job, second=30),
    ]
    on_startup = on_startup
    on_shutdown = on_shutdown
    redis_settings = build_redis_settings()
