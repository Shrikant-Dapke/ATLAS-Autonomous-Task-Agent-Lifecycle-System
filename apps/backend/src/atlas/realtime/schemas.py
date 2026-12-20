"""Pydantic v2 and dataclass contracts for M5 realtime task-event streaming."""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class RealtimeTicketRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    task_id: uuid.UUID


class RealtimeTicketResponse(BaseModel):
    ticket: str
    expires_at: datetime
    task_id: uuid.UUID
    ws_path: str


class TaskStreamAuthFrame(BaseModel):
    model_config = ConfigDict(extra="forbid")

    type: Literal["auth"]
    ticket: str = Field(min_length=1, max_length=256)
    after_sequence: int = Field(default=0, ge=0)


class TaskStreamPingFrame(BaseModel):
    model_config = ConfigDict(extra="forbid")

    type: Literal["ping"]


@dataclass(frozen=True)
class ConsumedRealtimeTicket:
    """Validated, single-use ticket payload atomically consumed from Redis."""

    user_id: uuid.UUID
    session_id: uuid.UUID
    task_id: uuid.UUID
    issued_at: datetime
    max_valid_until: datetime
    ticket_hash: str
