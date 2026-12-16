"""Pydantic v2 request and response schemas for M3-B Execution Runtime API."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

from atlas.approvals.schemas import ApprovalResponse
from atlas.autonomy.schemas import PolicyDecisionResponse
from atlas.tools.enums import DataClassification, ExecutionTarget


class CreateExecutionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    tool_name: str = Field(min_length=2, max_length=120)
    tool_version: str | None = Field(default=None, min_length=1, max_length=32)
    arguments: dict[str, Any] = Field(default_factory=dict)
    execution_target: ExecutionTarget | None = None
    device_id: uuid.UUID | None = None
    workspace_id: uuid.UUID | None = None
    autonomy_level: Literal["supervised", "assisted", "autonomous"] | None = None
    data_classification: DataClassification = DataClassification.INTERNAL
    timeout_seconds: int | None = Field(default=None, ge=1, le=600)
    idempotency_key: str | None = Field(default=None, min_length=1, max_length=128)
    approval_ttl_seconds: int | None = Field(default=None, ge=60, le=604800)
    # Forward-compatible nullable M2 planning fields (D1)
    task_id: uuid.UUID | None = None
    step_id: uuid.UUID | None = None
    agent_version_id: uuid.UUID | None = None


class CancelExecutionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reason: str | None = Field(default=None, max_length=500)


class RetryExecutionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    approval_ttl_seconds: int | None = Field(default=None, ge=60, le=604800)


class ReapprovalRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    ttl_seconds: int | None = Field(default=None, ge=60, le=604800)


class ToolInvocationResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    execution_id: uuid.UUID
    attempt: int
    tool_name: str
    tool_version: str
    execution_location: str
    input_hash: str
    status: str
    exit_code: int | None = None
    output_bytes: int
    duration_ms: int | None = None
    error_code: str | None = None
    created_at: datetime


class ExecutionArtifactResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    execution_id: uuid.UUID
    filename: str
    media_type: str
    sha256: str
    size_bytes: int
    created_at: datetime


class ExecutionResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    user_id: uuid.UUID
    task_id: uuid.UUID | None = None
    step_id: uuid.UUID | None = None
    agent_version_id: uuid.UUID | None = None
    tool_name: str
    tool_version: str
    execution_location: str
    device_id: uuid.UUID | None = None
    workspace_id: uuid.UUID | None = None
    status: str
    autonomy_level: str
    data_classification: str
    risk_class: str
    attempt: int
    idempotency_key: str | None = None
    input_hash: str
    input_redacted_json: dict[str, Any]
    output_json: dict[str, Any] | None = None
    error_json: dict[str, Any] | None = None
    timeout_seconds: int
    started_at: datetime | None = None
    finished_at: datetime | None = None
    created_at: datetime
    updated_at: datetime


class ExecutionDetailResponse(BaseModel):
    execution: ExecutionResponse
    invocations: list[ToolInvocationResponse]
    artifacts: list[ExecutionArtifactResponse]
    policy_decisions: list[PolicyDecisionResponse]
    approvals: list[ApprovalResponse]


class PaginatedExecutionsResponse(BaseModel):
    items: list[ExecutionResponse]
    total: int
    limit: int
    offset: int
