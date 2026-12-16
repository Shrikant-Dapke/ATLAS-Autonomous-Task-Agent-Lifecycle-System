"""Pydantic v2 API schemas for Tool Registry discovery and admin toggles."""

import uuid
from datetime import datetime
from typing import Any

from pydantic import BaseModel, ConfigDict

from atlas.tools.enums import ExecutionTarget, RiskClass


class ToolDefinitionResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID | None = None
    name: str
    version: str
    display_name: str
    description: str
    category: str
    input_schema: dict[str, Any]
    output_schema: dict[str, Any]
    schema_hash: str
    default_risk_class: RiskClass
    allowed_targets: list[ExecutionTarget]
    default_target: ExecutionTarget
    required_permissions: list[str]
    timeout_seconds: int
    max_timeout_seconds: int
    max_output_bytes: int
    requires_workspace: bool
    supports_cancellation: bool
    network_access: bool
    is_prohibited_autonomous: bool
    is_enabled: bool = True
    updated_at: datetime | None = None


class ToolListResponse(BaseModel):
    items: list[ToolDefinitionResponse]
    total: int


class UpdateToolEnabledRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    is_enabled: bool
