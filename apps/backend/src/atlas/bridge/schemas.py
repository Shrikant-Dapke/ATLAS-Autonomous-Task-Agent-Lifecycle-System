"""Pydantic v2 schemas and typed WebSocket frames for the Desktop Execution Bridge."""

import uuid
from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

from atlas.tools.enums import WorkspaceAccessMode


class EnrollDeviceRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=120)
    platform: Literal["windows", "macos", "linux"]
    public_key: str = Field(min_length=32, max_length=2048)


class DeviceResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    user_id: uuid.UUID
    name: str
    platform: str
    key_fingerprint: str
    status: str
    last_seen_at: datetime | None = None
    revoked_at: datetime | None = None
    created_at: datetime


class RegisterWorkspaceRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    device_id: uuid.UUID
    label: str = Field(min_length=1, max_length=120)
    root_path_hash: str = Field(pattern=r"^[a-f0-9]{64}$")
    display_path: str = Field(min_length=1, max_length=512)
    access_mode: WorkspaceAccessMode = WorkspaceAccessMode.READ_ONLY


class WorkspaceResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    user_id: uuid.UUID
    device_id: uuid.UUID
    label: str
    root_path_hash: str
    display_path: str
    access_mode: str
    is_active: bool
    created_at: datetime


class BridgeTicketRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    device_id: uuid.UUID


class BridgeTicketResponse(BaseModel):
    ticket: str
    expires_in: int
    device_id: uuid.UUID


BridgeMessageType = Literal[
    "auth.init",
    "auth.challenge",
    "auth.response",
    "auth.ok",
    "heartbeat.ping",
    "heartbeat.pong",
    "exec.request",
    "exec.ack",
    "exec.cancel",
    "exec.event",
    "exec.result",
    "exec.error",
]


class BridgeFrame(BaseModel):
    model_config = ConfigDict(extra="forbid")

    protocol_version: Literal[1] = 1
    message_id: uuid.UUID
    correlation_id: uuid.UUID
    type: BridgeMessageType
    timestamp: datetime
    payload: dict[str, Any] = Field(default_factory=dict)
