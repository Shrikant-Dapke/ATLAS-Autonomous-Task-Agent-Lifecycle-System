"""Core contracts and abstract base classes for ATLAS tools."""

import uuid
from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from typing import Any, Literal

from jsonschema import Draft202012Validator
from jsonschema.exceptions import SchemaError
from pydantic import BaseModel, ConfigDict, Field, computed_field, model_validator

from atlas.core.config import Settings
from atlas.execution.crypto import canonicalize_json, compute_sha256_hex
from atlas.tools.enums import ExecutionTarget, RiskClass


class ToolDefinition(BaseModel):
    """Immutable, versioned Blueprint Section 7 tool contract."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    name: str = Field(min_length=2, max_length=120)
    version: str = Field(min_length=1, max_length=32)
    display_name: str = Field(min_length=2, max_length=120)
    description: str = Field(min_length=4, max_length=1000)
    category: str = Field(min_length=2, max_length=64)
    input_schema: dict[str, Any]
    output_schema: dict[str, Any]
    default_risk_class: RiskClass
    allowed_targets: tuple[ExecutionTarget, ...] = Field(min_length=1)
    default_target: ExecutionTarget
    required_permissions: tuple[str, ...] = Field(min_length=1)
    timeout_seconds: int = Field(ge=1, le=300)
    max_timeout_seconds: int = Field(ge=1, le=600)
    max_output_bytes: int = Field(ge=256, le=1_048_576)
    requires_workspace: bool = False
    supports_cancellation: bool = True
    network_access: bool = False
    is_prohibited_autonomous: bool = False

    @model_validator(mode="after")
    def _validate_contract(self) -> "ToolDefinition":
        if self.default_target not in self.allowed_targets:
            raise ValueError("default_target must be included in allowed_targets.")
        if self.timeout_seconds > self.max_timeout_seconds:
            raise ValueError("timeout_seconds cannot exceed max_timeout_seconds.")
        try:
            Draft202012Validator.check_schema(self.input_schema)
            Draft202012Validator.check_schema(self.output_schema)
        except SchemaError as exc:
            raise ValueError(f"Invalid JSON Schema Draft 2020-12: {exc.message}") from exc
        return self

    @computed_field
    @property
    def schema_hash(self) -> str:
        """Deterministic SHA-256 hash over input and output JSON schemas."""
        return compute_sha256_hex(
            canonicalize_json(
                {
                    "input_schema": self.input_schema,
                    "output_schema": self.output_schema,
                }
            )
        )


@dataclass(frozen=True)
class ToolExecutionContext:
    """Server-constructed execution context passed to tool executors."""

    execution_id: uuid.UUID
    user_id: uuid.UUID
    settings: Settings
    resolved_target: ExecutionTarget
    timeout_seconds: int
    max_output_bytes: int
    workspace_id: uuid.UUID | None = None
    device_id: uuid.UUID | None = None
    extra: dict[str, Any] = field(default_factory=dict)


class ToolArtifactPayload(BaseModel):
    """Generated artifact returned by a tool executor for ArtifactStore persistence."""

    model_config = ConfigDict(extra="forbid")

    filename: str = Field(min_length=1, max_length=255)
    media_type: str = Field(min_length=3, max_length=128)
    content_bytes: bytes


class ToolExecutionOutput(BaseModel):
    """Normalized structured output returned by every tool executor."""

    model_config = ConfigDict(extra="forbid")

    status: Literal["completed", "failed"] = "completed"
    output: dict[str, Any] = Field(default_factory=dict)
    artifacts: list[ToolArtifactPayload] = Field(default_factory=list)
    exit_code: int | None = None
    error_code: str | None = None
    error_message: str | None = None


class BaseTool(ABC):
    """Abstract runtime contract implemented by executable ATLAS tools."""

    definition: ToolDefinition

    @abstractmethod
    async def validate(self, arguments: dict[str, Any]) -> dict[str, Any]:
        """Validate and normalize tool arguments before authorization or dispatch."""

    @abstractmethod
    async def execute(
        self, arguments: dict[str, Any], context: ToolExecutionContext
    ) -> ToolExecutionOutput:
        """Execute the validated tool call within `context` bounds."""

    async def cancel(self, execution_id: uuid.UUID) -> None:
        """Attempt best-effort cancellation for an active invocation."""
        return None
