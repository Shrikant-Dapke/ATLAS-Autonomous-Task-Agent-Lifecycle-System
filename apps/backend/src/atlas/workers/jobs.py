"""ARQ background worker jobs for tool execution, approval expiry, and task orchestration."""

from __future__ import annotations

import uuid
from typing import Any

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from atlas.api.deps import AuthContext, EnqueueExecutionFn, EnqueueMemoryExtractFn
from atlas.approvals.service import ApprovalService
from atlas.auth.models import User
from atlas.bridge.manager import BridgeConnectionManager
from atlas.core.config import Settings, get_settings
from atlas.core.logging import get_logger
from atlas.db.redis import get_redis_client
from atlas.db.session import get_session_factory
from atlas.execution.artifacts import ArtifactStore
from atlas.execution.service import ExecutionRuntimeService
from atlas.knowledge.service import KnowledgeService
from atlas.knowledge.storage import KnowledgeStorage
from atlas.memory.extraction import extract_proposed_memories_for_task
from atlas.memory.service import MemoryService
from atlas.providers.registry import ProviderRegistry, create_default_provider_registry
from atlas.rbac.service import RBACService
from atlas.tasks.models import Task
from atlas.tasks.service import TaskOrchestratorService
from atlas.tools.registry import ToolRegistry

logger = get_logger(__name__)


def _build_worker_enqueue_fn(ctx: dict[str, Any], redis: Any) -> EnqueueExecutionFn | None:
    custom = ctx.get("enqueue_execution")
    if custom is not None:
        return custom  # type: ignore[return-value]
    arq_pool = ctx.get("arq_pool") or (redis if hasattr(redis, "enqueue_job") else None)
    if arq_pool is not None and hasattr(arq_pool, "enqueue_job"):
        async def _enqueue(next_exec_id: uuid.UUID) -> None:
            qname = ctx.get("queue_name") or getattr(arq_pool, "default_queue_name", None)
            if isinstance(qname, str) and qname:
                await arq_pool.enqueue_job(
                    "execute_tool_job", str(next_exec_id), _queue_name=qname
                )
            else:
                await arq_pool.enqueue_job("execute_tool_job", str(next_exec_id))

        return _enqueue
    return None


def _build_worker_extract_enqueue_fn(
    ctx: dict[str, Any], redis: Any
) -> EnqueueMemoryExtractFn | None:
    custom = ctx.get("enqueue_memory_extract")
    if custom is not None:
        return custom  # type: ignore[return-value]
    arq_pool = ctx.get("arq_pool") or (redis if hasattr(redis, "enqueue_job") else None)
    if arq_pool is not None and hasattr(arq_pool, "enqueue_job"):
        async def _enqueue(next_task_id: uuid.UUID) -> None:
            qname = ctx.get("queue_name") or getattr(arq_pool, "default_queue_name", None)
            if isinstance(qname, str) and qname:
                await arq_pool.enqueue_job(
                    "extract_task_memories_job", str(next_task_id), _queue_name=qname
                )
            else:
                await arq_pool.enqueue_job("extract_task_memories_job", str(next_task_id))

        return _enqueue
    return None


async def execute_tool_job(ctx: dict[str, Any], execution_id: str) -> dict[str, Any]:
    """Decrypt payload, revalidate policy/approval, execute tool, and sync parent task DAG."""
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
    provider_registry: ProviderRegistry = (
        ctx.get("provider_registry") or create_default_provider_registry(settings)
    )
    enqueue_fn = _build_worker_enqueue_fn(ctx, redis)
    enqueue_extract_fn = _build_worker_extract_enqueue_fn(ctx, redis)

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
        if execution.task_id is not None:
            await TaskOrchestratorService.sync_execution_result(
                db,
                execution_id=execution.id,
                settings=settings,
                tool_registry=registry,
                bridge_manager=bridge_manager,
                redis=redis,
                enqueue_fn=enqueue_fn,
                provider_registry=provider_registry,
                enqueue_extract_fn=enqueue_extract_fn,
            )
    logger.info("arq_execute_tool_finished", execution_id=execution_id, status=execution.status)
    return {"execution_id": execution_id, "status": execution.status}


async def plan_task_job(
    ctx: dict[str, Any],
    task_id: str,
    provider_name: str | None = None,
    replan: bool = False,
) -> dict[str, Any]:
    """Run goal understanding + DAG plan generation for `task_id` inside worker."""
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
    provider_registry: ProviderRegistry = (
        ctx.get("provider_registry") or create_default_provider_registry(settings)
    )
    task_uuid = uuid.UUID(task_id)
    async with session_factory() as db:
        task_row = await db.scalar(sa.select(Task).where(Task.id == task_uuid))
        if task_row is None:
            return {"task_id": task_id, "status": "not_found"}
        user = await db.scalar(sa.select(User).where(User.id == task_row.user_id))
        assert user is not None
        roles, perms = await RBACService.get_user_roles_and_permissions(db, user.id)
        auth = AuthContext(user=user, session=None, roles=roles, permissions=perms)
        task, _, _ = await TaskOrchestratorService.plan_task(
            db,
            task_id=task_uuid,
            auth=auth,
            settings=settings,
            provider_registry=provider_registry,
            tool_registry=registry,
            bridge_manager=bridge_manager,
            redis=redis,
            provider_name=provider_name,
            replan=replan,
        )
        return {"task_id": task_id, "status": task.status}


async def advance_task_job(ctx: dict[str, Any], task_id: str) -> dict[str, Any]:
    """Dispatch dependency-ready steps for `task_id` via M3 execution engine."""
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
    enqueue_fn = _build_worker_enqueue_fn(ctx, redis)
    task_uuid = uuid.UUID(task_id)
    async with session_factory() as db:
        task_row = await db.scalar(sa.select(Task).where(Task.id == task_uuid))
        if task_row is None:
            return {"task_id": task_id, "status": "not_found"}
        user = await db.scalar(sa.select(User).where(User.id == task_row.user_id))
        assert user is not None
        roles, perms = await RBACService.get_user_roles_and_permissions(db, user.id)
        auth = AuthContext(user=user, session=None, roles=roles, permissions=perms)
        task, _, _ = await TaskOrchestratorService.advance_task(
            db,
            task_id=task_uuid,
            auth=auth,
            settings=settings,
            tool_registry=registry,
            bridge_manager=bridge_manager,
            redis=redis,
            enqueue_fn=enqueue_fn,
        )
        return {"task_id": task_id, "status": task.status}


async def expire_approvals_job(ctx: dict[str, Any]) -> dict[str, int]:
    """Periodic sweeper expiring overdue approvals and syncing parent tasks."""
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
    async with session_factory() as db:
        expired_count, expired_exec_ids = (
            await ApprovalService.expire_stale_approvals_with_execution_ids(db)
        )
        for exec_id in expired_exec_ids:
            await TaskOrchestratorService.sync_execution_result(
                db,
                execution_id=exec_id,
                settings=settings,
                tool_registry=registry,
                bridge_manager=bridge_manager,
                redis=redis,
            )
    if expired_count > 0:
        logger.info("arq_expired_stale_approvals", count=expired_count)
    return {"expired_count": expired_count}


async def expire_memories_job(ctx: dict[str, Any]) -> dict[str, int]:
    """Periodic sweeper marking expired memories and purging their embedding vectors."""
    session_factory: async_sessionmaker[AsyncSession] = (
        ctx.get("session_factory") or get_session_factory()
    )
    async with session_factory() as db:
        expired_count = await MemoryService.expire_stale_memories(db)
    if expired_count > 0:
        logger.info("arq_expired_stale_memories", count=expired_count)
    return {"expired_count": expired_count}


async def index_knowledge_document_job(
    ctx: dict[str, Any], document_id: str
) -> dict[str, str]:
    """Verify SHA-256, parse, chunk, and privacy-gated embed a knowledge document."""
    settings: Settings = ctx.get("settings") or get_settings()
    session_factory: async_sessionmaker[AsyncSession] = (
        ctx.get("session_factory") or get_session_factory()
    )
    provider_registry: ProviderRegistry = (
        ctx.get("provider_registry") or create_default_provider_registry(settings)
    )
    storage: KnowledgeStorage = ctx.get("knowledge_storage") or KnowledgeStorage(
        settings.knowledge_dir, max_bytes=settings.knowledge_max_bytes
    )
    doc_uuid = uuid.UUID(document_id)
    async with session_factory() as db:
        doc = await KnowledgeService.index_document(
            db,
            document_id=doc_uuid,
            settings=settings,
            provider_registry=provider_registry,
            storage=storage,
        )
    if doc is None:
        return {"document_id": document_id, "status": "not_found"}
    logger.info(
        "arq_index_knowledge_finished",
        document_id=document_id,
        status=doc.indexing_status,
        chunk_count=doc.chunk_count,
    )
    return {"document_id": document_id, "status": doc.indexing_status}


async def extract_task_memories_job(
    ctx: dict[str, Any],
    task_id: str,
    provider_name: str | None = None,
) -> dict[str, Any]:
    """Run optional LLM extraction producing `proposed` (inferred) memories only."""
    settings: Settings = ctx.get("settings") or get_settings()
    session_factory: async_sessionmaker[AsyncSession] = (
        ctx.get("session_factory") or get_session_factory()
    )
    provider_registry: ProviderRegistry = (
        ctx.get("provider_registry") or create_default_provider_registry(settings)
    )
    task_uuid = uuid.UUID(task_id)
    async with session_factory() as db:
        task_row = await db.scalar(sa.select(Task).where(Task.id == task_uuid))
        if task_row is None:
            return {"task_id": task_id, "status": "not_found", "created_count": 0}
        status_label, created = await extract_proposed_memories_for_task(
            db,
            task_id=task_uuid,
            user_id=task_row.user_id,
            settings=settings,
            provider_registry=provider_registry,
            provider_name=provider_name,
            raise_on_policy_block=False,
        )
    logger.info(
        "arq_extract_task_memories_finished",
        task_id=task_id,
        status=status_label,
        created_count=len(created),
    )
    return {
        "task_id": task_id,
        "status": status_label,
        "created_count": len(created),
    }
