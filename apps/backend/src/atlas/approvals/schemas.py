"""Pydantic v2 request and response schemas for the Human Approval Lifecycle."""

import uuid
from datetime import datetime
from typing import Any

from pydantic import BaseModel, ConfigDict, Field


class ApprovalResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    execution_id: uuid.UUID
    user_id: uuid.UUID
    request_sequence: int
    action_hash: str
    action_summary_json: dict[str, Any]
    risk_class: str
    status: str
    requested_at: datetime
    expires_at: datetime
    decided_at: datetime | None = None
    decided_by: uuid.UUID | None = None
    decision_reason: str | None = None
    consumed_at: datetime | None = None
    consumed_by_attempt: int | None = None


class PaginatedApprovalsResponse(BaseModel):
    items: list[ApprovalResponse]
    total: int
    limit: int
    offset: int


class ApproveActionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    expected_action_hash: str | None = Field(default=None, min_length=64, max_length=64)
    reason: str | None = Field(default=None, max_length=500)


class RejectActionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reason: str | None = Field(default=None, max_length=500)


class CancelApprovalRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reason: str | None = Field(default=None, max_length=500)
