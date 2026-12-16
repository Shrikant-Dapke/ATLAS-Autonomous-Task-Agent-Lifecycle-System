"""ARQ background worker jobs for M3 tool execution dispatch and approval expiry."""

from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from atlas.approvals.service import ApprovalService
from atlas.bridge.manager import BridgeConnectionManager
from atlas.core.config import Settings, get_settings
from atlas.core.logging import get_logger
from atlas.db.redis import get_redis_client
from atlas.db.session import get_session_factory
from atlas.execution.artifacts import ArtifactStore
from atlas.execution.service import ExecutionRuntimeService
from atlas.tools.registry import ToolRegistry

logger = get_logger(__name__)


async def execute_tool_job(ctx: dict[str, Any], execution_id: str) -> dict[str, Any]:
    """Decrypt payload, revalidate policy/approval, and execute an authorized tool."""
    settings: Settings = ctx.get("settings") or get_settings()
    session_factory: async_sessionmaker[AsyncSession] = (
        ctx.get("session_factory") or get_session_factory()
    )
    redis = ctx.get("redis") or get_redis_client()
    bridge_manager: BridgeConnectionManager = ctx.get("bridge_manager") or BridgeConnectionManager(
        presence_ttl_seconds=settings.bridge_presence_ttl_seconds
    )
    registry: ToolRegistry = ctx.get("tool_registry") or ToolRegistry(
        bridge_manager=bridge_manager
    )
    artifact_store: ArtifactStore = ctx.get("artifact_store") or ArtifactStore(
        settings.artifacts_dir, max_bytes=settings.artifact_max_bytes
    )

    exec_uuid = uuid.UUID(execution_id)
    async with session_factory() as db:
        execution = await ExecutionRuntimeService.dispatch_execution(
            db,
            execution_id=exec_uuid,
            settings=settings,
            registry=registry,
            bridge_manager=bridge_manager,
            artifact_store=artifact_store,
            redis=redis,
        )
    logger.info("arq_execute_tool_finished", execution_id=execution_id, status=execution.status)
    return {"execution_id": execution_id, "status": execution.status}


async def expire_approvals_job(ctx: dict[str, Any]) -> dict[str, int]:
    """Periodic sweeper expiring overdue pending or unconsumed approved actions."""
    session_factory: async_sessionmaker[AsyncSession] = (
        ctx.get("session_factory") or get_session_factory()
    )
    async with session_factory() as db:
        expired_count = await ApprovalService.expire_stale_approvals(db)
    if expired_count > 0:
        logger.info("arq_expired_stale_approvals", count=expired_count)
    return {"expired_count": expired_count}
