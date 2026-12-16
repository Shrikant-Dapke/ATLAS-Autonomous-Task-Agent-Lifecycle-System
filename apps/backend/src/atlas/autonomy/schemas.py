"""Pydantic and dataclass schemas for M3-C Autonomy & Policy Engine."""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict

from atlas.api.deps import AuthContext
from atlas.bridge.models import Device, UserWorkspace
from atlas.tools.base import ToolDefinition
from atlas.tools.enums import (
    DataClassification,
    ExecutionTarget,
    PolicyDecisionType,
    RiskClass,
)


@dataclass(frozen=True, slots=True)
class PolicyEvaluationRequest:
    """Authoritative server-constructed context evaluated by the 10-step policy engine."""

    execution_id: uuid.UUID
    auth: AuthContext
    tool: ToolDefinition
    tool_is_enabled: bool
    arguments: dict[str, Any]
    input_hash: str
    requested_target: ExecutionTarget | None
    device: Device | None
    device_is_online: bool
    workspace: UserWorkspace | None
    autonomy_level: Literal["supervised", "assisted", "autonomous"]
    data_classification: DataClassification
    timeout_seconds: int
    active_executions_count: int
    hourly_executions_count: int
    evaluation_phase: Literal["submission", "pre_dispatch"] = "submission"


@dataclass(frozen=True, slots=True)
class PolicyEvaluationResult:
    """Deterministic output produced by `AutonomyPolicyEngine.evaluate`."""

    policy_version: str
    decision: PolicyDecisionType
    risk_class: RiskClass
    resolved_target: ExecutionTarget
    action_hash: str
    reason_codes: list[str]
    context_snapshot: dict[str, Any]


class PolicyDecisionResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    execution_id: uuid.UUID
    user_id: uuid.UUID
    policy_version: str
    decision: str
    risk_class: str
    resolved_target: str
    action_hash: str
    reason_codes: list[str]
    context_snapshot_json: dict[str, Any]
    created_at: datetime
