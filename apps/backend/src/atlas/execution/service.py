"""Authoritative M3-B Execution Runtime orchestration service."""

from __future__ import annotations

import json
import time
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

import sqlalchemy as sa
from redis.asyncio import Redis
from sqlalchemy.ext.asyncio import AsyncSession

from atlas.api.deps import AuthContext
from atlas.approvals.models import Approval
from atlas.approvals.service import ApprovalMetadata, ApprovalService
from atlas.audit.service import AuditService
from atlas.auth.models import User
from atlas.autonomy.engine import AutonomyPolicyEngine
from atlas.autonomy.models import PolicyDecisionRecord
from atlas.autonomy.schemas import PolicyEvaluationRequest
from atlas.bridge.manager import BridgeConnectionManager
from atlas.bridge.models import Device, UserWorkspace
from atlas.core.config import Settings
from atlas.core.errors import (
    AtlasError,
    AuthorizationError,
    ConflictError,
    ExecutionTimeoutError,
    NotFoundError,
    PolicyDeniedError,
    ValidationError,
)
from atlas.execution.artifacts import ArtifactStore
from atlas.execution.crypto import (
    canonicalize_json,
    compute_sha256_hex,
    decrypt_execution_input,
    encrypt_execution_input,
    redact_input_payload,
)
from atlas.execution.models import Execution, ExecutionArtifact, ToolInvocation
from atlas.execution.schemas import CreateExecutionRequest
from atlas.execution.state_machine import transition_execution_status
from atlas.rbac.permissions import PermissionCode
from atlas.rbac.service import RBACService
from atlas.tools.base import ToolExecutionContext
from atlas.tools.enums import DataClassification, ExecutionStatus, PolicyDecisionType
from atlas.tools.models import ToolDefinitionRecord
from atlas.tools.registry import ToolRegistry
from atlas.users.events import SecurityEventRecorder
from atlas.users.models import UserPreference

EnqueueExecutionFn = Callable[[uuid.UUID], Awaitable[None]]

_ACTIVE_STATUSES = (
    ExecutionStatus.EVALUATING.value,
    ExecutionStatus.AWAITING_APPROVAL.value,
    ExecutionStatus.QUEUED.value,
    ExecutionStatus.RUNNING.value,
)
_TERMINAL_PURGE_STATUSES = {
    ExecutionStatus.COMPLETED.value,
    ExecutionStatus.DENIED.value,
    ExecutionStatus.CANCELLED.value,
}


@dataclass(frozen=True)
class ExecutionMetadata:
    ip_address: str | None = None
    user_agent: str | None = None


def _purge_execution_ciphertext(execution: Execution, now: datetime) -> None:
    if execution.input_ciphertext is not None:
        execution.input_ciphertext = None
    if execution.input_purged_at is None:
        execution.input_purged_at = now


def _build_action_summary(
    *,
    tool_name: str,
    tool_version: str,
    resolved_target: str,
    redacted_input: dict[str, Any],
    data_classification: str,
) -> dict[str, Any]:
    return {
        "tool_name": tool_name,
        "tool_version": tool_version,
        "resolved_target": resolved_target,
        "data_classification": data_classification,
        "input_preview": redacted_input,
    }


class ExecutionRuntimeService:
    """Coordinates submission, encrypted payload recovery, pre-dispatch policy, and running."""

    @staticmethod
    async def _count_user_usage(
        db: AsyncSession,
        *,
        user_id: uuid.UUID,
        now: datetime,
        exclude_execution_id: uuid.UUID | None = None,
    ) -> tuple[int, int]:
        active_filters = [
            Execution.user_id == user_id,
            Execution.status.in_(_ACTIVE_STATUSES),
        ]
        hourly_filters = [
            Execution.user_id == user_id,
            Execution.created_at >= now - timedelta(hours=1),
        ]
        if exclude_execution_id is not None:
            active_filters.append(Execution.id != exclude_execution_id)
            hourly_filters.append(Execution.id != exclude_execution_id)

        active_count = int(
            await db.scalar(sa.select(sa.func.count(Execution.id)).where(*active_filters)) or 0
        )
        hourly_count = int(
            await db.scalar(sa.select(sa.func.count(Execution.id)).where(*hourly_filters)) or 0
        )
        return active_count, hourly_count

    @staticmethod
    async def _resolve_device_and_workspace(
        db: AsyncSession,
        *,
        user_id: uuid.UUID,
        device_id: uuid.UUID | None,
        workspace_id: uuid.UUID | None,
        bridge_manager: BridgeConnectionManager,
        redis: Redis | None,
        meta: ExecutionMetadata,
        action_label: str,
    ) -> tuple[Device | None, UserWorkspace | None, bool]:
        workspace: UserWorkspace | None = None
        resolved_device_id = device_id
        if workspace_id is not None:
            workspace = await db.scalar(
                sa.select(UserWorkspace).where(UserWorkspace.id == workspace_id)
            )
            if workspace is None:
                raise NotFoundError(
                    message="Workspace not found.",
                    code="WORKSPACE_NOT_FOUND",
                )
            if workspace.user_id != user_id:
                await SecurityEventRecorder.record(
                    db,
                    user_id=user_id,
                    event_type="execution.cross_user_workspace_denied",
                    severity="warning",
                    ip_address=meta.ip_address,
                    user_agent=meta.user_agent,
                    metadata={"workspace_id": str(workspace_id), "action": action_label},
                )
                await db.commit()
                raise AuthorizationError(
                    message="You do not own the requested workspace.",
                    code="RESOURCE_ACCESS_DENIED",
                )
            if resolved_device_id is not None and workspace.device_id != resolved_device_id:
                raise ValidationError(
                    message="Workspace does not belong to the specified device.",
                    code="WORKSPACE_DEVICE_MISMATCH",
                )
            resolved_device_id = workspace.device_id

        device: Device | None = None
        device_is_online = False
        if resolved_device_id is not None:
            device = await db.scalar(sa.select(Device).where(Device.id == resolved_device_id))
            if device is None:
                raise NotFoundError(message="Device not found.", code="DEVICE_NOT_FOUND")
            if device.user_id != user_id:
                await SecurityEventRecorder.record(
                    db,
                    user_id=user_id,
                    event_type="execution.cross_user_device_denied",
                    severity="warning",
                    ip_address=meta.ip_address,
                    user_agent=meta.user_agent,
                    metadata={"device_id": str(resolved_device_id), "action": action_label},
                )
                await db.commit()
                raise AuthorizationError(
                    message="You do not own the requested device.",
                    code="RESOURCE_ACCESS_DENIED",
                )
            device_is_online = await bridge_manager.is_device_online(device.id, redis=redis)

        return device, workspace, device_is_online

    @staticmethod
    async def _validate_planning_references(
        db: AsyncSession,
        *,
        user_id: uuid.UUID,
        task_id: uuid.UUID | None,
        step_id: uuid.UUID | None,
        agent_version_id: uuid.UUID | None,
        meta: ExecutionMetadata,
    ) -> None:
        """Verify ownership and scope of forward-linked task/step/agent_version references."""
        if step_id is not None and task_id is None:
            raise ValidationError(
                message="step_id requires task_id.",
                code="VALIDATION_ERROR",
            )
        if task_id is None and step_id is None and agent_version_id is None:
            return

        from atlas.agents.models import Agent, AgentVersion
        from atlas.tasks.models import Task, TaskStep

        async def _deny(ref_kind: str, ref_value: uuid.UUID) -> None:
            await SecurityEventRecorder.record(
                db,
                user_id=user_id,
                event_type="execution.invalid_planning_reference_denied",
                severity="warning",
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
                metadata={"reference_kind": ref_kind, "reference_id": str(ref_value)},
            )
            await db.commit()
            raise AuthorizationError(
                message="You do not have access to the specified planning resource.",
                code="RESOURCE_ACCESS_DENIED",
            )

        if task_id is not None:
            owned_task = await db.scalar(
                sa.select(Task.id).where(Task.id == task_id, Task.user_id == user_id)
            )
            if owned_task is None:
                await _deny("task_id", task_id)

        if step_id is not None:
            owned_step = await db.scalar(
                sa.select(TaskStep.id).where(
                    TaskStep.id == step_id,
                    TaskStep.task_id == task_id,
                    TaskStep.user_id == user_id,
                )
            )
            if owned_step is None:
                await _deny("step_id", step_id)

        if agent_version_id is not None:
            agent_scope_filter = (
                sa.or_(
                    Agent.is_task_scoped.is_(False),
                    sa.and_(Agent.scoped_task_id.is_not(None), Agent.scoped_task_id == task_id),
                )
                if task_id is not None
                else Agent.is_task_scoped.is_(False)
            )
            allowed_ver = await db.scalar(
                sa.select(AgentVersion.id)
                .join(Agent, Agent.id == AgentVersion.agent_id)
                .where(
                    AgentVersion.id == agent_version_id,
                    AgentVersion.is_active.is_(True),
                    Agent.status == "active",
                    sa.or_(Agent.owner_id.is_(None), Agent.owner_id == user_id),
                    agent_scope_filter,
                )
            )
            if allowed_ver is None:
                await _deny("agent_version_id", agent_version_id)

    @staticmethod
    async def submit_execution(
        db: AsyncSession,
        *,
        auth: AuthContext,
        payload: CreateExecutionRequest,
        settings: Settings,
        registry: ToolRegistry,
        bridge_manager: BridgeConnectionManager,
        redis: Redis | None = None,
        enqueue_fn: EnqueueExecutionFn | None = None,
        metadata: ExecutionMetadata | None = None,
    ) -> Execution:
        """Validate, encrypt, policy-evaluate, persist, and optionally enqueue execution."""
        meta = metadata or ExecutionMetadata()
        definition = registry.get_definition(payload.tool_name, payload.tool_version)
        validated_args = registry.validate_arguments(
            definition.name, definition.version, payload.arguments
        )

        # Ensure built-in ToolDefinitionRecord rows exist before persisting Execution FK.
        tool_row = await db.scalar(
            sa.select(ToolDefinitionRecord).where(
                ToolDefinitionRecord.name == definition.name,
                ToolDefinitionRecord.version == definition.version,
            )
        )
        if tool_row is None:
            await registry.sync_to_db(db)
            tool_row = await db.scalar(
                sa.select(ToolDefinitionRecord).where(
                    ToolDefinitionRecord.name == definition.name,
                    ToolDefinitionRecord.version == definition.version,
                )
            )
        assert tool_row is not None

        canonical_bytes = canonicalize_json(validated_args)
        input_hash = compute_sha256_hex(canonical_bytes)

        if payload.idempotency_key is not None:
            existing = await db.scalar(
                sa.select(Execution).where(
                    Execution.user_id == auth.user.id,
                    Execution.idempotency_key == payload.idempotency_key,
                )
            )
            if existing is not None:
                if (
                    existing.tool_name != definition.name
                    or existing.tool_version != definition.version
                    or existing.input_hash != input_hash
                ):
                    raise ConflictError(
                        message="Idempotency key was reused with different tool or input payload.",
                        code="IDEMPOTENCY_KEY_CONFLICT",
                    )
                return existing

        device, workspace, device_is_online = (
            await ExecutionRuntimeService._resolve_device_and_workspace(
                db,
                user_id=auth.user.id,
                device_id=payload.device_id,
                workspace_id=payload.workspace_id,
                bridge_manager=bridge_manager,
                redis=redis,
                meta=meta,
                action_label="submit",
            )
        )
        await ExecutionRuntimeService._validate_planning_references(
            db,
            user_id=auth.user.id,
            task_id=payload.task_id,
            step_id=payload.step_id,
            agent_version_id=payload.agent_version_id,
            meta=meta,
        )

        autonomy_level = payload.autonomy_level
        if autonomy_level is None:
            pref = await db.scalar(
                sa.select(UserPreference).where(UserPreference.user_id == auth.user.id)
            )
            autonomy_level = pref.default_autonomy_level if pref is not None else "assisted"  # type: ignore[assignment]

        timeout_seconds = payload.timeout_seconds or definition.timeout_seconds
        execution_id = uuid.uuid4()
        ciphertext, enc_hash, key_version = encrypt_execution_input(
            validated_args,
            execution_id=execution_id,
            user_id=auth.user.id,
            tool_name=definition.name,
            tool_version=definition.version,
            settings=settings,
        )
        assert enc_hash == input_hash
        redacted_raw = redact_input_payload(validated_args)
        redacted_input = redacted_raw if isinstance(redacted_raw, dict) else {"value": redacted_raw}

        now = datetime.now(UTC)
        active_count, hourly_count = await ExecutionRuntimeService._count_user_usage(
            db, user_id=auth.user.id, now=now
        )

        initial_target = (payload.execution_target or definition.default_target).value
        execution = Execution(
            id=execution_id,
            user_id=auth.user.id,
            task_id=payload.task_id,
            step_id=payload.step_id,
            agent_version_id=payload.agent_version_id,
            tool_definition_id=tool_row.id,
            tool_name=definition.name,
            tool_version=definition.version,
            execution_location=initial_target,
            device_id=device.id if device is not None else None,
            workspace_id=workspace.id if workspace is not None else None,
            status=ExecutionStatus.CREATED.value,
            autonomy_level=autonomy_level,
            data_classification=payload.data_classification.value,
            risk_class=definition.default_risk_class.value,
            attempt=1,
            idempotency_key=payload.idempotency_key,
            input_hash=input_hash,
            input_ciphertext=ciphertext,
            input_key_version=key_version,
            input_redacted_json=redacted_input,
            timeout_seconds=timeout_seconds,
        )
        db.add(execution)
        await db.flush()

        transition_execution_status(execution, ExecutionStatus.EVALUATING)
        policy_req = PolicyEvaluationRequest(
            execution_id=execution.id,
            auth=auth,
            tool=definition,
            tool_is_enabled=tool_row.is_enabled,
            arguments=validated_args,
            input_hash=input_hash,
            requested_target=payload.execution_target,
            device=device,
            device_is_online=device_is_online,
            workspace=workspace,
            autonomy_level=autonomy_level,
            data_classification=payload.data_classification,
            timeout_seconds=timeout_seconds,
            active_executions_count=active_count,
            hourly_executions_count=hourly_count,
            evaluation_phase="submission",
        )
        policy_res, _ = await AutonomyPolicyEngine.evaluate_and_persist(
            db,
            policy_req,
            settings,
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
        )
        execution.risk_class = policy_res.risk_class.value
        execution.execution_location = policy_res.resolved_target.value

        if policy_res.decision == PolicyDecisionType.DENY:
            transition_execution_status(execution, ExecutionStatus.DENIED)
            execution.error_json = {
                "code": policy_res.reason_codes[-1] if policy_res.reason_codes else "POLICY_DENIED",
                "message": "Execution denied by autonomy policy.",
                "reason_codes": policy_res.reason_codes,
            }
            execution.finished_at = now
            _purge_execution_ciphertext(execution, now)
            await AuditService.record(
                db,
                "execution.denied",
                user_id=auth.user.id,
                resource_type="execution",
                resource_id=execution.id,
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
                status="denied",
                metadata={"reason_codes": policy_res.reason_codes},
            )
            await db.commit()
            return execution

        if policy_res.decision == PolicyDecisionType.REQUIRE_APPROVAL:
            await ApprovalService.create_approval(
                db,
                execution=execution,
                action_hash=policy_res.action_hash,
                action_summary=_build_action_summary(
                    tool_name=definition.name,
                    tool_version=definition.version,
                    resolved_target=policy_res.resolved_target.value,
                    redacted_input=redacted_input,
                    data_classification=payload.data_classification.value,
                ),
                risk_class=policy_res.risk_class.value,
                ttl_seconds=payload.approval_ttl_seconds,
                settings=settings,
                metadata=ApprovalMetadata(ip_address=meta.ip_address, user_agent=meta.user_agent),
            )
            await AuditService.record(
                db,
                "execution.awaiting_approval",
                user_id=auth.user.id,
                resource_type="execution",
                resource_id=execution.id,
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
                metadata={"action_hash": policy_res.action_hash},
            )
            await db.commit()
            return execution

        transition_execution_status(execution, ExecutionStatus.QUEUED)
        await AuditService.record(
            db,
            "execution.queued",
            user_id=auth.user.id,
            resource_type="execution",
            resource_id=execution.id,
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
            metadata={"resolved_target": policy_res.resolved_target.value},
        )
        await db.commit()

        if enqueue_fn is not None:
            try:
                await enqueue_fn(execution.id)
            except Exception as exc:
                locked = await db.scalar(
                    sa.select(Execution).where(Execution.id == execution.id).with_for_update()
                )
                if locked is not None and locked.status == ExecutionStatus.QUEUED.value:
                    transition_execution_status(locked, ExecutionStatus.FAILED)
                    locked.error_json = {
                        "code": "QUEUE_UNAVAILABLE",
                        "message": "Failed to enqueue execution worker job.",
                    }
                    locked.finished_at = datetime.now(UTC)
                    await db.commit()
                raise AtlasError(
                    code="QUEUE_UNAVAILABLE",
                    message="Execution job queue is unavailable.",
                    status_code=503,
                ) from exc

        return execution

    @staticmethod
    async def dispatch_execution(
        db: AsyncSession,
        *,
        execution_id: uuid.UUID,
        settings: Settings,
        registry: ToolRegistry,
        bridge_manager: BridgeConnectionManager,
        artifact_store: ArtifactStore,
        redis: Redis | None = None,
    ) -> Execution:
        """Execute a queued execution in worker/runtime after live policy & approval rechecks."""
        execution = await db.scalar(
            sa.select(Execution)
            .where(Execution.id == execution_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if execution is None:
            raise NotFoundError(message="Execution not found.", code="EXECUTION_NOT_FOUND")
        if execution.status != ExecutionStatus.QUEUED.value:
            return execution

        now = datetime.now(UTC)
        user = await db.scalar(sa.select(User).where(User.id == execution.user_id))
        if user is None or not user.is_active or user.account_status != "active":
            transition_execution_status(execution, ExecutionStatus.DENIED)
            execution.error_json = {
                "code": "ACCOUNT_DISABLED",
                "message": "Execution owner account is inactive or disabled.",
            }
            execution.finished_at = now
            _purge_execution_ciphertext(execution, now)
            await db.commit()
            return execution

        if execution.input_ciphertext is None:
            transition_execution_status(execution, ExecutionStatus.DENIED)
            execution.error_json = {
                "code": "EXECUTION_INPUT_UNAVAILABLE",
                "message": "Encrypted execution payload was already purged.",
            }
            execution.finished_at = now
            await db.commit()
            return execution

        arguments = decrypt_execution_input(
            execution.input_ciphertext,
            execution_id=execution.id,
            user_id=execution.user_id,
            tool_name=execution.tool_name,
            tool_version=execution.tool_version,
            expected_input_hash=execution.input_hash,
            settings=settings,
        )
        definition = registry.get_definition(execution.tool_name, execution.tool_version)
        validated_args = registry.validate_arguments(
            definition.name, definition.version, arguments
        )
        tool_row = await db.scalar(
            sa.select(ToolDefinitionRecord).where(
                ToolDefinitionRecord.id == execution.tool_definition_id
            )
        )
        tool_is_enabled = bool(tool_row.is_enabled) if tool_row is not None else False

        roles, permissions = await RBACService.get_user_roles_and_permissions(db, user.id)
        auth = AuthContext(user=user, session=None, roles=roles, permissions=permissions)

        device = (
            await db.scalar(sa.select(Device).where(Device.id == execution.device_id))
            if execution.device_id is not None
            else None
        )
        workspace = (
            await db.scalar(
                sa.select(UserWorkspace).where(UserWorkspace.id == execution.workspace_id)
            )
            if execution.workspace_id is not None
            else None
        )
        device_is_online = (
            await bridge_manager.is_device_online(device.id, redis=redis)
            if device is not None
            else False
        )
        active_count, hourly_count = await ExecutionRuntimeService._count_user_usage(
            db, user_id=user.id, now=now, exclude_execution_id=execution.id
        )

        from atlas.tools.enums import ExecutionTarget

        resolved_target = ExecutionTarget(execution.execution_location)
        policy_req = PolicyEvaluationRequest(
            execution_id=execution.id,
            auth=auth,
            tool=definition,
            tool_is_enabled=tool_is_enabled,
            arguments=validated_args,
            input_hash=execution.input_hash,
            requested_target=resolved_target,
            device=device,
            device_is_online=device_is_online,
            workspace=workspace,
            autonomy_level=execution.autonomy_level,  # type: ignore[arg-type]
            data_classification=DataClassification(execution.data_classification),
            timeout_seconds=execution.timeout_seconds,
            active_executions_count=active_count,
            hourly_executions_count=hourly_count,
            evaluation_phase="pre_dispatch",
        )
        policy_res, _ = await AutonomyPolicyEngine.evaluate_and_persist(db, policy_req, settings)

        if policy_res.decision == PolicyDecisionType.DENY:
            transition_execution_status(execution, ExecutionStatus.DENIED)
            execution.error_json = {
                "code": policy_res.reason_codes[-1] if policy_res.reason_codes else "POLICY_DENIED",
                "message": "Execution denied during pre-dispatch policy revalidation.",
                "reason_codes": policy_res.reason_codes,
            }
            execution.finished_at = now
            _purge_execution_ciphertext(execution, now)
            await AuditService.record(
                db,
                "execution.denied_pre_dispatch",
                user_id=user.id,
                resource_type="execution",
                resource_id=execution.id,
                status="denied",
                metadata={"reason_codes": policy_res.reason_codes},
            )
            await db.commit()
            return execution

        has_approval_rows = bool(
            await db.scalar(
                sa.select(Approval.id).where(Approval.execution_id == execution.id).limit(1)
            )
        )
        if policy_res.decision == PolicyDecisionType.REQUIRE_APPROVAL or has_approval_rows:
            try:
                await ApprovalService.consume_for_execution(
                    db,
                    execution_id=execution.id,
                    attempt=execution.attempt,
                    expected_action_hash=policy_res.action_hash,
                )
            except ConflictError as exc:
                refreshed = await db.scalar(
                    sa.select(Execution)
                    .where(Execution.id == execution.id)
                    .with_for_update()
                    .execution_options(populate_existing=True)
                )
                assert refreshed is not None
                if refreshed.status == ExecutionStatus.QUEUED.value:
                    transition_execution_status(refreshed, ExecutionStatus.DENIED)
                    refreshed.error_json = {"code": exc.code, "message": exc.message}
                    refreshed.finished_at = datetime.now(UTC)
                    _purge_execution_ciphertext(refreshed, refreshed.finished_at)
                    await db.commit()
                return refreshed

            # Reload locked execution row after consume_for_execution's commit
            execution = await db.scalar(
                sa.select(Execution)
                .where(Execution.id == execution_id)
                .with_for_update()
                .execution_options(populate_existing=True)
            )
            assert execution is not None
            if execution.status != ExecutionStatus.QUEUED.value:
                return execution

        executor = registry.get_executor(definition.name, definition.version)
        if executor is None:
            transition_execution_status(execution, ExecutionStatus.FAILED)
            execution.error_json = {
                "code": "TOOL_EXECUTOR_UNAVAILABLE",
                "message": f"No executor registered for '{definition.name}@{definition.version}'.",
            }
            execution.finished_at = datetime.now(UTC)
            await db.commit()
            return execution

        transition_execution_status(execution, ExecutionStatus.RUNNING)
        if execution.started_at is None:
            execution.started_at = datetime.now(UTC)
        invocation = ToolInvocation(
            execution_id=execution.id,
            user_id=execution.user_id,
            attempt=execution.attempt,
            tool_name=definition.name,
            tool_version=definition.version,
            execution_location=execution.execution_location,
            input_hash=execution.input_hash,
            status="running",
        )
        db.add(invocation)
        await db.commit()

        exec_ctx = ToolExecutionContext(
            execution_id=execution.id,
            user_id=execution.user_id,
            settings=settings,
            resolved_target=resolved_target,
            timeout_seconds=execution.timeout_seconds,
            max_output_bytes=definition.max_output_bytes,
            workspace_id=execution.workspace_id,
            device_id=execution.device_id,
            extra={
                "bridge_manager": bridge_manager,
                "root_path_hash": workspace.root_path_hash if workspace is not None else "",
                "idempotency_key": execution.idempotency_key or str(execution.id),
                "redis": redis,
            },
        )

        started_perf = time.perf_counter()
        tool_output = None
        raised_exc: Exception | None = None
        try:
            tool_output = await executor.execute(validated_args, exec_ctx)
        except Exception as exc:
            raised_exc = exc
        duration_ms = max(0, int((time.perf_counter() - started_perf) * 1000))

        locked_exec = await db.scalar(
            sa.select(Execution)
            .where(Execution.id == execution.id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        locked_inv = await db.scalar(
            sa.select(ToolInvocation)
            .where(ToolInvocation.id == invocation.id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        assert locked_exec is not None and locked_inv is not None
        finished_now = datetime.now(UTC)
        locked_inv.duration_ms = duration_ms

        if locked_exec.status == ExecutionStatus.CANCELLED.value:
            locked_inv.status = "cancelled"
            _purge_execution_ciphertext(locked_exec, finished_now)
            await db.commit()
            return locked_exec

        if raised_exc is not None:
            if isinstance(raised_exc, ExecutionTimeoutError):
                transition_execution_status(locked_exec, ExecutionStatus.TIMED_OUT)
                locked_exec.error_json = {"code": raised_exc.code, "message": raised_exc.message}
                locked_inv.status = "timed_out"
                locked_inv.error_code = raised_exc.code
            elif isinstance(raised_exc, PolicyDeniedError):
                transition_execution_status(locked_exec, ExecutionStatus.DENIED)
                locked_exec.error_json = {"code": raised_exc.code, "message": raised_exc.message}
                _purge_execution_ciphertext(locked_exec, finished_now)
                locked_inv.status = "denied"
                locked_inv.error_code = raised_exc.code
            elif isinstance(raised_exc, AtlasError):
                transition_execution_status(locked_exec, ExecutionStatus.FAILED)
                locked_exec.error_json = {"code": raised_exc.code, "message": raised_exc.message}
                locked_inv.status = "failed"
                locked_inv.error_code = raised_exc.code
            else:
                transition_execution_status(locked_exec, ExecutionStatus.FAILED)
                locked_exec.error_json = {
                    "code": "INTERNAL_EXECUTION_ERROR",
                    "message": str(raised_exc)[:300],
                }
                locked_inv.status = "failed"
                locked_inv.error_code = "INTERNAL_EXECUTION_ERROR"

            locked_exec.finished_at = finished_now
            await AuditService.record(
                db,
                f"execution.{locked_exec.status}",
                user_id=locked_exec.user_id,
                resource_type="execution",
                resource_id=locked_exec.id,
                status="error",
                metadata={"error_code": locked_inv.error_code, "duration_ms": duration_ms},
            )
            await db.commit()
            return locked_exec

        assert tool_output is not None
        saved_artifacts = await artifact_store.save_artifacts(
            db,
            execution_id=locked_exec.id,
            user_id=locked_exec.user_id,
            payloads=tool_output.artifacts,
        )
        locked_inv.exit_code = tool_output.exit_code

        if tool_output.status == "completed":
            validated_output = registry.validate_output(
                definition.name, definition.version, tool_output.output
            )
            locked_exec.output_json = validated_output
            locked_exec.error_json = None
            locked_exec.finished_at = finished_now
            _purge_execution_ciphertext(locked_exec, finished_now)
            transition_execution_status(locked_exec, ExecutionStatus.COMPLETED)

            locked_inv.status = "completed"
            locked_inv.output_bytes = len(json.dumps(validated_output).encode("utf-8"))
            locked_inv.result_reference = str(saved_artifacts[0].id) if saved_artifacts else None
            await AuditService.record(
                db,
                "execution.completed",
                user_id=locked_exec.user_id,
                resource_type="execution",
                resource_id=locked_exec.id,
                metadata={
                    "duration_ms": duration_ms,
                    "artifact_count": len(saved_artifacts),
                },
            )
        else:
            transition_execution_status(locked_exec, ExecutionStatus.FAILED)
            locked_exec.output_json = tool_output.output or None
            locked_exec.error_json = {
                "code": tool_output.error_code or "TOOL_EXECUTION_FAILED",
                "message": tool_output.error_message or "Tool execution failed.",
            }
            locked_exec.finished_at = finished_now
            locked_inv.status = "failed"
            locked_inv.error_code = tool_output.error_code or "TOOL_EXECUTION_FAILED"
            await AuditService.record(
                db,
                "execution.failed",
                user_id=locked_exec.user_id,
                resource_type="execution",
                resource_id=locked_exec.id,
                status="error",
                metadata={"error_code": locked_inv.error_code, "duration_ms": duration_ms},
            )

        await db.commit()
        return locked_exec

    @staticmethod
    async def cancel_execution(
        db: AsyncSession,
        *,
        execution_id: uuid.UUID,
        auth: AuthContext,
        bridge_manager: BridgeConnectionManager,
        redis: Redis | None = None,
        reason: str | None = None,
        metadata: ExecutionMetadata | None = None,
    ) -> Execution:
        meta = metadata or ExecutionMetadata()
        execution = await db.scalar(
            sa.select(Execution).where(Execution.id == execution_id).with_for_update()
        )
        if execution is None:
            raise NotFoundError(message="Execution not found.", code="EXECUTION_NOT_FOUND")
        if execution.user_id != auth.user.id:
            raise AuthorizationError(
                message="Only the execution owner can cancel this execution.",
                code="RESOURCE_ACCESS_DENIED",
            )
        if execution.status in _TERMINAL_PURGE_STATUSES:
            raise ConflictError(
                message=f"Execution is already in terminal '{execution.status}' state.",
                code="EXECUTION_ALREADY_TERMINAL",
            )

        now = datetime.now(UTC)
        # Cancel any pending approval in the same transaction scope
        pending_approval = await db.scalar(
            sa.select(Approval)
            .where(Approval.execution_id == execution.id, Approval.status == "pending")
            .with_for_update()
        )
        if pending_approval is not None:
            pending_approval.status = "cancelled"
            pending_approval.decided_at = now
            pending_approval.decided_by = auth.user.id
            pending_approval.decision_reason = reason

        transition_execution_status(execution, ExecutionStatus.CANCELLED)
        execution.finished_at = now
        if reason:
            execution.error_json = {"code": "EXECUTION_CANCELLED", "message": reason}
        _purge_execution_ciphertext(execution, now)
        await AuditService.record(
            db,
            "execution.cancelled",
            user_id=auth.user.id,
            resource_type="execution",
            resource_id=execution.id,
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
            metadata={"reason": reason},
        )
        await db.commit()

        if execution.device_id is not None:
            await bridge_manager.cancel_execution(
                device_id=execution.device_id,
                execution_id=execution.id,
                correlation_id=execution.id,
                redis=redis,
            )
        return execution

    @staticmethod
    async def retry_execution(
        db: AsyncSession,
        *,
        execution_id: uuid.UUID,
        auth: AuthContext,
        settings: Settings,
        registry: ToolRegistry,
        bridge_manager: BridgeConnectionManager,
        redis: Redis | None = None,
        enqueue_fn: EnqueueExecutionFn | None = None,
        approval_ttl_seconds: int | None = None,
        metadata: ExecutionMetadata | None = None,
    ) -> Execution:
        meta = metadata or ExecutionMetadata()
        execution = await db.scalar(
            sa.select(Execution).where(Execution.id == execution_id).with_for_update()
        )
        if execution is None:
            raise NotFoundError(message="Execution not found.", code="EXECUTION_NOT_FOUND")
        if execution.user_id != auth.user.id:
            raise AuthorizationError(
                message="Only the execution owner can retry this execution.",
                code="RESOURCE_ACCESS_DENIED",
            )
        if execution.task_id is not None:
            raise ConflictError(
                message=(
                    "Task-linked executions cannot be retried directly; "
                    "use POST /api/v1/tasks/{task_id}/retry instead."
                ),
                code="TASK_MANAGED_EXECUTION",
            )
        if execution.status not in (
            ExecutionStatus.FAILED.value,
            ExecutionStatus.TIMED_OUT.value,
        ):
            raise ConflictError(
                message="Only failed or timed-out executions can be retried.",
                code="EXECUTION_RETRY_NOT_ALLOWED",
            )
        if execution.input_ciphertext is None:
            raise ConflictError(
                message="Encrypted execution input has been purged and cannot be retried.",
                code="EXECUTION_INPUT_UNAVAILABLE",
            )

        arguments = decrypt_execution_input(
            execution.input_ciphertext,
            execution_id=execution.id,
            user_id=execution.user_id,
            tool_name=execution.tool_name,
            tool_version=execution.tool_version,
            expected_input_hash=execution.input_hash,
            settings=settings,
        )
        definition = registry.get_definition(execution.tool_name, execution.tool_version)
        tool_row = await db.scalar(
            sa.select(ToolDefinitionRecord).where(
                ToolDefinitionRecord.id == execution.tool_definition_id
            )
        )
        tool_is_enabled = bool(tool_row.is_enabled) if tool_row is not None else False
        device, workspace, device_is_online = (
            await ExecutionRuntimeService._resolve_device_and_workspace(
                db,
                user_id=auth.user.id,
                device_id=execution.device_id,
                workspace_id=execution.workspace_id,
                bridge_manager=bridge_manager,
                redis=redis,
                meta=meta,
                action_label="retry",
            )
        )
        now = datetime.now(UTC)
        active_count, hourly_count = await ExecutionRuntimeService._count_user_usage(
            db, user_id=auth.user.id, now=now, exclude_execution_id=execution.id
        )

        from atlas.tools.enums import ExecutionTarget

        transition_execution_status(execution, ExecutionStatus.EVALUATING)
        execution.attempt += 1
        execution.finished_at = None
        execution.error_json = None

        policy_req = PolicyEvaluationRequest(
            execution_id=execution.id,
            auth=auth,
            tool=definition,
            tool_is_enabled=tool_is_enabled,
            arguments=arguments,
            input_hash=execution.input_hash,
            requested_target=ExecutionTarget(execution.execution_location),
            device=device,
            device_is_online=device_is_online,
            workspace=workspace,
            autonomy_level=execution.autonomy_level,  # type: ignore[arg-type]
            data_classification=DataClassification(execution.data_classification),
            timeout_seconds=execution.timeout_seconds,
            active_executions_count=active_count,
            hourly_executions_count=hourly_count,
            evaluation_phase="submission",
        )
        policy_res, _ = await AutonomyPolicyEngine.evaluate_and_persist(
            db,
            policy_req,
            settings,
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
        )
        execution.risk_class = policy_res.risk_class.value
        if policy_res.decision == PolicyDecisionType.DENY:
            transition_execution_status(execution, ExecutionStatus.DENIED)
            execution.error_json = {
                "code": policy_res.reason_codes[-1] if policy_res.reason_codes else "POLICY_DENIED",
                "message": "Execution retry denied by autonomy policy.",
                "reason_codes": policy_res.reason_codes,
            }
            execution.finished_at = now
            _purge_execution_ciphertext(execution, now)
            await db.commit()
            return execution

        # Check whether prior attempts required approval; if so, require a fresh approval
        prior_approval = await db.scalar(
            sa.select(Approval.id).where(Approval.execution_id == execution.id).limit(1)
        )
        if policy_res.decision == PolicyDecisionType.REQUIRE_APPROVAL or prior_approval is not None:
            await ApprovalService.create_approval(
                db,
                execution=execution,
                action_hash=policy_res.action_hash,
                action_summary=_build_action_summary(
                    tool_name=definition.name,
                    tool_version=definition.version,
                    resolved_target=policy_res.resolved_target.value,
                    redacted_input=execution.input_redacted_json,
                    data_classification=execution.data_classification,
                ),
                risk_class=policy_res.risk_class.value,
                ttl_seconds=approval_ttl_seconds,
                settings=settings,
                metadata=ApprovalMetadata(ip_address=meta.ip_address, user_agent=meta.user_agent),
            )
            await db.commit()
            return execution

        transition_execution_status(execution, ExecutionStatus.QUEUED)
        await AuditService.record(
            db,
            "execution.retried",
            user_id=auth.user.id,
            resource_type="execution",
            resource_id=execution.id,
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
            metadata={"attempt": execution.attempt},
        )
        await db.commit()
        if enqueue_fn is not None:
            await enqueue_fn(execution.id)
        return execution

    @staticmethod
    async def request_reapproval(
        db: AsyncSession,
        *,
        execution_id: uuid.UUID,
        auth: AuthContext,
        settings: Settings,
        ttl_seconds: int | None = None,
        metadata: ExecutionMetadata | None = None,
    ) -> Approval:
        meta = metadata or ExecutionMetadata()
        execution = await db.scalar(sa.select(Execution).where(Execution.id == execution_id))
        if execution is None:
            raise NotFoundError(message="Execution not found.", code="EXECUTION_NOT_FOUND")
        if execution.user_id != auth.user.id:
            raise AuthorizationError(
                message="Only the execution owner can request re-approval.",
                code="APPROVAL_OWNER_REQUIRED",
            )
        if execution.task_id is not None:
            raise ConflictError(
                message=(
                    "Task-linked executions cannot request direct re-approval; "
                    "use POST /api/v1/tasks/{task_id}/retry instead."
                ),
                code="TASK_MANAGED_EXECUTION",
            )
        return await ApprovalService.request_reapproval(
            db,
            execution_id=execution.id,
            auth=auth,
            action_summary=_build_action_summary(
                tool_name=execution.tool_name,
                tool_version=execution.tool_version,
                resolved_target=execution.execution_location,
                redacted_input=execution.input_redacted_json,
                data_classification=execution.data_classification,
            ),
            ttl_seconds=ttl_seconds,
            settings=settings,
            metadata=ApprovalMetadata(ip_address=meta.ip_address, user_agent=meta.user_agent),
        )

    @staticmethod
    def _assert_can_read_execution(auth: AuthContext, execution: Execution) -> None:
        if (
            execution.user_id != auth.user.id
            and PermissionCode.EXECUTIONS_READ_ANY.value not in auth.permissions
        ):
            raise AuthorizationError(
                message="You do not have access to this execution.",
                code="RESOURCE_ACCESS_DENIED",
            )

    @staticmethod
    async def get_execution_detail(
        db: AsyncSession, *, execution_id: uuid.UUID, auth: AuthContext
    ) -> tuple[
        Execution,
        list[ToolInvocation],
        list[ExecutionArtifact],
        list[PolicyDecisionRecord],
        list[Approval],
    ]:
        execution = await db.scalar(sa.select(Execution).where(Execution.id == execution_id))
        if execution is None:
            raise NotFoundError(message="Execution not found.", code="EXECUTION_NOT_FOUND")
        ExecutionRuntimeService._assert_can_read_execution(auth, execution)

        invocations = list(
            (
                await db.scalars(
                    sa.select(ToolInvocation)
                    .where(ToolInvocation.execution_id == execution.id)
                    .order_by(ToolInvocation.attempt.asc())
                )
            ).all()
        )
        artifacts = list(
            (
                await db.scalars(
                    sa.select(ExecutionArtifact)
                    .where(ExecutionArtifact.execution_id == execution.id)
                    .order_by(ExecutionArtifact.created_at.asc())
                )
            ).all()
        )
        policies = list(
            (
                await db.scalars(
                    sa.select(PolicyDecisionRecord)
                    .where(PolicyDecisionRecord.execution_id == execution.id)
                    .order_by(PolicyDecisionRecord.created_at.asc())
                )
            ).all()
        )
        approvals = list(
            (
                await db.scalars(
                    sa.select(Approval)
                    .where(Approval.execution_id == execution.id)
                    .order_by(Approval.request_sequence.asc())
                )
            ).all()
        )
        return execution, invocations, artifacts, policies, approvals

    @staticmethod
    async def list_executions(
        db: AsyncSession,
        *,
        auth: AuthContext,
        status: str | None = None,
        task_id: uuid.UUID | None = None,
        tool_name: str | None = None,
        user_id: uuid.UUID | None = None,
        limit: int = 20,
        offset: int = 0,
    ) -> tuple[list[Execution], int]:
        clamped_limit = max(1, min(limit, 100))
        clamped_offset = max(0, offset)
        can_read_any = PermissionCode.EXECUTIONS_READ_ANY.value in auth.permissions
        filters = []
        if not can_read_any:
            filters.append(Execution.user_id == auth.user.id)
        elif user_id is not None:
            filters.append(Execution.user_id == user_id)
        if status is not None:
            filters.append(Execution.status == status)
        if tool_name is not None:
            normalized_tool_name = tool_name.strip()
            if not normalized_tool_name:
                raise ValidationError(
                    message="tool_name filter must not be blank.",
                    code="VALIDATION_ERROR",
                )
            filters.append(Execution.tool_name == normalized_tool_name)
        if task_id is not None:
            filters.append(Execution.task_id == task_id)

        total = int(
            await db.scalar(sa.select(sa.func.count(Execution.id)).where(*filters)) or 0
        )
        rows = list(
            (
                await db.scalars(
                    sa.select(Execution)
                    .where(*filters)
                    .order_by(Execution.created_at.desc())
                    .limit(clamped_limit)
                    .offset(clamped_offset)
                )
            ).all()
        )
        return rows, total

    @staticmethod
    async def list_execution_artifacts(
        db: AsyncSession,
        *,
        execution_id: uuid.UUID,
        auth: AuthContext,
    ) -> list[ExecutionArtifact]:
        execution = await db.scalar(sa.select(Execution).where(Execution.id == execution_id))
        if execution is None:
            raise NotFoundError(message="Execution not found.", code="EXECUTION_NOT_FOUND")
        if execution.user_id != auth.user.id:
            raise AuthorizationError(
                message="Only the execution owner can list artifacts.",
                code="RESOURCE_ACCESS_DENIED",
            )
        return list(
            (
                await db.scalars(
                    sa.select(ExecutionArtifact)
                    .where(
                        ExecutionArtifact.execution_id == execution_id,
                        ExecutionArtifact.user_id == auth.user.id,
                    )
                    .order_by(ExecutionArtifact.created_at.asc())
                )
            ).all()
        )

    @staticmethod
    async def get_artifact(
        db: AsyncSession,
        *,
        execution_id: uuid.UUID,
        artifact_id: uuid.UUID,
        auth: AuthContext,
    ) -> ExecutionArtifact:
        execution = await db.scalar(sa.select(Execution).where(Execution.id == execution_id))
        if execution is None:
            raise NotFoundError(message="Execution not found.", code="EXECUTION_NOT_FOUND")
        if execution.user_id != auth.user.id:
            raise AuthorizationError(
                message="Only the execution owner can download artifacts.",
                code="RESOURCE_ACCESS_DENIED",
            )
        artifact = await db.scalar(
            sa.select(ExecutionArtifact).where(
                ExecutionArtifact.id == artifact_id,
                ExecutionArtifact.execution_id == execution_id,
                ExecutionArtifact.user_id == auth.user.id,
            )
        )
        if artifact is None:
            raise NotFoundError(message="Artifact not found.", code="ARTIFACT_NOT_FOUND")
        return artifact
