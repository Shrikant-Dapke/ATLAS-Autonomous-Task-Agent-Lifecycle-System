"""Pydantic v2 request and response schemas for Agent Registry & immutable versioning."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field


class AgentVersionConfigMixin(BaseModel):
    instructions: str = Field(min_length=5, max_length=8000)
    capabilities: list[str] = Field(min_length=1, max_length=30)
    allowed_tools: list[str] = Field(min_length=1, max_length=25)
    model_policy: dict[str, Any] = Field(default_factory=dict)
    memory_policy: dict[str, Any] = Field(default_factory=dict)
    execution_limits: dict[str, Any] = Field(
        default_factory=lambda: {"max_steps": 10, "max_timeout_seconds": 60, "max_retries": 2}
    )
    output_schema: dict[str, Any] = Field(default_factory=lambda: {"type": "object"})


class CreateAgentRequest(AgentVersionConfigMixin):
    model_config = ConfigDict(extra="forbid")

    slug: str = Field(
        min_length=2, max_length=64, pattern=r"^[a-z0-9][a-z0-9_-]{1,63}$"
    )
    name: str = Field(min_length=2, max_length=120)
    description: str = Field(min_length=4, max_length=1000)


class CreateDynamicAgentRequest(AgentVersionConfigMixin):
    model_config = ConfigDict(extra="forbid")

    task_id: uuid.UUID | None = None
    name: str = Field(min_length=2, max_length=120)
    description: str = Field(min_length=4, max_length=1000)
    slug: str | None = Field(
        default=None, min_length=2, max_length=64, pattern=r"^[a-z0-9][a-z0-9_-]{1,63}$"
    )


class UpdateAgentRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str | None = Field(default=None, min_length=2, max_length=120)
    description: str | None = Field(default=None, min_length=4, max_length=1000)
    status: Literal["active", "archived", "expired"] | None = None


class CreateAgentVersionRequest(AgentVersionConfigMixin):
    model_config = ConfigDict(extra="forbid")


class ValidateAgentRequest(AgentVersionConfigMixin):
    model_config = ConfigDict(extra="forbid")


class AgentVersionResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    agent_id: uuid.UUID
    version: int
    instructions: str
    capabilities: list[str]
    allowed_tools: list[str]
    model_policy: dict[str, Any]
    memory_policy: dict[str, Any]
    execution_limits: dict[str, Any]
    output_schema: dict[str, Any]
    definition_hash: str
    is_active: bool
    created_at: datetime


class AgentResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    owner_id: uuid.UUID | None
    slug: str
    name: str
    description: str
    agent_type: str
    status: str
    is_task_scoped: bool
    scoped_task_id: uuid.UUID | None
    created_at: datetime
    updated_at: datetime
    latest_version: AgentVersionResponse | None = None
    versions: list[AgentVersionResponse] = Field(default_factory=list)


class AgentValidationResponse(BaseModel):
    valid: bool
    errors: list[str] = Field(default_factory=list)
    normalized_tools: list[str] = Field(default_factory=list)
    definition_hash: str | None = None
