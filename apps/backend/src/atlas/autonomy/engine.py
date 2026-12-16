"""Deterministic 10-step Autonomy & Policy Engine with immutable decision persistence."""

from __future__ import annotations

from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from atlas.approvals.hashing import compute_action_hash
from atlas.audit.service import AuditService
from atlas.autonomy.models import PolicyDecisionRecord
from atlas.autonomy.risk import classify_risk
from atlas.autonomy.schemas import PolicyEvaluationRequest, PolicyEvaluationResult
from atlas.core.config import Settings
from atlas.tools.enums import (
    DataClassification,
    DeviceStatus,
    ExecutionTarget,
    PolicyDecisionType,
    RiskClass,
)

POLICY_VERSION = "m3-v1"


def _build_safe_snapshot(
    req: PolicyEvaluationRequest,
    resolved_target: ExecutionTarget,
    risk_class: RiskClass,
    decision: PolicyDecisionType,
    reason_codes: list[str],
) -> dict[str, Any]:
    """Build a non-secret, audit-safe snapshot excluding raw input arguments."""
    return {
        "evaluation_phase": req.evaluation_phase,
        "tool_name": req.tool.name,
        "tool_version": req.tool.version,
        "tool_is_enabled": req.tool_is_enabled,
        "autonomy_level": req.autonomy_level,
        "data_classification": req.data_classification.value,
        "resolved_target": resolved_target.value,
        "risk_class": risk_class.value,
        "decision": decision.value,
        "device_id": str(req.device.id) if req.device is not None else None,
        "device_is_online": req.device_is_online,
        "workspace_id": str(req.workspace.id) if req.workspace is not None else None,
        "workspace_access_mode": req.workspace.access_mode if req.workspace is not None else None,
        "timeout_seconds": req.timeout_seconds,
        "active_executions_count": req.active_executions_count,
        "hourly_executions_count": req.hourly_executions_count,
        "reason_codes": list(reason_codes),
    }


def _evaluate_matrix(
    *,
    autonomy_level: str,
    risk: RiskClass,
    prohibited_autonomous: bool,
) -> tuple[PolicyDecisionType, list[str]]:
    reasons: list[str] = []
    if risk == RiskClass.CRITICAL:
        return PolicyDecisionType.DENY, ["CRITICAL_RISK_DENIED_BY_DEFAULT"]

    if prohibited_autonomous:
        reasons.append("PROHIBITED_AUTONOMOUS_TOOL")

    if autonomy_level == "supervised":
        reasons.append("SUPERVISED_APPROVAL_REQUIRED")
        return PolicyDecisionType.REQUIRE_APPROVAL, reasons

    if autonomy_level == "assisted":
        if risk == RiskClass.LOW and not prohibited_autonomous:
            reasons.append("ASSISTED_LOW_RISK_ALLOW")
            return PolicyDecisionType.ALLOW, reasons
        reasons.append("ASSISTED_APPROVAL_REQUIRED")
        return PolicyDecisionType.REQUIRE_APPROVAL, reasons

    if autonomy_level == "autonomous":
        if risk in (RiskClass.LOW, RiskClass.MEDIUM) and not prohibited_autonomous:
            reasons.append("AUTONOMOUS_POLICY_ALLOW")
            return PolicyDecisionType.ALLOW, reasons
        reasons.append("HIGH_RISK_APPROVAL_REQUIRED")
        return PolicyDecisionType.REQUIRE_APPROVAL, reasons

    return PolicyDecisionType.DENY, ["UNKNOWN_AUTONOMY_LEVEL"]


class AutonomyPolicyEngine:
    """Deterministic policy evaluator that never delegates authorization to an LLM."""

    @staticmethod
    def evaluate(
        req: PolicyEvaluationRequest, settings: Settings
    ) -> PolicyEvaluationResult:
        """Run the deterministic 10-step evaluation pipeline."""
        reason_codes: list[str] = []
        resolved_target = req.requested_target or req.tool.default_target

        def _deny(code: str, risk: RiskClass | None = None) -> PolicyEvaluationResult:
            effective_risk = risk or req.tool.default_risk_class
            codes = [*reason_codes, code]
            action_hash = compute_action_hash(
                user_id=req.auth.user.id,
                execution_id=req.execution_id,
                tool_name=req.tool.name,
                tool_version=req.tool.version,
                resolved_target=resolved_target.value,
                device_id=req.device.id if req.device is not None else None,
                workspace_id=req.workspace.id if req.workspace is not None else None,
                input_hash=req.input_hash,
                risk_class=effective_risk.value,
            )
            snapshot = _build_safe_snapshot(
                req, resolved_target, effective_risk, PolicyDecisionType.DENY, codes
            )
            return PolicyEvaluationResult(
                policy_version=POLICY_VERSION,
                decision=PolicyDecisionType.DENY,
                risk_class=effective_risk,
                resolved_target=resolved_target,
                action_hash=action_hash,
                reason_codes=codes,
                context_snapshot=snapshot,
            )

        # Step 1: Tool availability check
        if not req.tool_is_enabled:
            return _deny("TOOL_DISABLED")

        # Step 2: RBAC permission check
        missing_perms = [
            p for p in req.tool.required_permissions if p not in req.auth.permissions
        ]
        if missing_perms:
            return _deny("INSUFFICIENT_PERMISSIONS")

        # Step 3: Execution target & data-classification egress check (zero silent fallback)
        if resolved_target not in req.tool.allowed_targets:
            return _deny("TARGET_NOT_ALLOWED")
        if (
            req.data_classification == DataClassification.LOCAL_PRIVATE
            and resolved_target != ExecutionTarget.LOCAL_DESKTOP
        ):
            return _deny("LOCAL_PRIVATE_DATA_CANNOT_LEAVE_DEVICE")

        # Step 4: Device & workspace ownership/access check for local tools
        if resolved_target == ExecutionTarget.LOCAL_DESKTOP or req.tool.requires_workspace:
            if req.device is None or req.device.user_id != req.auth.user.id:
                return _deny("DEVICE_OWNERSHIP_INVALID")
            if req.device.status == DeviceStatus.REVOKED.value:
                return _deny("DEVICE_REVOKED")
            if (
                req.workspace is None
                or req.workspace.user_id != req.auth.user.id
                or req.workspace.device_id != req.device.id
                or not req.workspace.is_active
            ):
                return _deny("WORKSPACE_ACCESS_DENIED")
            if req.tool.name == "fs.write" and req.workspace.access_mode != "read_write":
                return _deny("WORKSPACE_READ_ONLY")

        # Step 5: Budget, timeout, and concurrency enforcement
        max_allowed_timeout = min(
            req.tool.max_timeout_seconds, settings.execution_max_timeout_seconds
        )
        if req.timeout_seconds < 1 or req.timeout_seconds > max_allowed_timeout:
            return _deny("TIMEOUT_BUDGET_EXCEEDED")
        if req.active_executions_count >= settings.execution_max_concurrent_per_user:
            return _deny("CONCURRENCY_LIMIT_EXCEEDED")
        if req.hourly_executions_count >= settings.execution_rate_limit_per_hour:
            return _deny("HOURLY_BUDGET_EXCEEDED")

        # Step 6: Deterministic risk classification
        risk_class, risk_reasons = classify_risk(
            req.tool, req.arguments, resolved_target, req.data_classification
        )
        reason_codes.extend(risk_reasons)

        # Steps 7 & 8: Prohibited rules + Autonomy x Risk decision matrix
        decision, matrix_reasons = _evaluate_matrix(
            autonomy_level=req.autonomy_level,
            risk=risk_class,
            prohibited_autonomous=req.tool.is_prohibited_autonomous,
        )
        reason_codes.extend(matrix_reasons)

        # Step 9: Canonical action_hash binding exact execution parameters
        action_hash = compute_action_hash(
            user_id=req.auth.user.id,
            execution_id=req.execution_id,
            tool_name=req.tool.name,
            tool_version=req.tool.version,
            resolved_target=resolved_target.value,
            device_id=req.device.id if req.device is not None else None,
            workspace_id=req.workspace.id if req.workspace is not None else None,
            input_hash=req.input_hash,
            risk_class=risk_class.value,
        )

        # Step 10: Non-secret audit-safe context snapshot
        snapshot = _build_safe_snapshot(
            req, resolved_target, risk_class, decision, reason_codes
        )
        return PolicyEvaluationResult(
            policy_version=POLICY_VERSION,
            decision=decision,
            risk_class=risk_class,
            resolved_target=resolved_target,
            action_hash=action_hash,
            reason_codes=reason_codes,
            context_snapshot=snapshot,
        )

    @staticmethod
    async def evaluate_and_persist(
        db: AsyncSession,
        req: PolicyEvaluationRequest,
        settings: Settings,
        *,
        ip_address: str | None = None,
        user_agent: str | None = None,
    ) -> tuple[PolicyEvaluationResult, PolicyDecisionRecord]:
        """Evaluate policy deterministically and persist an immutable `PolicyDecisionRecord`."""
        result = AutonomyPolicyEngine.evaluate(req, settings)
        record = PolicyDecisionRecord(
            execution_id=req.execution_id,
            user_id=req.auth.user.id,
            policy_version=result.policy_version,
            decision=result.decision.value,
            risk_class=result.risk_class.value,
            resolved_target=result.resolved_target.value,
            action_hash=result.action_hash,
            reason_codes=result.reason_codes,
            context_snapshot_json=result.context_snapshot,
        )
        db.add(record)
        await db.flush()
        await AuditService.record(
            db,
            "policy.evaluated",
            user_id=req.auth.user.id,
            resource_type="execution",
            resource_id=req.execution_id,
            ip_address=ip_address,
            user_agent=user_agent,
            status="denied" if result.decision == PolicyDecisionType.DENY else "ok",
            metadata={
                "policy_decision_id": str(record.id),
                "policy_version": result.policy_version,
                "decision": result.decision.value,
                "risk_class": result.risk_class.value,
                "resolved_target": result.resolved_target.value,
                "reason_codes": result.reason_codes,
                "evaluation_phase": req.evaluation_phase,
            },
        )
        return result, record
