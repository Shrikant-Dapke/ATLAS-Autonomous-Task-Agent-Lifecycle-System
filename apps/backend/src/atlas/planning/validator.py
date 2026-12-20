"""Deterministic DAG plan validator enforcing schemas, cycles, RBAC, agent tools & M3 bounds."""

from __future__ import annotations

import json
import re
import uuid
from collections import deque
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from atlas.agents.service import AgentRegistryService
from atlas.api.deps import AuthContext
from atlas.bridge.models import Device, UserWorkspace
from atlas.core.config import Settings
from atlas.core.errors import NotFoundError, ValidationError
from atlas.execution.crypto import canonicalize_json, compute_sha256_hex
from atlas.planning.schemas import (
    LLMProposedExecutionPlan,
    PlanValidationIssue,
    ValidatedExecutionPlan,
    ValidatedPlanStep,
)
from atlas.tools.enums import DataClassification, DeviceStatus, ExecutionTarget
from atlas.tools.registry import ToolRegistry

_STEP_KEY_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")


class PlanValidator:
    """Validates untrusted LLM/caller execution plan proposals deterministically."""

    @staticmethod
    async def validate(
        db: AsyncSession,
        *,
        proposal: LLMProposedExecutionPlan,
        auth: AuthContext,
        tool_registry: ToolRegistry,
        settings: Settings,
        data_classification: DataClassification = DataClassification.INTERNAL,
        device: Device | None = None,
        workspace: UserWorkspace | None = None,
        task_id: uuid.UUID | None = None,
        allowed_agent_ids: set[uuid.UUID] | None = None,
    ) -> tuple[bool, ValidatedExecutionPlan | None, list[PlanValidationIssue]]:
        issues: list[PlanValidationIssue] = []
        raw_steps = proposal.steps

        if not raw_steps:
            issues.append(
                PlanValidationIssue(
                    code="PLAN_EMPTY",
                    message="Execution plan must contain at least one step.",
                )
            )
            return False, None, issues

        if len(raw_steps) > settings.planning_max_steps:
            issues.append(
                PlanValidationIssue(
                    code="PLAN_TOO_MANY_STEPS",
                    message=(
                        f"Plan defines {len(raw_steps)} steps, exceeding limit "
                        f"{settings.planning_max_steps}."
                    ),
                )
            )
            return False, None, issues

        # 1. Step key syntax & uniqueness
        by_key: dict[str, int] = {}
        for idx, step in enumerate(raw_steps):
            if not _STEP_KEY_RE.fullmatch(step.step_key):
                issues.append(
                    PlanValidationIssue(
                        code="INVALID_STEP_KEY",
                        step_key=step.step_key,
                        message=(
                            f"Step key '{step.step_key}' must match ^[a-z0-9][a-z0-9_-]{{0,63}}$."
                        ),
                    )
                )
                continue
            if step.step_key in by_key:
                issues.append(
                    PlanValidationIssue(
                        code="DUPLICATE_STEP_KEY",
                        step_key=step.step_key,
                        message=f"Duplicate step_key '{step.step_key}' in execution plan.",
                    )
                )
                continue
            by_key[step.step_key] = idx

        # 2. Dependency existence, deduplication & DAG acyclicity (Kahn's topological sort)
        in_degree: dict[str, int] = {k: 0 for k in by_key}
        dependents: dict[str, list[str]] = {k: [] for k in by_key}
        clean_deps: dict[str, list[str]] = {}

        for step in raw_steps:
            if step.step_key not in by_key:
                continue
            deduped: list[str] = []
            seen_dep: set[str] = set()
            for dep in step.dependencies:
                if dep == step.step_key:
                    issues.append(
                        PlanValidationIssue(
                            code="PLAN_SELF_DEPENDENCY",
                            step_key=step.step_key,
                            message=f"Step '{step.step_key}' cannot depend on itself.",
                        )
                    )
                    continue
                if dep not in by_key:
                    issues.append(
                        PlanValidationIssue(
                            code="PLAN_UNKNOWN_DEPENDENCY",
                            step_key=step.step_key,
                            message=(
                                f"Step '{step.step_key}' depends on unknown step '{dep}'."
                            ),
                        )
                    )
                    continue
                if dep not in seen_dep:
                    seen_dep.add(dep)
                    deduped.append(dep)
                    dependents[dep].append(step.step_key)
                    in_degree[step.step_key] += 1
            clean_deps[step.step_key] = deduped

        queue: deque[str] = deque(sorted(k for k, deg in in_degree.items() if deg == 0))
        topo_order: list[str] = []
        while queue:
            current = queue.popleft()
            topo_order.append(current)
            for nxt in sorted(dependents[current]):
                in_degree[nxt] -= 1
                if in_degree[nxt] == 0:
                    queue.append(nxt)

        if len(topo_order) != len(by_key):
            cycled = sorted(k for k in by_key if k not in topo_order)
            issues.append(
                PlanValidationIssue(
                    code="PLAN_CYCLE_DETECTED",
                    message=f"Dependency cycle detected involving steps: {cycled}.",
                )
            )

        if issues:
            return False, None, issues

        # 3. Validate each step in topological order against AgentRegistry, ToolRegistry, RBAC & M3
        disabled_tools = await AgentRegistryService.load_disabled_tool_keys(db)
        validated_steps: list[ValidatedPlanStep] = []
        for order_idx, key in enumerate(topo_order):
            raw_step = raw_steps[by_key[key]]
            resolved_agent = await AgentRegistryService.resolve_accessible_agent_version(
                db,
                user_id=auth.user.id,
                agent_slug=raw_step.agent_slug,
                task_id=task_id,
            )
            if resolved_agent is None:
                issues.append(
                    PlanValidationIssue(
                        code="PLAN_AGENT_NOT_ACCESSIBLE",
                        step_key=key,
                        message=(
                            f"Agent '{raw_step.agent_slug}' does not exist, is inactive, or is "
                            f"not accessible to this user."
                        ),
                    )
                )
                continue
            agent, agent_ver = resolved_agent
            if allowed_agent_ids is not None and agent.id not in allowed_agent_ids:
                issues.append(
                    PlanValidationIssue(
                        code="PLAN_AGENT_NOT_PERMITTED_BY_TASK",
                        step_key=key,
                        message=(
                            f"Agent '{agent.slug}' is not permitted by this task's "
                            f"execution_preferences.allowed_agent_ids."
                        ),
                    )
                )
                continue

            try:
                tool_def = tool_registry.get_definition(raw_step.tool_name, raw_step.tool_version)
            except (KeyError, NotFoundError):
                issues.append(
                    PlanValidationIssue(
                        code="PLAN_TOOL_UNKNOWN",
                        step_key=key,
                        message=(
                            f"Tool '{raw_step.tool_name}@{raw_step.tool_version}' is not "
                            f"registered."
                        ),
                    )
                )
                continue

            if (tool_def.name, tool_def.version) in disabled_tools:
                issues.append(
                    PlanValidationIssue(
                        code="PLAN_TOOL_DISABLED",
                        step_key=key,
                        message=f"Tool '{tool_def.name}@{tool_def.version}' is disabled.",
                    )
                )
                continue

            if tool_def.name not in agent_ver.allowed_tools:
                issues.append(
                    PlanValidationIssue(
                        code="AGENT_TOOL_NOT_ALLOWED",
                        step_key=key,
                        message=(
                            f"Agent '{agent.slug}' (v{agent_ver.version}) is not permitted to use "
                            f"tool '{tool_def.name}'."
                        ),
                    )
                )
                continue

            missing_perms = [
                p for p in tool_def.required_permissions if p not in auth.permissions
            ]
            if missing_perms:
                issues.append(
                    PlanValidationIssue(
                        code="INSUFFICIENT_PERMISSIONS",
                        step_key=key,
                        message=(
                            f"Caller lacks required permissions {missing_perms} for tool "
                            f"'{tool_def.name}'."
                        ),
                    )
                )
                continue

            # Parse arguments_json strictly into dict and validate against Draft 2020-12 schema
            try:
                parsed_args = json.loads(raw_step.arguments_json or "{}")
            except json.JSONDecodeError as exc:
                issues.append(
                    PlanValidationIssue(
                        code="TOOL_INPUT_INVALID",
                        step_key=key,
                        message=f"Step arguments_json is not valid JSON: {exc.msg}.",
                    )
                )
                continue
            if not isinstance(parsed_args, dict):
                issues.append(
                    PlanValidationIssue(
                        code="TOOL_INPUT_INVALID",
                        step_key=key,
                        message="Step arguments_json must decode to a JSON object.",
                    )
                )
                continue

            try:
                normalized_args = tool_registry.validate_arguments(
                    tool_def.name, tool_def.version, parsed_args
                )
            except ValidationError as exc:
                issues.append(
                    PlanValidationIssue(
                        code=exc.code,
                        step_key=key,
                        message=exc.message,
                    )
                )
                continue

            # Execution target & local_private data classification enforcement
            target = (
                ExecutionTarget(raw_step.execution_target)
                if raw_step.execution_target is not None
                else tool_def.default_target
            )
            if target not in tool_def.allowed_targets:
                issues.append(
                    PlanValidationIssue(
                        code="TARGET_NOT_ALLOWED",
                        step_key=key,
                        message=(
                            f"Execution target '{target.value}' is not allowed for tool "
                            f"'{tool_def.name}'."
                        ),
                    )
                )
                continue

            if (
                data_classification == DataClassification.LOCAL_PRIVATE
                and target != ExecutionTarget.LOCAL_DESKTOP
            ):
                issues.append(
                    PlanValidationIssue(
                        code="LOCAL_PRIVATE_DATA_CANNOT_LEAVE_DEVICE",
                        step_key=key,
                        message=(
                            "Data classification 'local_private' forbids remote/cloud "
                            "execution targets."
                        ),
                    )
                )
                continue

            if target == ExecutionTarget.LOCAL_DESKTOP or tool_def.requires_workspace:
                if device is None or device.user_id != auth.user.id:
                    issues.append(
                        PlanValidationIssue(
                            code="DEVICE_OWNERSHIP_INVALID",
                            step_key=key,
                            message="Local tool requires a user-owned device binding.",
                        )
                    )
                    continue
                if device.status == DeviceStatus.REVOKED.value:
                    issues.append(
                        PlanValidationIssue(
                            code="DEVICE_REVOKED",
                            step_key=key,
                            message="Bound desktop device has been revoked.",
                        )
                    )
                    continue
                if (
                    workspace is None
                    or workspace.user_id != auth.user.id
                    or workspace.device_id != device.id
                    or not workspace.is_active
                ):
                    issues.append(
                        PlanValidationIssue(
                            code="WORKSPACE_ACCESS_DENIED",
                            step_key=key,
                            message="Local tool requires an active authorized workspace binding.",
                        )
                    )
                    continue
                if tool_def.name == "fs.write" and workspace.access_mode != "read_write":
                    issues.append(
                        PlanValidationIssue(
                            code="WORKSPACE_READ_ONLY",
                            step_key=key,
                            message="fs.write requires a read_write workspace binding.",
                        )
                    )
                    continue

            agent_max_timeout = int(
                agent_ver.execution_limits.get(
                    "max_timeout_seconds", settings.execution_max_timeout_seconds
                )
            )
            max_allowed_timeout = min(
                tool_def.max_timeout_seconds,
                agent_max_timeout,
                settings.execution_max_timeout_seconds,
            )
            requested_timeout = raw_step.timeout_seconds or min(
                tool_def.timeout_seconds, max_allowed_timeout
            )
            if requested_timeout < 1 or requested_timeout > max_allowed_timeout:
                issues.append(
                    PlanValidationIssue(
                        code="TIMEOUT_BUDGET_EXCEEDED",
                        step_key=key,
                        message=(
                            f"Step timeout {requested_timeout}s exceeds max allowed "
                            f"{max_allowed_timeout}s."
                        ),
                    )
                )
                continue

            validated_steps.append(
                ValidatedPlanStep(
                    step_key=key,
                    step_order=order_idx,
                    title=raw_step.title.strip(),
                    description=raw_step.description.strip(),
                    agent_id=agent.id,
                    agent_slug=agent.slug,
                    agent_version_id=agent_ver.id,
                    agent_version=agent_ver.version,
                    tool_name=tool_def.name,
                    tool_version=tool_def.version,
                    resolved_target=target,
                    dependencies=clean_deps[key],
                    arguments=normalized_args,
                    expected_output=raw_step.expected_output.strip(),
                    verification_criteria={"description": raw_step.verification_criteria.strip()},
                    constraints={
                        "timeout_seconds": requested_timeout,
                        "default_risk_class": tool_def.default_risk_class.value,
                    },
                    timeout_seconds=requested_timeout,
                )
            )

        if issues:
            return False, None, issues

        graph_json: dict[str, Any] = {
            "summary": proposal.summary.strip(),
            "verification_strategy": proposal.verification_strategy.strip(),
            "topological_order": [s.step_key for s in validated_steps],
            "nodes": [
                {
                    "step_key": s.step_key,
                    "step_order": s.step_order,
                    "agent_slug": s.agent_slug,
                    "agent_version": s.agent_version,
                    "tool_name": s.tool_name,
                    "tool_version": s.tool_version,
                    "resolved_target": s.resolved_target.value,
                    "dependencies": s.dependencies,
                }
                for s in validated_steps
            ],
            "edges": [
                {"from": dep, "to": s.step_key}
                for s in validated_steps
                for dep in s.dependencies
            ],
        }
        plan_hash = compute_sha256_hex(
            canonicalize_json(
                {
                    "graph": graph_json,
                    "steps": [
                        {
                            "step_key": s.step_key,
                            "arguments": s.arguments,
                            "timeout_seconds": s.timeout_seconds,
                        }
                        for s in validated_steps
                    ],
                }
            )
        )
        return (
            True,
            ValidatedExecutionPlan(
                summary=proposal.summary.strip(),
                verification_strategy=proposal.verification_strategy.strip(),
                steps=validated_steps,
                graph_json=graph_json,
                plan_hash=plan_hash,
            ),
            [],
        )
