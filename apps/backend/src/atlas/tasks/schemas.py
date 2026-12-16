"""Pydantic v2 request and response contracts for Tasks, Plans, Steps, and Events."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

from atlas.tools.enums import DataClassification


class CreateTaskRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    objective: str = Field(min_length=4, max_length=4000)
    title: str | None = Field(default=None, min_length=2, max_length=200)
    conversation_id: uuid.UUID | None = None
    priority: int = Field(default=0, ge=0, le=100)
    autonomy_level: Literal["supervised", "assisted", "autonomous"] | None = None
    data_classification: DataClassification = DataClassification.INTERNAL
    execution_preferences: dict[str, Any] = Field(default_factory=dict)
    idempotency_key: str | None = Field(default=None, min_length=1, max_length=128)
    max_retries: int | None = Field(default=None, ge=0, le=10)
    max_replans: int | None = Field(default=None, ge=0, le=5)


class UpdateTaskRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: str | None = Field(default=None, min_length=2, max_length=200)
    priority: int | None = Field(default=None, ge=0, le=100)
    autonomy_level: Literal["supervised", "assisted", "autonomous"] | None = None
    execution_preferences: dict[str, Any] | None = None


class PlanTaskRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    provider: str | None = Field(default=None, min_length=2, max_length=64)
    replan: bool = False


class CancelTaskRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reason: str | None = Field(default=None, max_length=500)


class RetryTaskRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    replan: bool = False


class TaskResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    user_id: uuid.UUID
    conversation_id: uuid.UUID | None
    title: str
    objective: str
    status: str
    priority: int
    autonomy_level: str
    data_classification: str
    execution_preferences_json: dict[str, Any]
    intent_json: dict[str, Any] | None
    current_plan_id: uuid.UUID | None
    result_json: dict[str, Any] | None
    error_json: dict[str, Any] | None
    retry_count: int
    max_retries: int
    replan_count: int
    max_replans: int
    idempotency_key: str | None
    started_at: datetime | None
    finished_at: datetime | None
    created_at: datetime
    updated_at: datetime


class TaskPlanResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    task_id: uuid.UUID
    user_id: uuid.UUID
    revision: int
    status: str
    planner_provider: str
    planner_model: str
    graph_json: dict[str, Any]
    plan_hash: str
    validation_errors_json: list[dict[str, Any]] | None
    created_at: datetime


class TaskStepResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    plan_id: uuid.UUID
    task_id: uuid.UUID
    user_id: uuid.UUID
    step_key: str
    step_order: int
    title: str
    description: str
    agent_version_id: uuid.UUID
    tool_name: str
    tool_version: str
    execution_target: str | None
    dependencies: list[str]
    expected_output: str
    verification_criteria: dict[str, Any]
    constraints_json: dict[str, Any]
    input_hash: str
    input_redacted_json: dict[str, Any]
    input_purged_at: datetime | None
    output_json: dict[str, Any] | None
    error_json: dict[str, Any] | None
    status: str
    latest_execution_id: uuid.UUID | None
    attempt: int
    max_retries: int
    started_at: datetime | None
    finished_at: datetime | None
    created_at: datetime
    updated_at: datetime


class TaskEventResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    task_id: uuid.UUID
    sequence: int
    event_type: str
    payload: dict[str, Any]
    created_at: datetime


class TaskDetailResponse(BaseModel):
    task: TaskResponse
    plans: list[TaskPlanResponse]
    steps: list[TaskStepResponse]


class PaginatedTasksResponse(BaseModel):
    items: list[TaskResponse]
    total: int
    limit: int
    offset: int


class TaskEventsListResponse(BaseModel):
    task_id: uuid.UUID
    items: list[TaskEventResponse]
    total: int
