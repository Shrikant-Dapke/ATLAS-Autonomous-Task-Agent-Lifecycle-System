"""Pydantic v2 contracts for goal extraction, LLM proposals, and validated DAG plans."""

from __future__ import annotations

import uuid
from typing import Any, Literal

from pydantic import BaseModel, Field

from atlas.tools.enums import ExecutionTarget


class ExtractedIntent(BaseModel):
    """Structured goal interpretation returned via `LLMProvider.generate_structured`."""

    goal_summary: str = Field(min_length=3, max_length=500)
    task_category: Literal[
        "research",
        "coding",
        "data_analysis",
        "document_generation",
        "file_management",
        "workflow",
    ]
    required_capabilities: list[str] = Field(min_length=1, max_length=20)
    recommended_agent_slug: str = Field(min_length=2, max_length=64)
    preferred_location: Literal["remote", "local_desktop", "hybrid"] = "remote"
    requires_workspace: bool = False
    complexity: Literal["simple", "moderate", "complex"] = "moderate"
    constraints: list[str] = Field(default_factory=list, max_length=20)
    planning_notes: str = Field(default="", max_length=1000)


class LLMProposedPlanStep(BaseModel):
    """Gemini/OpenAI structured-output safe step proposal (`arguments_json` as JSON string)."""

    step_key: str
    title: str
    description: str
    agent_slug: str
    tool_name: str
    tool_version: str = "1.0.0"
    execution_target: Literal[
        "remote", "sandbox_python", "sandbox_terminal", "local_desktop"
    ] | None = None
    dependencies: list[str] = Field(default_factory=list)
    arguments_json: str = Field(
        default="{}",
        description="Deterministic JSON object string matching the selected tool's input_schema.",
    )
    expected_output: str
    verification_criteria: str
    timeout_seconds: int | None = None


class LLMProposedExecutionPlan(BaseModel):
    """Structured execution graph proposal emitted by an LLM provider."""

    summary: str
    steps: list[LLMProposedPlanStep]
    verification_strategy: str


class PlanValidationIssue(BaseModel):
    code: str
    message: str
    step_key: str | None = None


class ValidatedPlanStep(BaseModel):
    step_key: str
    step_order: int
    title: str
    description: str
    agent_id: uuid.UUID
    agent_slug: str
    agent_version_id: uuid.UUID
    agent_version: int
    tool_name: str
    tool_version: str
    resolved_target: ExecutionTarget
    dependencies: list[str]
    arguments: dict[str, Any]
    expected_output: str
    verification_criteria: dict[str, Any]
    constraints: dict[str, Any]
    timeout_seconds: int


class ValidatedExecutionPlan(BaseModel):
    summary: str
    verification_strategy: str
    steps: list[ValidatedPlanStep]
    graph_json: dict[str, Any]
    plan_hash: str
