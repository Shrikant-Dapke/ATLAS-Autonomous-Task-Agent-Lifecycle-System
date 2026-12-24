"""Task Orchestrator integrating Intelligence, Planning, M3 Execution & Policy."""

from __future__ import annotations

import contextlib
import hmac
import json
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

import sqlalchemy as sa
from redis.asyncio import Redis
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from atlas.agents.models import Agent, AgentVersion
from atlas.agents.service import AgentRegistryService
from atlas.api.deps import AuthContext, EnqueueExecutionFn, EnqueueMemoryExtractFn
from atlas.audit.service import AuditService
from atlas.auth.models import User
from atlas.bridge.manager import BridgeConnectionManager
from atlas.bridge.models import Device, UserWorkspace
from atlas.conversations.models import Conversation
from atlas.core.config import Settings, get_settings
from atlas.core.errors import (
    AtlasError,
    AuthorizationError,
    ConflictError,
    NotFoundError,
    PlanningError,
    PlanValidationError,
    ValidationError,
)
from atlas.core.logging import get_logger
from atlas.execution.crypto import (
    canonicalize_json,
    compute_sha256_hex,
    decrypt_step_input,
    encrypt_step_input,
    redact_input_payload,
)
from atlas.execution.models import Execution
from atlas.execution.schemas import CreateExecutionRequest
from atlas.execution.service import ExecutionMetadata, ExecutionRuntimeService
from atlas.execution.state_machine import transition_execution_status
from atlas.memory.context import MemoryContextService, PlanningMemoryContext
from atlas.memory.extraction import (
    capture_task_episodic_memory,
    should_auto_extract_task_memories,
)
from atlas.memory.models import TaskMemoryRetrieval
from atlas.planning.intelligence import IntelligenceEngine, resolve_planning_provider
from atlas.planning.planner import TaskPlanner
from atlas.providers.registry import ProviderRegistry
from atlas.rbac.permissions import PermissionCode
from atlas.rbac.service import RBACService
from atlas.tasks.enums import TaskPlanStatus, TaskStatus, TaskStepStatus
from atlas.tasks.events import TaskEventRecorder
from atlas.tasks.models import Task, TaskEvent, TaskPlan, TaskStep
from atlas.tasks.schemas import (
    CreateTaskRequest,
    TaskContextResponse,
    TaskMemoryRetrievalResponse,
    UpdateTaskRequest,
)
from atlas.tasks.state_machine import transition_task_status
from atlas.tools.enums import DataClassification, ExecutionStatus, ExecutionTarget
from atlas.tools.registry import ToolRegistry
from atlas.users.models import UserPreference

logger = get_logger(__name__)

_NON_TERMINAL_EXECUTION_STATUSES = {
    ExecutionStatus.CREATED.value,
    ExecutionStatus.EVALUATING.value,
    ExecutionStatus.AWAITING_APPROVAL.value,
    ExecutionStatus.QUEUED.value,
    ExecutionStatus.RUNNING.value,
}


@dataclass(frozen=True)
class TaskMetadata:
    ip_address: str | None = None
    user_agent: str | None = None


def _purge_step_input(step: TaskStep, now: datetime) -> None:
    if step.input_ciphertext is not None:
        step.input_ciphertext = None
    if step.input_purged_at is None:
        step.input_purged_at = now


def _redact_rejected_plan_proposal(raw_dump: dict[str, Any]) -> dict[str, Any]:
    sanitized = redact_input_payload(raw_dump)
    if not isinstance(sanitized, dict):
        return {}
    steps = sanitized.get("steps")
    if isinstance(steps, list):
        clean_steps: list[Any] = []
        for item in steps:
            if isinstance(item, dict) and isinstance(item.get("arguments_json"), str):
                step_copy = dict(item)
                try:
                    parsed_args = json.loads(step_copy["arguments_json"])
                    step_copy["arguments_json"] = json.dumps(
                        redact_input_payload(parsed_args), ensure_ascii=False
                    )
                except Exception:
                    step_copy["arguments_json"] = "[REDACTED]"
                clean_steps.append(step_copy)
            else:
                clean_steps.append(item)
        sanitized["steps"] = clean_steps
    return sanitized


def _derive_title(objective: str) -> str:
    clean = " ".join(objective.strip().split())
    if len(clean) <= 80:
        return clean
    return clean[:77] + "..."


def _compute_task_idempotency_fingerprint(
    *,
    objective: str,
    title: str,
    conversation_id: uuid.UUID | None,
    priority: int,
    autonomy_level: str,
    data_classification: str,
    execution_preferences: dict[str, Any],
    max_retries: int,
    max_replans: int,
) -> str:
    return compute_sha256_hex(
        canonicalize_json(
            {
                "objective": objective.strip(),
                "title": title.strip(),
                "conversation_id": str(conversation_id) if conversation_id is not None else None,
                "priority": priority,
                "autonomy_level": autonomy_level,
                "data_classification": data_classification,
                "execution_preferences": dict(execution_preferences),
                "max_retries": max_retries,
                "max_replans": max_replans,
            }
        )
    )


def _task_row_idempotency_fingerprint(task: Task) -> str:
    return _compute_task_idempotency_fingerprint(
        objective=task.objective,
        title=task.title,
        conversation_id=task.conversation_id,
        priority=task.priority,
        autonomy_level=task.autonomy_level,
        data_classification=task.data_classification,
        execution_preferences=dict(task.execution_preferences_json or {}),
        max_retries=task.max_retries,
        max_replans=task.max_replans,
    )


def _parse_optional_uuid(raw: Any, field_name: str) -> uuid.UUID | None:
    if raw is None or raw == "":
        return None
    if isinstance(raw, uuid.UUID):
        return raw
    try:
        return uuid.UUID(str(raw))
    except ValueError as exc:
        raise ValidationError(
            message=f"Invalid UUID for execution_preferences.{field_name}.",
            code="VALIDATION_ERROR",
        ) from exc


_MAX_ALLOWED_AGENT_IDS = 20


async def _resolve_allowed_agent_ids(
    db: AsyncSession,
    *,
    user_id: uuid.UUID,
    preferences: dict[str, Any],
    task_id: uuid.UUID | None = None,
    fail_code: str = "INVALID_ALLOWED_AGENTS",
) -> list[uuid.UUID] | None:
    if "allowed_agent_ids" not in preferences or preferences["allowed_agent_ids"] is None:
        return None
    raw = preferences["allowed_agent_ids"]
    if not isinstance(raw, list) or len(raw) < 1 or len(raw) > _MAX_ALLOWED_AGENT_IDS:
        raise ValidationError(
            message=(
                f"execution_preferences.allowed_agent_ids must be a non-empty list of "
                f"1 to {_MAX_ALLOWED_AGENT_IDS} agent UUIDs."
            ),
            code="VALIDATION_ERROR",
        )
    parsed_ids: list[uuid.UUID] = []
    seen: set[uuid.UUID] = set()
    for item in raw:
        if not isinstance(item, str):
            raise ValidationError(
                message=(
                    "Every entry in execution_preferences.allowed_agent_ids "
                    "must be a UUID string."
                ),
                code="VALIDATION_ERROR",
            )
        try:
            agent_id = uuid.UUID(item.strip())
        except ValueError as exc:
            raise ValidationError(
                message="Invalid UUID in execution_preferences.allowed_agent_ids.",
                code="VALIDATION_ERROR",
            ) from exc
        if agent_id not in seen:
            seen.add(agent_id)
            parsed_ids.append(agent_id)

    if task_id is not None:
        scope_clause = sa.or_(
            Agent.is_task_scoped.is_(False),
            Agent.scoped_task_id == task_id,
        )
    else:
        scope_clause = Agent.is_task_scoped.is_(False)

    accessible_rows = (
        await db.scalars(
            sa.select(Agent.id)
            .join(AgentVersion, AgentVersion.agent_id == Agent.id)
            .where(
                Agent.id.in_(parsed_ids),
                Agent.status == "active",
                AgentVersion.is_active.is_(True),
                sa.or_(Agent.owner_id.is_(None), Agent.owner_id == user_id),
                scope_clause,
            )
            .distinct()
        )
    ).all()
    accessible_set = set(accessible_rows)
    if any(agent_id not in accessible_set for agent_id in parsed_ids):
        raise ValidationError(
            message="One or more allowed_agent_ids are unknown, inactive, or not accessible.",
            code=fail_code,
        )
    return parsed_ids


async def _resolve_task_device_workspace(
    db: AsyncSession,
    *,
    user_id: uuid.UUID,
    preferences: dict[str, Any],
) -> tuple[Device | None, UserWorkspace | None]:
    pref_device_id = _parse_optional_uuid(preferences.get("device_id"), "device_id")
    pref_workspace_id = _parse_optional_uuid(preferences.get("workspace_id"), "workspace_id")

    workspace: UserWorkspace | None = None
    if pref_workspace_id is not None:
        workspace = await db.scalar(
            sa.select(UserWorkspace).where(UserWorkspace.id == pref_workspace_id)
        )
        if workspace is None:
            raise NotFoundError(message="Workspace not found.", code="WORKSPACE_NOT_FOUND")
        if workspace.user_id != user_id:
            raise AuthorizationError(
                message="You do not own the workspace specified in execution_preferences.",
                code="RESOURCE_ACCESS_DENIED",
            )
        if pref_device_id is not None and workspace.device_id != pref_device_id:
            raise ValidationError(
                message="Configured workspace does not belong to configured device.",
                code="WORKSPACE_DEVICE_MISMATCH",
            )
        pref_device_id = workspace.device_id

    device: Device | None = None
    if pref_device_id is not None:
        device = await db.scalar(sa.select(Device).where(Device.id == pref_device_id))
        if device is None:
            raise NotFoundError(message="Device not found.", code="DEVICE_NOT_FOUND")
        if device.user_id != user_id:
            raise AuthorizationError(
                message="You do not own the device specified in execution_preferences.",
                code="RESOURCE_ACCESS_DENIED",
            )

    return device, workspace


class TaskOrchestratorService:
    """Authoritative orchestrator for task lifecycle, planning, DAG execution & verification."""

    @staticmethod
    async def _cancel_sibling_executions(
        db: AsyncSession,
        *,
        user_id: uuid.UUID,
        execution_ids: list[uuid.UUID],
        bridge_manager: BridgeConnectionManager,
        redis: Redis | None,
        reason: str,
    ) -> None:
        if not execution_ids:
            return
        user = await db.scalar(sa.select(User).where(User.id == user_id))
        if user is None:
            return
        roles, perms = await RBACService.get_user_roles_and_permissions(db, user.id)
        owner_auth = AuthContext(user=user, session=None, roles=roles, permissions=perms)
        for exec_id in dict.fromkeys(execution_ids):
            ex = await db.scalar(sa.select(Execution).where(Execution.id == exec_id))
            if (
                ex is not None
                and ex.user_id == user_id
                and ex.status in _NON_TERMINAL_EXECUTION_STATUSES
            ):
                with contextlib.suppress(ConflictError):
                    await ExecutionRuntimeService.cancel_execution(
                        db,
                        execution_id=exec_id,
                        auth=owner_auth,
                        bridge_manager=bridge_manager,
                        redis=redis,
                        reason=reason,
                    )

    @staticmethod
    async def create_task(
        db: AsyncSession,
        *,
        auth: AuthContext,
        payload: CreateTaskRequest,
        settings: Settings,
        redis: Redis | None = None,
        metadata: TaskMetadata | None = None,
    ) -> Task:
        meta = metadata or TaskMetadata()
        owner_id = auth.user.id
        normalized_objective = payload.objective.strip()
        if not normalized_objective:
            raise ValidationError(
                message="Task objective must not be blank.",
                code="VALIDATION_ERROR",
            )
        resolved_title = (payload.title or _derive_title(normalized_objective)).strip()
        if not resolved_title:
            raise ValidationError(
                message="Task title must not be blank.",
                code="VALIDATION_ERROR",
            )

        autonomy_level = payload.autonomy_level
        if autonomy_level is None:
            pref = await db.scalar(
                sa.select(UserPreference).where(UserPreference.user_id == owner_id)
            )
            autonomy_level = (
                pref.default_autonomy_level if pref is not None else "assisted"
            )  # type: ignore[assignment]

        resolved_max_retries = (
            payload.max_retries
            if payload.max_retries is not None
            else settings.task_default_max_retries
        )
        resolved_max_replans = (
            payload.max_replans
            if payload.max_replans is not None
            else settings.task_default_max_replans
        )
        expected_fingerprint = _compute_task_idempotency_fingerprint(
            objective=normalized_objective,
            title=resolved_title,
            conversation_id=payload.conversation_id,
            priority=payload.priority,
            autonomy_level=autonomy_level,
            data_classification=payload.data_classification.value,
            execution_preferences=dict(payload.execution_preferences),
            max_retries=resolved_max_retries,
            max_replans=resolved_max_replans,
        )

        if payload.idempotency_key is not None:
            existing = await db.scalar(
                sa.select(Task).where(
                    Task.user_id == owner_id,
                    Task.idempotency_key == payload.idempotency_key,
                )
            )
            if existing is not None:
                if not hmac.compare_digest(
                    _task_row_idempotency_fingerprint(existing),
                    expected_fingerprint,
                ):
                    raise ConflictError(
                        message="Idempotency key reused with a different task payload.",
                        code="IDEMPOTENCY_KEY_CONFLICT",
                    )
                return existing

        # Validate optional conversation ownership and status upfront.
        if payload.conversation_id is not None:
            conv = await db.scalar(
                sa.select(Conversation).where(
                    Conversation.id == payload.conversation_id,
                    Conversation.user_id == owner_id,
                )
            )
            if conv is None:
                raise NotFoundError(
                    message="Conversation not found.",
                    code="CONVERSATION_NOT_FOUND",
                )
            if conv.status == "archived":
                raise ConflictError(
                    message="Cannot link a new task to an archived conversation.",
                    code="CONVERSATION_ARCHIVED",
                )

        # Validate device/workspace ownership and optional allowed_agent_ids upfront.
        await _resolve_task_device_workspace(
            db, user_id=owner_id, preferences=payload.execution_preferences
        )
        await _resolve_allowed_agent_ids(
            db, user_id=owner_id, preferences=payload.execution_preferences
        )

        task = Task(
            user_id=owner_id,
            conversation_id=payload.conversation_id,
            title=resolved_title,
            objective=normalized_objective,
            status=TaskStatus.CREATED.value,
            priority=payload.priority,
            autonomy_level=autonomy_level,
            data_classification=payload.data_classification.value,
            execution_preferences_json=dict(payload.execution_preferences),
            retry_count=0,
            max_retries=resolved_max_retries,
            replan_count=0,
            max_replans=resolved_max_replans,
            idempotency_key=payload.idempotency_key,
        )
        try:
            db.add(task)
            await db.flush()

            await TaskEventRecorder.record(
                db,
                task_id=task.id,
                user_id=task.user_id,
                event_type="task.created",
                payload={
                    "status": task.status,
                    "autonomy_level": task.autonomy_level,
                    "data_classification": task.data_classification,
                },
                redis=redis,
            )
            await AuditService.record(
                db,
                "task.created",
                user_id=owner_id,
                resource_type="task",
                resource_id=task.id,
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
                metadata={"autonomy_level": task.autonomy_level},
            )
            await db.commit()
            return task
        except IntegrityError:
            if payload.idempotency_key is None:
                raise
            await db.rollback()
            existing = await db.scalar(
                sa.select(Task).where(
                    Task.user_id == owner_id,
                    Task.idempotency_key == payload.idempotency_key,
                )
            )
            if existing is None:
                raise
            if not hmac.compare_digest(
                _task_row_idempotency_fingerprint(existing),
                expected_fingerprint,
            ):
                raise ConflictError(
                    message="Idempotency key reused with a different task payload.",
                    code="IDEMPOTENCY_KEY_CONFLICT",
                ) from None
            return existing

    @staticmethod
    async def list_tasks(
        db: AsyncSession,
        *,
        auth: AuthContext,
        status: str | None = None,
        user_id: uuid.UUID | None = None,
        conversation_id: uuid.UUID | None = None,
        limit: int = 20,
        offset: int = 0,
    ) -> tuple[list[Task], int]:
        clamped_limit = max(1, min(limit, 100))
        clamped_offset = max(0, offset)
        can_read_any = PermissionCode.TASKS_READ_ANY.value in auth.permissions
        target_user_id = user_id if (user_id is not None and can_read_any) else auth.user.id

        filters = []
        if not can_read_any or user_id is not None:
            filters.append(Task.user_id == target_user_id)
        if status is not None:
            filters.append(Task.status == status)
        if conversation_id is not None:
            filters.append(Task.conversation_id == conversation_id)

        total = int(await db.scalar(sa.select(sa.func.count(Task.id)).where(*filters)) or 0)
        rows = list(
            (
                await db.scalars(
                    sa.select(Task)
                    .where(*filters)
                    .order_by(Task.created_at.desc())
                    .limit(clamped_limit)
                    .offset(clamped_offset)
                )
            ).all()
        )
        return rows, total

    @staticmethod
    async def get_task_detail(
        db: AsyncSession,
        *,
        task_id: uuid.UUID,
        auth: AuthContext,
    ) -> tuple[Task, list[TaskPlan], list[TaskStep]]:
        task = await db.scalar(sa.select(Task).where(Task.id == task_id))
        if task is None:
            raise NotFoundError(message="Task not found.", code="TASK_NOT_FOUND")
        if (
            task.user_id != auth.user.id
            and PermissionCode.TASKS_READ_ANY.value not in auth.permissions
        ):
            raise AuthorizationError(
                message="You do not have access to this task.",
                code="RESOURCE_ACCESS_DENIED",
            )
        plans = list(
            (
                await db.scalars(
                    sa.select(TaskPlan)
                    .where(TaskPlan.task_id == task.id)
                    .order_by(TaskPlan.revision.asc())
                )
            ).all()
        )
        steps: list[TaskStep] = []
        if task.current_plan_id is not None:
            steps = list(
                (
                    await db.scalars(
                        sa.select(TaskStep)
                        .where(TaskStep.plan_id == task.current_plan_id)
                        .order_by(TaskStep.step_order.asc())
                    )
                ).all()
            )
        return task, plans, steps

    @staticmethod
    async def update_task(
        db: AsyncSession,
        *,
        task_id: uuid.UUID,
        auth: AuthContext,
        payload: UpdateTaskRequest,
        metadata: TaskMetadata | None = None,
    ) -> Task:
        meta = metadata or TaskMetadata()
        task = await db.scalar(
            sa.select(Task)
            .where(Task.id == task_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if task is None:
            raise NotFoundError(message="Task not found.", code="TASK_NOT_FOUND")
        if task.user_id != auth.user.id:
            raise AuthorizationError(
                message="Only the task owner can modify this task.",
                code="RESOURCE_ACCESS_DENIED",
            )
        if task.status in (
            TaskStatus.COMPLETED.value,
            TaskStatus.CANCELLED.value,
            TaskStatus.EXPIRED.value,
        ):
            raise ConflictError(
                message=f"Cannot update task in terminal status '{task.status}'.",
                code="TASK_TERMINAL",
            )

        if payload.title is not None:
            task.title = payload.title.strip()
        if payload.priority is not None:
            task.priority = payload.priority
        if payload.autonomy_level is not None:
            if task.status not in (TaskStatus.CREATED.value, TaskStatus.READY.value):
                raise ConflictError(
                    message="Cannot change autonomy_level once execution has started.",
                    code="INVALID_TASK_TRANSITION",
                )
            task.autonomy_level = payload.autonomy_level
        if payload.execution_preferences is not None:
            if task.status not in (TaskStatus.CREATED.value, TaskStatus.FAILED.value):
                raise ConflictError(
                    message=(
                        "Cannot change execution_preferences once planning or execution "
                        "has started."
                    ),
                    code="INVALID_TASK_TRANSITION",
                )
            await _resolve_task_device_workspace(
                db, user_id=auth.user.id, preferences=payload.execution_preferences
            )
            await _resolve_allowed_agent_ids(
                db,
                user_id=auth.user.id,
                preferences=payload.execution_preferences,
                task_id=task.id,
            )
            task.execution_preferences_json = dict(payload.execution_preferences)

        await AuditService.record(
            db,
            "task.updated",
            user_id=auth.user.id,
            resource_type="task",
            resource_id=task.id,
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
            metadata={"status": task.status},
        )
        await db.commit()
        return task

    @staticmethod
    async def list_task_events(
        db: AsyncSession,
        *,
        task_id: uuid.UUID,
        auth: AuthContext,
        after_sequence: int = 0,
        limit: int = 100,
    ) -> list[TaskEvent]:
        task = await db.scalar(sa.select(Task).where(Task.id == task_id))
        if task is None:
            raise NotFoundError(message="Task not found.", code="TASK_NOT_FOUND")
        if (
            task.user_id != auth.user.id
            and PermissionCode.TASKS_READ_ANY.value not in auth.permissions
        ):
            raise AuthorizationError(
                message="You do not have access to this task's events.",
                code="RESOURCE_ACCESS_DENIED",
            )
        clamped_limit = max(1, min(limit, 500))
        return list(
            (
                await db.scalars(
                    sa.select(TaskEvent)
                    .where(TaskEvent.task_id == task.id, TaskEvent.sequence > after_sequence)
                    .order_by(TaskEvent.sequence.asc())
                    .limit(clamped_limit)
                )
            ).all()
        )

    @staticmethod
    async def plan_task(
        db: AsyncSession,
        *,
        task_id: uuid.UUID,
        auth: AuthContext,
        settings: Settings,
        provider_registry: ProviderRegistry,
        tool_registry: ToolRegistry,
        bridge_manager: BridgeConnectionManager,
        redis: Redis | None = None,
        provider_name: str | None = None,
        replan: bool = False,
        metadata: TaskMetadata | None = None,
    ) -> tuple[Task, TaskPlan, list[TaskStep]]:
        meta = metadata or TaskMetadata()
        task = await db.scalar(
            sa.select(Task)
            .where(Task.id == task_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if task is None:
            raise NotFoundError(message="Task not found.", code="TASK_NOT_FOUND")
        if task.user_id != auth.user.id:
            raise AuthorizationError(
                message="Only the task owner can plan this task.",
                code="RESOURCE_ACCESS_DENIED",
            )

        prior_error_context: str | None = None
        old_exec_ids_to_cancel: list[uuid.UUID] = []
        tx_now = datetime.now(UTC)

        if replan:
            if task.status not in (
                TaskStatus.RUNNING.value,
                TaskStatus.FAILED.value,
                TaskStatus.AWAITING_APPROVAL.value,
                TaskStatus.READY.value,
            ):
                raise ConflictError(
                    message=f"Task in status '{task.status}' cannot be replanned.",
                    code="INVALID_TASK_TRANSITION",
                )
            if task.replan_count >= task.max_replans:
                raise ConflictError(
                    message="Maximum task replan budget exceeded.",
                    code="REPLAN_BUDGET_EXCEEDED",
                )
            task.replan_count += 1
            prior_error_context = (
                f"Previous attempt failed with: {task.error_json}" if task.error_json else None
            )
            transition_task_status(task, TaskStatus.REPLANNING)
            await TaskEventRecorder.record(
                db,
                task_id=task.id,
                user_id=task.user_id,
                event_type="task.replanning",
                payload={"replan_count": task.replan_count},
                redis=redis,
            )
            if task.current_plan_id is not None:
                old_plan = await db.scalar(
                    sa.select(TaskPlan)
                    .where(TaskPlan.id == task.current_plan_id)
                    .with_for_update()
                )
                if old_plan is not None and old_plan.status in (
                    TaskPlanStatus.VALIDATED.value,
                    TaskPlanStatus.ACTIVE.value,
                ):
                    old_plan.status = TaskPlanStatus.SUPERSEDED.value
                old_steps = list(
                    (
                        await db.scalars(
                            sa.select(TaskStep)
                            .where(TaskStep.plan_id == task.current_plan_id)
                            .with_for_update()
                        )
                    ).all()
                )
                for st in old_steps:
                    if st.status in (
                        TaskStepStatus.PENDING.value,
                        TaskStepStatus.READY.value,
                        TaskStepStatus.AWAITING_APPROVAL.value,
                        TaskStepStatus.RUNNING.value,
                    ):
                        st.status = TaskStepStatus.CANCELLED.value
                        if st.latest_execution_id is not None:
                            old_exec_ids_to_cancel.append(st.latest_execution_id)
                    _purge_step_input(st, tx_now)
        else:
            if task.status not in (TaskStatus.CREATED.value, TaskStatus.FAILED.value):
                raise ConflictError(
                    message=f"Task in status '{task.status}' cannot run initial planning.",
                    code="INVALID_TASK_TRANSITION",
                )

        # Ensure baseline built-ins and tools exist in DB before loading planning context.
        await AgentRegistryService.ensure_builtin_agents_seeded(db, tool_registry=tool_registry)
        await tool_registry.sync_to_db(db)

        data_cls = DataClassification(task.data_classification)
        device, workspace = await _resolve_task_device_workspace(
            db, user_id=task.user_id, preferences=task.execution_preferences_json
        )

        try:
            provider, model = resolve_planning_provider(
                provider_registry=provider_registry,
                settings=settings,
                requested_provider=provider_name,
                execution_preferences=task.execution_preferences_json,
                data_classification=data_cls,
            )
        except PlanningError as exc:
            transition_task_status(task, TaskStatus.FAILED)
            task.error_json = {"code": exc.code, "message": exc.message}
            task.finished_at = datetime.now(UTC)
            await TaskEventRecorder.record(
                db,
                task_id=task.id,
                user_id=task.user_id,
                event_type="task.failed",
                payload=task.error_json,
                redis=redis,
            )
            await db.commit()
            raise

        agent_rows = await AgentRegistryService.list_accessible_agents_with_latest_version(
            db, user_id=auth.user.id, include_inactive=False, task_id=task.id
        )
        available_agents = [
            {
                "id": str(ag.id),
                "slug": ag.slug,
                "name": ag.name,
                "capabilities": ver.capabilities if ver else [],
                "allowed_tools": ver.allowed_tools if ver else [],
                "memory_policy": dict(ver.memory_policy or {}) if ver else {},
            }
            for ag, ver, _ in agent_rows
            if ver is not None
        ]
        allowed_agent_id_set: set[uuid.UUID] | None = None
        raw_allowed_agents = task.execution_preferences_json.get("allowed_agent_ids")
        if raw_allowed_agents is not None:
            if (
                not isinstance(raw_allowed_agents, list)
                or len(raw_allowed_agents) < 1
                or len(raw_allowed_agents) > _MAX_ALLOWED_AGENT_IDS
            ):
                raise PlanningError(
                    message=(
                        f"execution_preferences.allowed_agent_ids must be a non-empty list of "
                        f"1 to {_MAX_ALLOWED_AGENT_IDS} agent UUIDs."
                    ),
                    code="INVALID_ALLOWED_AGENTS",
                )
            parsed_allowed: set[uuid.UUID] = set()
            for item in raw_allowed_agents:
                if not isinstance(item, str):
                    raise PlanningError(
                        message="Invalid UUID in execution_preferences.allowed_agent_ids.",
                        code="INVALID_ALLOWED_AGENTS",
                    )
                try:
                    parsed_allowed.add(uuid.UUID(item.strip()))
                except ValueError as exc:
                    raise PlanningError(
                        message="Invalid UUID in execution_preferences.allowed_agent_ids.",
                        code="INVALID_ALLOWED_AGENTS",
                    ) from exc
            allowed_agent_id_set = parsed_allowed
            allowed_id_strs = {str(agent_id) for agent_id in allowed_agent_id_set}
            available_agents = [a for a in available_agents if a["id"] in allowed_id_strs]
            if not available_agents:
                transition_task_status(task, TaskStatus.FAILED)
                task.error_json = {
                    "code": "PLAN_NO_ALLOWED_AGENTS_AVAILABLE",
                    "message": (
                        "None of the task's allowed_agent_ids are currently active and accessible."
                    ),
                }
                task.finished_at = datetime.now(UTC)
                await TaskEventRecorder.record(
                    db,
                    task_id=task.id,
                    user_id=task.user_id,
                    event_type="task.failed",
                    payload=task.error_json,
                    redis=redis,
                )
                await db.commit()
                raise PlanningError(
                    message=(
                        "None of the task's allowed_agent_ids are currently active and accessible."
                    ),
                    code="PLAN_NO_ALLOWED_AGENTS_AVAILABLE",
                )
        disabled_tools = await AgentRegistryService.load_disabled_tool_keys(db)
        available_tools = [
            {
                "name": t.name,
                "category": t.category,
                "allowed_targets": [tgt.value for tgt in t.allowed_targets],
                "requires_workspace": t.requires_workspace,
            }
            for t in tool_registry.list_definitions()
            if (t.name, t.version) not in disabled_tools
        ]

        # Release the PostgreSQL Task row lock before external LLM network I/O.
        transition_task_status(task, TaskStatus.UNDERSTANDING)
        expected_replan_count = task.replan_count
        objective_snapshot = task.objective
        conversation_id_snapshot = task.conversation_id
        task_user_id_snapshot = task.user_id
        prefs_snapshot = dict(task.execution_preferences_json)
        await db.commit()

        for old_exec_id in old_exec_ids_to_cancel:
            with contextlib.suppress(ConflictError):
                await ExecutionRuntimeService.cancel_execution(
                    db,
                    execution_id=old_exec_id,
                    auth=auth,
                    bridge_manager=bridge_manager,
                    redis=redis,
                    reason="Superseded by task replanning",
                )

        intent = None
        validated_plan = None
        issues = []
        raw_proposal = None
        used_provider = provider.provider_name
        used_model = model or ""
        planning_exc: PlanningError | None = None

        mem_ctx: PlanningMemoryContext = await MemoryContextService.retrieve_for_planning(
            db,
            user_id=task_user_id_snapshot,
            auth=auth,
            objective=objective_snapshot,
            conversation_id=conversation_id_snapshot,
            available_agents=available_agents,
            data_classification=data_cls,
            provider_deployment_scope=getattr(provider, "deployment_scope", "unknown"),
            execution_preferences=prefs_snapshot,
            settings=settings,
            provider_registry=provider_registry,
        )

        try:
            intent, _, _ = await IntelligenceEngine.extract_intent(
                objective=objective_snapshot,
                available_agents=available_agents,
                available_tools=available_tools,
                provider=provider,
                model=model or None,
                data_classification=data_cls,
                execution_preferences=prefs_snapshot,
                memory_context_xml=mem_ctx.memory_xml,
                knowledge_context_xml=mem_ctx.knowledge_xml,
            )
            validated_plan, issues, raw_proposal, used_provider, used_model = (
                await TaskPlanner.generate_and_validate_plan(
                    db,
                    objective=objective_snapshot,
                    intent=intent,
                    auth=auth,
                    available_agents=available_agents,
                    tool_registry=tool_registry,
                    provider=provider,
                    settings=settings,
                    model=model or None,
                    data_classification=data_cls,
                    device=device,
                    workspace=workspace,
                    prior_error_context=prior_error_context,
                    task_id=task_id,
                    allowed_agent_ids=allowed_agent_id_set,
                    memory_context_xml=mem_ctx.memory_xml,
                    knowledge_context_xml=mem_ctx.knowledge_xml,
                )
            )
        except PlanningError as exc:
            planning_exc = exc

        # Re-lock and revalidate state before committing any LLM plan artifacts.
        locked_task = await db.scalar(
            sa.select(Task)
            .where(Task.id == task_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if locked_task is None:
            raise NotFoundError(message="Task not found.", code="TASK_NOT_FOUND")
        if locked_task.status == TaskStatus.CANCELLED.value:
            await db.rollback()
            raise ConflictError(
                message="Task was cancelled while planning was in progress.",
                code="TASK_CANCELLED",
            )
        if (
            locked_task.status != TaskStatus.UNDERSTANDING.value
            or locked_task.replan_count != expected_replan_count
        ):
            await db.rollback()
            raise ConflictError(
                message="Task state changed concurrently while planning was in progress.",
                code="INVALID_TASK_TRANSITION",
            )

        if mem_ctx.degraded:
            await TaskEventRecorder.record(
                db,
                task_id=locked_task.id,
                user_id=locked_task.user_id,
                event_type="memory.retrieval_degraded",
                payload={
                    "phase": "planning",
                    "reason": mem_ctx.degraded_reason or "unknown",
                },
                redis=redis,
            )

        if planning_exc is not None:
            transition_task_status(locked_task, TaskStatus.FAILED)
            locked_task.error_json = {
                "code": planning_exc.code,
                "message": planning_exc.message,
                "details": planning_exc.details,
            }
            locked_task.finished_at = datetime.now(UTC)
            await TaskEventRecorder.record(
                db,
                task_id=locked_task.id,
                user_id=locked_task.user_id,
                event_type="task.failed",
                payload=locked_task.error_json,
                redis=redis,
            )
            await db.commit()
            raise planning_exc

        assert intent is not None
        locked_task.intent_json = intent.model_dump(mode="json")
        await TaskEventRecorder.record(
            db,
            task_id=locked_task.id,
            user_id=locked_task.user_id,
            event_type="intent.extracted",
            payload=locked_task.intent_json,
            redis=redis,
        )
        transition_task_status(locked_task, TaskStatus.PLANNING)

        next_rev = (
            int(
                await db.scalar(
                    sa.select(sa.func.coalesce(sa.func.max(TaskPlan.revision), 0)).where(
                        TaskPlan.task_id == locked_task.id
                    )
                )
                or 0
            )
            + 1
        )

        if validated_plan is None:
            raw_dump = (
                _redact_rejected_plan_proposal(raw_proposal.model_dump(mode="json"))
                if raw_proposal is not None
                else {}
            )
            issue_dicts = [i.model_dump(mode="json") for i in issues]
            rejected_hash = compute_sha256_hex(canonicalize_json(raw_dump))
            rejected_plan = TaskPlan(
                task_id=locked_task.id,
                user_id=locked_task.user_id,
                revision=next_rev,
                status=TaskPlanStatus.REJECTED.value,
                planner_provider=used_provider,
                planner_model=used_model or "unknown",
                graph_json=raw_dump,
                plan_hash=rejected_hash,
                validation_errors_json=issue_dicts,
            )
            db.add(rejected_plan)
            await db.flush()
            if mem_ctx.items:
                await MemoryContextService.record_task_retrievals(
                    db,
                    task_id=locked_task.id,
                    plan_id=rejected_plan.id,
                    user_id=locked_task.user_id,
                    context=mem_ctx,
                )
            transition_task_status(locked_task, TaskStatus.FAILED)
            locked_task.error_json = {
                "code": "INVALID_PLAN",
                "message": "Generated plan failed deterministic validation.",
                "plan_id": str(rejected_plan.id),
                "errors": issue_dicts,
            }
            locked_task.finished_at = datetime.now(UTC)
            await TaskEventRecorder.record(
                db,
                task_id=locked_task.id,
                user_id=locked_task.user_id,
                event_type="plan.rejected",
                payload={
                    "plan_id": str(rejected_plan.id),
                    "revision": next_rev,
                    "errors": issue_dicts,
                },
                redis=redis,
            )
            await AuditService.record(
                db,
                "task.plan_rejected",
                user_id=auth.user.id,
                resource_type="task_plan",
                resource_id=rejected_plan.id,
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
                status="denied",
                metadata={"task_id": str(locked_task.id), "revision": next_rev},
            )
            await db.commit()
            raise PlanValidationError(
                message="Generated plan failed deterministic validation.",
                details={
                    "task_id": str(locked_task.id),
                    "plan_id": str(rejected_plan.id),
                    "revision": next_rev,
                    "errors": issue_dicts,
                },
            )

        plan_row = TaskPlan(
            task_id=locked_task.id,
            user_id=locked_task.user_id,
            revision=next_rev,
            status=TaskPlanStatus.VALIDATED.value,
            planner_provider=used_provider,
            planner_model=used_model or "unknown",
            graph_json=validated_plan.graph_json,
            plan_hash=validated_plan.plan_hash,
            validation_errors_json=None,
        )
        db.add(plan_row)
        await db.flush()
        if mem_ctx.items:
            await MemoryContextService.record_task_retrievals(
                db,
                task_id=locked_task.id,
                plan_id=plan_row.id,
                user_id=locked_task.user_id,
                context=mem_ctx,
            )

        step_rows: list[TaskStep] = []
        for step_spec in validated_plan.steps:
            step_id = uuid.uuid4()
            ciphertext, in_hash, key_ver = encrypt_step_input(
                step_spec.arguments,
                step_id=step_id,
                task_id=locked_task.id,
                user_id=locked_task.user_id,
                tool_name=step_spec.tool_name,
                tool_version=step_spec.tool_version,
                settings=settings,
            )
            redacted_raw = redact_input_payload(step_spec.arguments)
            redacted_dict = (
                redacted_raw if isinstance(redacted_raw, dict) else {"value": redacted_raw}
            )
            st = TaskStep(
                id=step_id,
                plan_id=plan_row.id,
                task_id=locked_task.id,
                user_id=locked_task.user_id,
                step_key=step_spec.step_key,
                step_order=step_spec.step_order,
                title=step_spec.title,
                description=step_spec.description,
                agent_version_id=step_spec.agent_version_id,
                tool_name=step_spec.tool_name,
                tool_version=step_spec.tool_version,
                execution_target=step_spec.resolved_target.value,
                dependencies=list(step_spec.dependencies),
                expected_output=step_spec.expected_output,
                verification_criteria=dict(step_spec.verification_criteria),
                constraints_json=dict(step_spec.constraints),
                input_hash=in_hash,
                input_ciphertext=ciphertext,
                input_key_version=key_ver,
                input_redacted_json=redacted_dict,
                status=TaskStepStatus.PENDING.value,
                max_retries=locked_task.max_retries,
            )
            db.add(st)
            step_rows.append(st)
        await db.flush()

        locked_task.current_plan_id = plan_row.id
        locked_task.error_json = None
        locked_task.finished_at = None
        transition_task_status(locked_task, TaskStatus.READY)

        await TaskEventRecorder.record(
            db,
            task_id=locked_task.id,
            user_id=locked_task.user_id,
            event_type="plan.validated",
            payload={
                "plan_id": str(plan_row.id),
                "revision": next_rev,
                "plan_hash": plan_row.plan_hash,
                "step_count": len(step_rows),
                "steps": [s.step_key for s in step_rows],
            },
            redis=redis,
        )
        await AuditService.record(
            db,
            "task.planned",
            user_id=auth.user.id,
            resource_type="task_plan",
            resource_id=plan_row.id,
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
            metadata={
                "task_id": str(locked_task.id),
                "revision": next_rev,
                "steps": len(step_rows),
            },
        )
        await db.commit()
        return locked_task, plan_row, step_rows

    @staticmethod
    async def get_task_context(
        db: AsyncSession,
        *,
        task_id: uuid.UUID,
        auth: AuthContext,
        plan_id: uuid.UUID | None = None,
    ) -> TaskContextResponse:
        # Strict owner-only access (F6 404 across USER/ADMIN/SUPER_ADMIN).
        task = await db.scalar(
            sa.select(Task).where(Task.id == task_id, Task.user_id == auth.user.id)
        )
        if task is None:
            raise NotFoundError(message="Task not found.", code="TASK_NOT_FOUND")

        filters = [
            TaskMemoryRetrieval.task_id == task.id,
            TaskMemoryRetrieval.user_id == auth.user.id,
        ]
        if plan_id is not None:
            filters.append(TaskMemoryRetrieval.plan_id == plan_id)

        rows = list(
            (
                await db.scalars(
                    sa.select(TaskMemoryRetrieval)
                    .where(*filters)
                    .order_by(
                        TaskMemoryRetrieval.created_at.desc(),
                        TaskMemoryRetrieval.score.desc(),
                    )
                )
            ).all()
        )
        degraded_event = await db.scalar(
            sa.select(TaskEvent.id)
            .where(
                TaskEvent.task_id == task.id,
                TaskEvent.user_id == auth.user.id,
                TaskEvent.event_type == "memory.retrieval_degraded",
            )
            .limit(1)
        )
        items = [
            TaskMemoryRetrievalResponse(
                id=row.id,
                task_id=row.task_id,
                plan_id=row.plan_id,
                source_kind=row.source_kind,  # type: ignore[arg-type]
                memory_id=row.memory_id,
                document_id=row.document_id,
                chunk_id=row.chunk_id,
                retrieval_mode=row.retrieval_mode,  # type: ignore[arg-type]
                score=float(row.score),
                excerpt=row.excerpt,
                metadata=dict(row.metadata_json or {}),
                created_at=row.created_at,
            )
            for row in rows
        ]
        return TaskContextResponse(
            task_id=task.id,
            plan_id=plan_id if plan_id is not None else task.current_plan_id,
            degraded=degraded_event is not None,
            items=items,
            total=len(items),
        )

    @staticmethod
    async def advance_task(
        db: AsyncSession,
        *,
        task_id: uuid.UUID,
        auth: AuthContext,
        settings: Settings,
        tool_registry: ToolRegistry,
        bridge_manager: BridgeConnectionManager,
        redis: Redis | None = None,
        enqueue_fn: EnqueueExecutionFn | None = None,
        provider_registry: ProviderRegistry | None = None,
        enqueue_extract_fn: EnqueueMemoryExtractFn | None = None,
        metadata: TaskMetadata | None = None,
    ) -> tuple[Task, TaskPlan, list[TaskStep]]:
        """Dispatch all dependency-ready steps of the active plan via M3 ExecutionRuntime."""
        meta = metadata or TaskMetadata()
        task = await db.scalar(
            sa.select(Task)
            .where(Task.id == task_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if task is None:
            raise NotFoundError(message="Task not found.", code="TASK_NOT_FOUND")
        if task.user_id != auth.user.id:
            raise AuthorizationError(
                message="Only the task owner can execute this task.",
                code="RESOURCE_ACCESS_DENIED",
            )
        if task.current_plan_id is None:
            raise ConflictError(
                message="Task cannot execute before a validated plan exists.",
                code="TASK_NOT_PLANNED",
            )
        if task.status not in (
            TaskStatus.READY.value,
            TaskStatus.RUNNING.value,
            TaskStatus.AWAITING_APPROVAL.value,
        ):
            raise ConflictError(
                message=f"Task in status '{task.status}' cannot be executed.",
                code="INVALID_TASK_TRANSITION",
            )

        plan = await db.scalar(
            sa.select(TaskPlan)
            .where(TaskPlan.id == task.current_plan_id, TaskPlan.task_id == task.id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if plan is None or plan.status not in (
            TaskPlanStatus.VALIDATED.value,
            TaskPlanStatus.ACTIVE.value,
        ):
            raise ConflictError(
                message="Task does not have an active validated plan.",
                code="INVALID_PLAN_STATE",
            )

        steps = list(
            (
                await db.scalars(
                    sa.select(TaskStep)
                    .where(TaskStep.plan_id == plan.id)
                    .order_by(TaskStep.step_order.asc())
                    .with_for_update()
                    .execution_options(populate_existing=True)
                )
            ).all()
        )
        completed_keys = {
            s.step_key for s in steps if s.status == TaskStepStatus.COMPLETED.value
        }
        runnable = [
            s
            for s in steps
            if s.status == TaskStepStatus.PENDING.value
            and all(dep in completed_keys for dep in s.dependencies)
        ]
        has_awaiting_approval = any(
            s.status == TaskStepStatus.AWAITING_APPROVAL.value for s in steps
        )
        has_active_running = any(
            s.status in (TaskStepStatus.READY.value, TaskStepStatus.RUNNING.value)
            for s in steps
        )

        now = datetime.now(UTC)
        plan.status = TaskPlanStatus.ACTIVE.value
        if task.started_at is None:
            task.started_at = now
        if runnable:
            if task.status == TaskStatus.READY.value or (
                task.status == TaskStatus.AWAITING_APPROVAL.value and not has_awaiting_approval
            ):
                transition_task_status(task, TaskStatus.RUNNING)
        else:
            if steps and all(s.status == TaskStepStatus.COMPLETED.value for s in steps):
                if task.status in (TaskStatus.READY.value, TaskStatus.AWAITING_APPROVAL.value):
                    transition_task_status(task, TaskStatus.RUNNING)
            elif (
                has_awaiting_approval
                and not has_active_running
                and task.status == TaskStatus.RUNNING.value
            ):
                transition_task_status(task, TaskStatus.AWAITING_APPROVAL)

        active_task_id = task.id
        active_plan_id = plan.id
        active_user_id = task.user_id
        prefs = dict(task.execution_preferences_json)
        all_completed = bool(steps) and all(
            s.status == TaskStepStatus.COMPLETED.value for s in steps
        )
        runnable_specs = [(s.id, list(s.dependencies)) for s in runnable]
        await db.commit()

        if not runnable_specs:
            if all_completed:
                return await TaskOrchestratorService._verify_and_complete(
                    db,
                    task_id=active_task_id,
                    plan_id=active_plan_id,
                    redis=redis,
                    settings=settings,
                    provider_registry=provider_registry,
                    enqueue_extract_fn=enqueue_extract_fn,
                )
            reloaded_task = await db.scalar(sa.select(Task).where(Task.id == active_task_id))
            reloaded_plan = await db.scalar(
                sa.select(TaskPlan).where(TaskPlan.id == active_plan_id)
            )
            reloaded_steps = list(
                (
                    await db.scalars(
                        sa.select(TaskStep)
                        .where(TaskStep.plan_id == active_plan_id)
                        .order_by(TaskStep.step_order.asc())
                        .execution_options(populate_existing=True)
                    )
                ).all()
            )
            assert reloaded_task is not None and reloaded_plan is not None
            return reloaded_task, reloaded_plan, reloaded_steps

        pref_device_id = _parse_optional_uuid(prefs.get("device_id"), "device_id")
        pref_workspace_id = _parse_optional_uuid(prefs.get("workspace_id"), "workspace_id")
        exec_meta = ExecutionMetadata(ip_address=meta.ip_address, user_agent=meta.user_agent)

        for candidate_step_id, candidate_deps in runnable_specs:
            # Atomic claim transaction under Task lock + conditional status='pending' guard
            task_row = await db.scalar(
                sa.select(Task)
                .where(Task.id == active_task_id)
                .with_for_update()
                .execution_options(populate_existing=True)
            )
            if (
                task_row is None
                or task_row.current_plan_id != active_plan_id
                or task_row.status
                in (
                    TaskStatus.CANCELLED.value,
                    TaskStatus.FAILED.value,
                    TaskStatus.EXPIRED.value,
                    TaskStatus.COMPLETED.value,
                )
            ):
                await db.rollback()
                break

            plan_steps = list(
                (
                    await db.scalars(
                        sa.select(TaskStep)
                        .where(TaskStep.plan_id == active_plan_id)
                        .execution_options(populate_existing=True)
                    )
                ).all()
            )
            completed_now = {
                s.step_key for s in plan_steps if s.status == TaskStepStatus.COMPLETED.value
            }
            if not all(dep in completed_now for dep in candidate_deps):
                await db.rollback()
                continue

            claim_now = datetime.now(UTC)
            claimed_row = (
                await db.execute(
                    sa.update(TaskStep)
                    .where(
                        TaskStep.id == candidate_step_id,
                        TaskStep.plan_id == active_plan_id,
                        TaskStep.status == TaskStepStatus.PENDING.value,
                    )
                    .values(
                        status=TaskStepStatus.READY.value,
                        attempt=TaskStep.attempt + 1,
                        started_at=sa.func.coalesce(TaskStep.started_at, claim_now),
                    )
                    .returning(TaskStep.id, TaskStep.attempt)
                )
            ).first()
            if claimed_row is None:
                await db.rollback()
                continue

            step_row = await db.scalar(
                sa.select(TaskStep)
                .where(TaskStep.id == candidate_step_id)
                .execution_options(populate_existing=True)
            )
            assert step_row is not None
            if step_row.input_ciphertext is None:
                await db.rollback()
                raise ConflictError(
                    message=(
                        f"Encrypted input for step '{step_row.step_key}' has already been purged."
                    ),
                    code="STEP_INPUT_PURGED",
                )

            decrypted_args = decrypt_step_input(
                step_row.input_ciphertext,
                step_id=step_row.id,
                task_id=step_row.task_id,
                user_id=step_row.user_id,
                tool_name=step_row.tool_name,
                tool_version=step_row.tool_version,
                expected_input_hash=step_row.input_hash,
                settings=settings,
            )
            idem_key = (
                f"task:{active_task_id}:plan:{active_plan_id}:step:{step_row.step_key}:"
                f"attempt:{step_row.attempt}"
            )
            step_id = step_row.id
            step_tool_name = step_row.tool_name
            step_tool_version = step_row.tool_version
            step_exec_target = step_row.execution_target
            step_timeout = step_row.constraints_json.get("timeout_seconds")
            step_agent_version_id = step_row.agent_version_id
            step_autonomy = task_row.autonomy_level
            step_data_cls = DataClassification(task_row.data_classification)
            await db.commit()

            try:
                execution = await ExecutionRuntimeService.submit_execution(
                    db,
                    auth=auth,
                    payload=CreateExecutionRequest(
                        tool_name=step_tool_name,
                        tool_version=step_tool_version,
                        arguments=decrypted_args,
                        execution_target=(
                            ExecutionTarget(step_exec_target) if step_exec_target else None
                        ),
                        device_id=pref_device_id,
                        workspace_id=pref_workspace_id,
                        autonomy_level=step_autonomy,  # type: ignore[arg-type]
                        data_classification=step_data_cls,
                        timeout_seconds=step_timeout,
                        idempotency_key=idem_key,
                        task_id=active_task_id,
                        step_id=step_id,
                        agent_version_id=step_agent_version_id,
                    ),
                    settings=settings,
                    registry=tool_registry,
                    bridge_manager=bridge_manager,
                    redis=redis,
                    enqueue_fn=None,
                    metadata=exec_meta,
                )
            except Exception as exc:
                await db.rollback()
                fail_now = datetime.now(UTC)
                err_code = exc.code if isinstance(exc, AtlasError) else "STEP_SUBMISSION_FAILED"
                err_msg = exc.message if isinstance(exc, AtlasError) else str(exc)[:300]
                err_payload = {"code": err_code, "message": err_msg}
                sibling_exec_ids: list[uuid.UUID] = []
                task_failed = await db.scalar(
                    sa.select(Task)
                    .where(Task.id == active_task_id)
                    .with_for_update()
                    .execution_options(populate_existing=True)
                )
                plan_failed = await db.scalar(
                    sa.select(TaskPlan)
                    .where(TaskPlan.id == active_plan_id)
                    .with_for_update()
                    .execution_options(populate_existing=True)
                )
                all_plan_steps = list(
                    (
                        await db.scalars(
                            sa.select(TaskStep)
                            .where(TaskStep.plan_id == active_plan_id)
                            .with_for_update()
                            .execution_options(populate_existing=True)
                        )
                    ).all()
                )
                failed_step = next((s for s in all_plan_steps if s.id == step_id), None)
                if (
                    task_failed is not None
                    and task_failed.status
                    not in (
                        TaskStatus.COMPLETED.value,
                        TaskStatus.CANCELLED.value,
                        TaskStatus.EXPIRED.value,
                    )
                    and plan_failed is not None
                    and failed_step is not None
                ):
                    failed_step.status = TaskStepStatus.FAILED.value
                    failed_step.error_json = err_payload
                    failed_step.finished_at = fail_now
                    for st in all_plan_steps:
                        if st.id != step_id and st.status in (
                            TaskStepStatus.READY.value,
                            TaskStepStatus.AWAITING_APPROVAL.value,
                            TaskStepStatus.RUNNING.value,
                        ):
                            st.status = TaskStepStatus.CANCELLED.value
                            st.finished_at = fail_now
                            if st.latest_execution_id is not None:
                                sibling_exec_ids.append(st.latest_execution_id)
                    plan_failed.status = TaskPlanStatus.FAILED.value
                    if task_failed.status != TaskStatus.FAILED.value:
                        transition_task_status(task_failed, TaskStatus.FAILED)
                    task_failed.error_json = err_payload
                    task_failed.finished_at = fail_now
                    await TaskEventRecorder.record(
                        db,
                        task_id=active_task_id,
                        user_id=active_user_id,
                        event_type="step.failed",
                        payload={
                            "step_id": str(failed_step.id),
                            "step_key": failed_step.step_key,
                            "error": err_payload,
                        },
                        redis=redis,
                    )
                    await TaskEventRecorder.record(
                        db,
                        task_id=active_task_id,
                        user_id=active_user_id,
                        event_type="task.failed",
                        payload=err_payload,
                        redis=redis,
                    )
                    failed_step_key = failed_step.step_key
                    await db.commit()
                    await TaskOrchestratorService._cancel_sibling_executions(
                        db,
                        user_id=active_user_id,
                        execution_ids=sibling_exec_ids,
                        bridge_manager=bridge_manager,
                        redis=redis,
                        reason=f"Sibling step submission failed ({failed_step_key})",
                    )
                else:
                    await db.rollback()
                raise

            task_locked = await db.scalar(
                sa.select(Task)
                .where(Task.id == active_task_id)
                .with_for_update()
                .execution_options(populate_existing=True)
            )
            plan_locked = await db.scalar(
                sa.select(TaskPlan)
                .where(TaskPlan.id == active_plan_id)
                .with_for_update()
                .execution_options(populate_existing=True)
            )
            step_locked = await db.scalar(
                sa.select(TaskStep)
                .where(TaskStep.id == step_id)
                .with_for_update()
                .execution_options(populate_existing=True)
            )
            exec_id = execution.id
            exec_status = execution.status
            is_task_terminal = (
                task_locked is None
                or task_locked.current_plan_id != active_plan_id
                or task_locked.status
                in (
                    TaskStatus.CANCELLED.value,
                    TaskStatus.EXPIRED.value,
                    TaskStatus.FAILED.value,
                    TaskStatus.COMPLETED.value,
                )
                or plan_locked is None
                or plan_locked.status
                not in (TaskPlanStatus.VALIDATED.value, TaskPlanStatus.ACTIVE.value)
                or step_locked is None
            )
            if is_task_terminal:
                terminal_reason = (
                    task_locked.status if task_locked is not None else "deleted"
                )
                abort_now = datetime.now(UTC)
                if step_locked is not None:
                    step_locked.latest_execution_id = exec_id
                    if step_locked.status == TaskStepStatus.READY.value:
                        step_locked.status = TaskStepStatus.CANCELLED.value
                        step_locked.finished_at = abort_now
                    if task_locked is not None and task_locked.status in (
                        TaskStatus.CANCELLED.value,
                        TaskStatus.EXPIRED.value,
                    ):
                        _purge_step_input(step_locked, abort_now)
                    await db.commit()
                else:
                    await db.rollback()
                if exec_status in _NON_TERMINAL_EXECUTION_STATUSES:
                    await TaskOrchestratorService._cancel_sibling_executions(
                        db,
                        user_id=active_user_id,
                        execution_ids=[exec_id],
                        bridge_manager=bridge_manager,
                        redis=redis,
                        reason=f"Parent task became {terminal_reason} before dispatch",
                    )
                break

            step_locked.latest_execution_id = exec_id
            step_key_snap = step_locked.step_key

            if exec_status == ExecutionStatus.DENIED.value:
                deny_now = datetime.now(UTC)
                step_locked.status = TaskStepStatus.FAILED.value
                step_locked.error_json = execution.error_json
                step_locked.finished_at = deny_now
                _purge_step_input(step_locked, deny_now)

                all_plan_steps = list(
                    (
                        await db.scalars(
                            sa.select(TaskStep)
                            .where(TaskStep.plan_id == active_plan_id)
                            .with_for_update()
                            .execution_options(populate_existing=True)
                        )
                    ).all()
                )
                sibling_exec_ids = []
                for st in all_plan_steps:
                    if st.id != step_locked.id and st.status in (
                        TaskStepStatus.READY.value,
                        TaskStepStatus.AWAITING_APPROVAL.value,
                        TaskStepStatus.RUNNING.value,
                    ):
                        st.status = TaskStepStatus.CANCELLED.value
                        st.finished_at = deny_now
                        if st.latest_execution_id is not None:
                            sibling_exec_ids.append(st.latest_execution_id)

                plan_locked.status = TaskPlanStatus.FAILED.value
                if task_locked.status != TaskStatus.FAILED.value:
                    transition_task_status(task_locked, TaskStatus.FAILED)
                task_locked.error_json = execution.error_json
                task_locked.finished_at = deny_now
                await TaskEventRecorder.record(
                    db,
                    task_id=active_task_id,
                    user_id=active_user_id,
                    event_type="step.failed",
                    payload={
                        "step_id": str(step_locked.id),
                        "step_key": step_key_snap,
                        "execution_id": str(exec_id),
                        "error": execution.error_json,
                    },
                    redis=redis,
                )
                await TaskEventRecorder.record(
                    db,
                    task_id=active_task_id,
                    user_id=active_user_id,
                    event_type="task.failed",
                    payload=execution.error_json or {},
                    redis=redis,
                )
                await db.commit()
                await TaskOrchestratorService._cancel_sibling_executions(
                    db,
                    user_id=active_user_id,
                    execution_ids=sibling_exec_ids,
                    bridge_manager=bridge_manager,
                    redis=redis,
                    reason=f"Sibling step denied ({step_key_snap})",
                )
                break

            if exec_status == ExecutionStatus.AWAITING_APPROVAL.value:
                step_locked.status = TaskStepStatus.AWAITING_APPROVAL.value
                if task_locked.status != TaskStatus.AWAITING_APPROVAL.value:
                    transition_task_status(task_locked, TaskStatus.AWAITING_APPROVAL)
                await TaskEventRecorder.record(
                    db,
                    task_id=active_task_id,
                    user_id=active_user_id,
                    event_type="step.awaiting_approval",
                    payload={
                        "step_id": str(step_locked.id),
                        "step_key": step_key_snap,
                        "execution_id": str(exec_id),
                        "tool_name": step_locked.tool_name,
                    },
                    redis=redis,
                )
                await db.commit()
                continue

            step_locked.status = TaskStepStatus.RUNNING.value
            await TaskEventRecorder.record(
                db,
                task_id=active_task_id,
                user_id=active_user_id,
                event_type="step.dispatched",
                payload={
                    "step_id": str(step_locked.id),
                    "step_key": step_key_snap,
                    "execution_id": str(exec_id),
                    "agent_version_id": str(step_locked.agent_version_id),
                    "tool_name": step_locked.tool_name,
                },
                redis=redis,
            )
            await db.commit()

            if enqueue_fn is not None:
                try:
                    await enqueue_fn(exec_id)
                except Exception as exc:
                    fail_now = datetime.now(UTC)
                    locked_exec = await db.scalar(
                        sa.select(Execution)
                        .where(Execution.id == exec_id)
                        .with_for_update()
                        .execution_options(populate_existing=True)
                    )
                    if (
                        locked_exec is not None
                        and locked_exec.status == ExecutionStatus.QUEUED.value
                    ):
                        transition_execution_status(locked_exec, ExecutionStatus.FAILED)
                        locked_exec.error_json = {
                            "code": "QUEUE_UNAVAILABLE",
                            "message": "Failed to enqueue execution worker job.",
                        }
                        locked_exec.finished_at = fail_now
                        await db.commit()
                    await TaskOrchestratorService.sync_execution_result(
                        db,
                        execution_id=exec_id,
                        settings=settings,
                        tool_registry=tool_registry,
                        bridge_manager=bridge_manager,
                        redis=redis,
                        enqueue_fn=None,
                    )
                    raise AtlasError(
                        code="QUEUE_UNAVAILABLE",
                        message="Execution job queue is unavailable.",
                        status_code=503,
                    ) from exc

        final_task = await db.scalar(
            sa.select(Task)
            .where(Task.id == active_task_id)
            .execution_options(populate_existing=True)
        )
        final_plan = await db.scalar(
            sa.select(TaskPlan)
            .where(TaskPlan.id == active_plan_id)
            .execution_options(populate_existing=True)
        )
        final_steps = list(
            (
                await db.scalars(
                    sa.select(TaskStep)
                    .where(TaskStep.plan_id == active_plan_id)
                    .order_by(TaskStep.step_order.asc())
                    .execution_options(populate_existing=True)
                )
            ).all()
        )
        assert final_task is not None and final_plan is not None
        return final_task, final_plan, final_steps

    @staticmethod
    async def _verify_and_complete(
        db: AsyncSession,
        *,
        task_id: uuid.UUID,
        plan_id: uuid.UUID,
        redis: Redis | None = None,
        settings: Settings | None = None,
        provider_registry: ProviderRegistry | None = None,
        enqueue_extract_fn: EnqueueMemoryExtractFn | None = None,
    ) -> tuple[Task, TaskPlan, list[TaskStep]]:
        """Deterministic Verification Gate (Blueprint Section 5.10 & 8.2)."""
        task = await db.scalar(
            sa.select(Task)
            .where(Task.id == task_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        plan = await db.scalar(
            sa.select(TaskPlan)
            .where(TaskPlan.id == plan_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        steps = list(
            (
                await db.scalars(
                    sa.select(TaskStep)
                    .where(TaskStep.plan_id == plan_id)
                    .order_by(TaskStep.step_order.asc())
                    .with_for_update()
                    .execution_options(populate_existing=True)
                )
            ).all()
        )
        assert task is not None and plan is not None

        if task.status == TaskStatus.COMPLETED.value:
            return task, plan, steps

        if task.status != TaskStatus.VERIFYING.value:
            transition_task_status(task, TaskStatus.VERIFYING)
            await TaskEventRecorder.record(
                db,
                task_id=task.id,
                user_id=task.user_id,
                event_type="task.verifying",
                payload={"plan_id": str(plan.id), "step_count": len(steps)},
                redis=redis,
            )

        verification_failures: list[str] = []
        outputs_by_step: dict[str, Any] = {}
        for st in steps:
            if st.status != TaskStepStatus.COMPLETED.value or st.error_json is not None:
                verification_failures.append(st.step_key)
            else:
                outputs_by_step[st.step_key] = st.output_json

        now = datetime.now(UTC)
        if verification_failures:
            plan.status = TaskPlanStatus.FAILED.value
            transition_task_status(task, TaskStatus.FAILED)
            task.error_json = {
                "code": "VERIFICATION_FAILED",
                "message": f"Task steps failed verification: {verification_failures}",
            }
            task.finished_at = now
            await TaskEventRecorder.record(
                db,
                task_id=task.id,
                user_id=task.user_id,
                event_type="task.failed",
                payload=task.error_json,
                redis=redis,
            )
            await db.commit()
            return task, plan, steps

        plan.status = TaskPlanStatus.COMPLETED.value
        for st in steps:
            _purge_step_input(st, now)
        task.result_json = {
            "summary": plan.graph_json.get("summary", task.title),
            "steps_completed": len(steps),
            "outputs": outputs_by_step,
        }
        task.error_json = None
        task.finished_at = now
        transition_task_status(task, TaskStatus.COMPLETED)
        await TaskEventRecorder.record(
            db,
            task_id=task.id,
            user_id=task.user_id,
            event_type="task.completed",
            payload={"plan_id": str(plan.id), "steps_completed": len(steps)},
            redis=redis,
        )
        await AuditService.record(
            db,
            "task.completed",
            user_id=task.user_id,
            resource_type="task",
            resource_id=task.id,
            metadata={"plan_id": str(plan.id), "steps_completed": len(steps)},
        )
        await db.commit()

        # Post-commit fault-isolated memory hooks: failures must never roll back completion.
        try:
            await capture_task_episodic_memory(
                db,
                task_id=task.id,
                settings=settings or get_settings(),
                provider_registry=provider_registry,
            )
        except Exception as exc:
            with contextlib.suppress(Exception):
                await db.rollback()
            logger.warning(
                "task_episodic_capture_failed",
                task_id=str(task.id),
                error=type(exc).__name__,
            )

        if enqueue_extract_fn is not None:
            try:
                if await should_auto_extract_task_memories(db, task=task):
                    await enqueue_extract_fn(task.id)
            except Exception as exc:
                with contextlib.suppress(Exception):
                    await db.rollback()
                logger.warning(
                    "task_memory_extract_enqueue_failed",
                    task_id=str(task.id),
                    error=type(exc).__name__,
                )

        return task, plan, steps

    @staticmethod
    async def sync_execution_result(
        db: AsyncSession,
        *,
        execution_id: uuid.UUID,
        settings: Settings,
        tool_registry: ToolRegistry,
        bridge_manager: BridgeConnectionManager,
        redis: Redis | None = None,
        enqueue_fn: EnqueueExecutionFn | None = None,
        provider_registry: ProviderRegistry | None = None,
        enqueue_extract_fn: EnqueueMemoryExtractFn | None = None,
    ) -> Task | None:
        """Propagate M3 Execution outcomes back into TaskStep & Task DAG progression."""
        execution = await db.scalar(sa.select(Execution).where(Execution.id == execution_id))
        if execution is None or execution.task_id is None or execution.step_id is None:
            return None

        task = await db.scalar(
            sa.select(Task)
            .where(Task.id == execution.task_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if task is None:
            return None
        if task.status in (
            TaskStatus.CANCELLED.value,
            TaskStatus.COMPLETED.value,
            TaskStatus.EXPIRED.value,
            TaskStatus.FAILED.value,
        ):
            return task

        step = await db.scalar(
            sa.select(TaskStep)
            .where(TaskStep.id == execution.step_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if step is None or step.latest_execution_id != execution.id:
            return task

        plan = await db.scalar(
            sa.select(TaskPlan)
            .where(TaskPlan.id == step.plan_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if plan is None:
            return task

        now = datetime.now(UTC)
        ex_status = execution.status
        task_user_id = task.user_id
        step_key_snap = step.step_key

        if ex_status == ExecutionStatus.QUEUED.value:
            step.status = TaskStepStatus.RUNNING.value
            other_awaiting = await db.scalar(
                sa.select(TaskStep.id)
                .where(
                    TaskStep.plan_id == plan.id,
                    TaskStep.id != step.id,
                    TaskStep.status == TaskStepStatus.AWAITING_APPROVAL.value,
                )
                .limit(1)
            )
            if (
                task.status == TaskStatus.AWAITING_APPROVAL.value
                and other_awaiting is None
            ):
                transition_task_status(task, TaskStatus.RUNNING)
            await TaskEventRecorder.record(
                db,
                task_id=task.id,
                user_id=task.user_id,
                event_type="step.resumed",
                payload={"step_key": step.step_key, "execution_id": str(execution.id)},
                redis=redis,
            )
            await db.commit()
            return task

        if ex_status == ExecutionStatus.COMPLETED.value:
            step.status = TaskStepStatus.COMPLETED.value
            step.output_json = execution.output_json or {}
            step.error_json = None
            step.finished_at = now
            _purge_step_input(step, now)
            await TaskEventRecorder.record(
                db,
                task_id=task.id,
                user_id=task.user_id,
                event_type="step.completed",
                payload={"step_key": step.step_key, "execution_id": str(execution.id)},
                redis=redis,
            )
            await db.commit()

            # Check if all steps completed or advance downstream dependencies
            all_steps = list(
                (
                    await db.scalars(
                        sa.select(TaskStep)
                        .where(TaskStep.plan_id == plan.id)
                        .order_by(TaskStep.step_order.asc())
                    )
                ).all()
            )
            if all(s.status == TaskStepStatus.COMPLETED.value for s in all_steps):
                completed_task, _, _ = await TaskOrchestratorService._verify_and_complete(
                    db,
                    task_id=task.id,
                    plan_id=plan.id,
                    redis=redis,
                    settings=settings,
                    provider_registry=provider_registry,
                    enqueue_extract_fn=enqueue_extract_fn,
                )
                return completed_task

            user = await db.scalar(sa.select(User).where(User.id == task.user_id))
            if user is not None:
                roles, perms = await RBACService.get_user_roles_and_permissions(db, user.id)
                owner_auth = AuthContext(user=user, session=None, roles=roles, permissions=perms)
                advanced_task, _, _ = await TaskOrchestratorService.advance_task(
                    db,
                    task_id=task.id,
                    auth=owner_auth,
                    settings=settings,
                    tool_registry=tool_registry,
                    bridge_manager=bridge_manager,
                    redis=redis,
                    enqueue_fn=enqueue_fn,
                    provider_registry=provider_registry,
                    enqueue_extract_fn=enqueue_extract_fn,
                )
                return advanced_task
            return task

        if ex_status in (
            ExecutionStatus.FAILED.value,
            ExecutionStatus.TIMED_OUT.value,
            ExecutionStatus.DENIED.value,
        ):
            step.status = TaskStepStatus.FAILED.value
            step.error_json = execution.error_json or {"code": ex_status.upper()}
            step.finished_at = now
            if ex_status == ExecutionStatus.DENIED.value:
                _purge_step_input(step, now)

            all_plan_steps = list(
                (
                    await db.scalars(
                        sa.select(TaskStep)
                        .where(TaskStep.plan_id == plan.id)
                        .with_for_update()
                        .execution_options(populate_existing=True)
                    )
                ).all()
            )
            sibling_exec_ids: list[uuid.UUID] = []
            for st in all_plan_steps:
                if st.id != step.id and st.status in (
                    TaskStepStatus.READY.value,
                    TaskStepStatus.AWAITING_APPROVAL.value,
                    TaskStepStatus.RUNNING.value,
                ):
                    st.status = TaskStepStatus.CANCELLED.value
                    st.finished_at = now
                    if (
                        st.latest_execution_id is not None
                        and st.latest_execution_id != execution.id
                    ):
                        sibling_exec_ids.append(st.latest_execution_id)

            plan.status = TaskPlanStatus.FAILED.value
            if task.status != TaskStatus.FAILED.value:
                transition_task_status(task, TaskStatus.FAILED)
            task.error_json = step.error_json
            task.finished_at = now
            await TaskEventRecorder.record(
                db,
                task_id=task.id,
                user_id=task.user_id,
                event_type="step.failed",
                payload={
                    "step_key": step.step_key,
                    "execution_id": str(execution.id),
                    "error": step.error_json,
                },
                redis=redis,
            )
            await TaskEventRecorder.record(
                db,
                task_id=task.id,
                user_id=task.user_id,
                event_type="task.failed",
                payload=task.error_json or {},
                redis=redis,
            )
            await db.commit()
            await TaskOrchestratorService._cancel_sibling_executions(
                db,
                user_id=task_user_id,
                execution_ids=sibling_exec_ids,
                bridge_manager=bridge_manager,
                redis=redis,
                reason=f"Sibling task step failed ({step_key_snap})",
            )
            reloaded_task = await db.scalar(sa.select(Task).where(Task.id == execution.task_id))
            return reloaded_task or task

        if ex_status == ExecutionStatus.EXPIRED.value:
            step.status = TaskStepStatus.FAILED.value
            step.error_json = execution.error_json or {"code": "APPROVAL_EXPIRED"}
            step.finished_at = now
            plan.status = TaskPlanStatus.FAILED.value
            all_plan_steps = list(
                (
                    await db.scalars(
                        sa.select(TaskStep)
                        .where(TaskStep.plan_id == plan.id)
                        .with_for_update()
                        .execution_options(populate_existing=True)
                    )
                ).all()
            )
            sibling_exec_ids = []
            for st in all_plan_steps:
                if st.id != step.id and st.status in (
                    TaskStepStatus.PENDING.value,
                    TaskStepStatus.READY.value,
                    TaskStepStatus.AWAITING_APPROVAL.value,
                    TaskStepStatus.RUNNING.value,
                ):
                    st.status = TaskStepStatus.CANCELLED.value
                    st.finished_at = now
                    if (
                        st.latest_execution_id is not None
                        and st.latest_execution_id != execution.id
                    ):
                        sibling_exec_ids.append(st.latest_execution_id)
                _purge_step_input(st, now)
            _purge_step_input(step, now)
            if task.status != TaskStatus.EXPIRED.value:
                transition_task_status(task, TaskStatus.EXPIRED)
            task.error_json = step.error_json
            task.finished_at = now
            await TaskEventRecorder.record(
                db,
                task_id=task.id,
                user_id=task.user_id,
                event_type="task.expired",
                payload={"step_key": step.step_key, "execution_id": str(execution.id)},
                redis=redis,
            )
            await db.commit()
            await TaskOrchestratorService._cancel_sibling_executions(
                db,
                user_id=task_user_id,
                execution_ids=sibling_exec_ids,
                bridge_manager=bridge_manager,
                redis=redis,
                reason=f"Parent task expired ({step_key_snap})",
            )
            reloaded_task = await db.scalar(sa.select(Task).where(Task.id == execution.task_id))
            return reloaded_task or task

        if ex_status == ExecutionStatus.CANCELLED.value:
            step.status = TaskStepStatus.CANCELLED.value
            step.finished_at = now
            _purge_step_input(step, now)
            if plan.status in (TaskPlanStatus.VALIDATED.value, TaskPlanStatus.ACTIVE.value):
                plan.status = TaskPlanStatus.CANCELLED.value
            all_plan_steps = list(
                (
                    await db.scalars(
                        sa.select(TaskStep)
                        .where(TaskStep.plan_id == plan.id)
                        .with_for_update()
                        .execution_options(populate_existing=True)
                    )
                ).all()
            )
            sibling_exec_ids = []
            for st in all_plan_steps:
                if st.id != step.id and st.status in (
                    TaskStepStatus.PENDING.value,
                    TaskStepStatus.READY.value,
                    TaskStepStatus.AWAITING_APPROVAL.value,
                    TaskStepStatus.RUNNING.value,
                ):
                    st.status = TaskStepStatus.CANCELLED.value
                    st.finished_at = now
                    if (
                        st.latest_execution_id is not None
                        and st.latest_execution_id != execution.id
                    ):
                        sibling_exec_ids.append(st.latest_execution_id)
                _purge_step_input(st, now)
            if task.status != TaskStatus.CANCELLED.value:
                transition_task_status(task, TaskStatus.CANCELLED)
            task.finished_at = now
            await TaskEventRecorder.record(
                db,
                task_id=task.id,
                user_id=task.user_id,
                event_type="task.cancelled",
                payload={"step_key": step.step_key, "execution_id": str(execution.id)},
                redis=redis,
            )
            await db.commit()
            await TaskOrchestratorService._cancel_sibling_executions(
                db,
                user_id=task_user_id,
                execution_ids=sibling_exec_ids,
                bridge_manager=bridge_manager,
                redis=redis,
                reason=f"Parent task cancelled ({step_key_snap})",
            )
            reloaded_task = await db.scalar(sa.select(Task).where(Task.id == execution.task_id))
            return reloaded_task or task

        return task

    @staticmethod
    async def cancel_task(
        db: AsyncSession,
        *,
        task_id: uuid.UUID,
        auth: AuthContext,
        bridge_manager: BridgeConnectionManager,
        redis: Redis | None = None,
        reason: str | None = None,
        metadata: TaskMetadata | None = None,
    ) -> Task:
        meta = metadata or TaskMetadata()
        task = await db.scalar(
            sa.select(Task)
            .where(Task.id == task_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if task is None:
            raise NotFoundError(message="Task not found.", code="TASK_NOT_FOUND")
        if task.user_id != auth.user.id:
            raise AuthorizationError(
                message="Only the task owner can cancel this task.",
                code="RESOURCE_ACCESS_DENIED",
            )
        if task.status in (
            TaskStatus.COMPLETED.value,
            TaskStatus.CANCELLED.value,
            TaskStatus.EXPIRED.value,
        ):
            raise ConflictError(
                message=f"Task in terminal status '{task.status}' cannot be cancelled.",
                code="INVALID_TASK_TRANSITION",
            )

        transition_task_status(task, TaskStatus.CANCELLED)
        task.finished_at = datetime.now(UTC)
        if reason:
            task.error_json = {"code": "TASK_CANCELLED", "message": reason}

        active_exec_ids: list[uuid.UUID] = []
        if task.current_plan_id is not None:
            active_plan = await db.scalar(
                sa.select(TaskPlan)
                .where(TaskPlan.id == task.current_plan_id)
                .with_for_update()
            )
            if active_plan is not None and active_plan.status in (
                TaskPlanStatus.VALIDATED.value,
                TaskPlanStatus.ACTIVE.value,
            ):
                active_plan.status = TaskPlanStatus.CANCELLED.value
            steps = list(
                (
                    await db.scalars(
                        sa.select(TaskStep)
                        .where(TaskStep.plan_id == task.current_plan_id)
                        .with_for_update()
                    )
                ).all()
            )
            for st in steps:
                if st.status in (
                    TaskStepStatus.PENDING.value,
                    TaskStepStatus.READY.value,
                    TaskStepStatus.AWAITING_APPROVAL.value,
                    TaskStepStatus.RUNNING.value,
                ):
                    st.status = TaskStepStatus.CANCELLED.value
                    st.finished_at = task.finished_at
                    if st.latest_execution_id is not None:
                        active_exec_ids.append(st.latest_execution_id)
                _purge_step_input(st, task.finished_at)

        await TaskEventRecorder.record(
            db,
            task_id=task.id,
            user_id=task.user_id,
            event_type="task.cancelled",
            payload={"reason": reason} if reason else {},
            redis=redis,
        )
        await AuditService.record(
            db,
            "task.cancelled",
            user_id=auth.user.id,
            resource_type="task",
            resource_id=task.id,
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
            metadata={"reason": reason},
        )
        await db.commit()

        # Propagate cancellation to active M3 executions cleanly (outside task lock).
        for exec_id in active_exec_ids:
            ex = await db.scalar(sa.select(Execution).where(Execution.id == exec_id))
            if ex is not None and ex.status in _NON_TERMINAL_EXECUTION_STATUSES:
                with contextlib.suppress(ConflictError):
                    await ExecutionRuntimeService.cancel_execution(
                        db,
                        execution_id=exec_id,
                        auth=auth,
                        bridge_manager=bridge_manager,
                        redis=redis,
                        reason=reason or "Parent task cancelled",
                    )

        reloaded = await db.scalar(sa.select(Task).where(Task.id == task_id))
        assert reloaded is not None
        return reloaded

    @staticmethod
    async def retry_task(
        db: AsyncSession,
        *,
        task_id: uuid.UUID,
        auth: AuthContext,
        settings: Settings,
        provider_registry: ProviderRegistry,
        tool_registry: ToolRegistry,
        bridge_manager: BridgeConnectionManager,
        redis: Redis | None = None,
        enqueue_fn: EnqueueExecutionFn | None = None,
        enqueue_extract_fn: EnqueueMemoryExtractFn | None = None,
        replan: bool = False,
        metadata: TaskMetadata | None = None,
    ) -> tuple[Task, TaskPlan | None, list[TaskStep]]:
        meta = metadata or TaskMetadata()
        task = await db.scalar(
            sa.select(Task)
            .where(Task.id == task_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if task is None:
            raise NotFoundError(message="Task not found.", code="TASK_NOT_FOUND")
        if task.user_id != auth.user.id:
            raise AuthorizationError(
                message="Only the task owner can retry this task.",
                code="RESOURCE_ACCESS_DENIED",
            )
        if task.status != TaskStatus.FAILED.value:
            raise ConflictError(
                message=f"Only failed tasks can be retried (current status: '{task.status}').",
                code="INVALID_TASK_TRANSITION",
            )
        if task.retry_count >= task.max_retries:
            raise ConflictError(
                message="Maximum task retry budget exceeded.",
                code="RETRY_BUDGET_EXCEEDED",
            )

        if replan or task.current_plan_id is None:
            task.retry_count += 1
            task.error_json = None
            task.finished_at = None
            await db.commit()
            return await TaskOrchestratorService.plan_task(
                db,
                task_id=task.id,
                auth=auth,
                settings=settings,
                provider_registry=provider_registry,
                tool_registry=tool_registry,
                bridge_manager=bridge_manager,
                redis=redis,
                replan=bool(task.current_plan_id is not None),
                metadata=meta,
            )

        # Reset failed/cancelled steps only if encrypted step input has not been purged.
        plan_row = await db.scalar(
            sa.select(TaskPlan)
            .where(TaskPlan.id == task.current_plan_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        assert plan_row is not None
        steps = list(
            (
                await db.scalars(
                    sa.select(TaskStep)
                    .where(TaskStep.plan_id == plan_row.id)
                    .with_for_update()
                    .execution_options(populate_existing=True)
                )
            ).all()
        )
        for st in steps:
            if (
                st.status in (TaskStepStatus.FAILED.value, TaskStepStatus.CANCELLED.value)
                and st.input_ciphertext is None
            ):
                raise ConflictError(
                    message=(
                        f"Encrypted input for step '{st.step_key}' was purged; retry with "
                        "replan=true."
                    ),
                    code="STEP_INPUT_PURGED",
                )

        task.retry_count += 1
        task.error_json = None
        task.finished_at = None
        for st in steps:
            if st.status in (TaskStepStatus.FAILED.value, TaskStepStatus.CANCELLED.value):
                st.status = TaskStepStatus.PENDING.value
                st.error_json = None
                st.finished_at = None

        plan_row.status = TaskPlanStatus.VALIDATED.value
        transition_task_status(task, TaskStatus.READY)
        await TaskEventRecorder.record(
            db,
            task_id=task.id,
            user_id=task.user_id,
            event_type="task.retried",
            payload={"retry_count": task.retry_count},
            redis=redis,
        )
        await AuditService.record(
            db,
            "task.retried",
            user_id=auth.user.id,
            resource_type="task",
            resource_id=task.id,
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
            metadata={"retry_count": task.retry_count},
        )
        task_id_snap = task.id
        await db.commit()

        return await TaskOrchestratorService.advance_task(
            db,
            task_id=task_id_snap,
            auth=auth,
            settings=settings,
            tool_registry=tool_registry,
            bridge_manager=bridge_manager,
            redis=redis,
            enqueue_fn=enqueue_fn,
            provider_registry=provider_registry,
            enqueue_extract_fn=enqueue_extract_fn,
            metadata=meta,
        )
