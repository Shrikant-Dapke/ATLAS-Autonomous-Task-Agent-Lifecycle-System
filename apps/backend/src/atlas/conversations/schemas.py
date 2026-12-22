"""Pydantic v2 request and response schemas for lightweight M6 conversations."""

from __future__ import annotations

import json
import uuid
from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from atlas.tools.enums import DataClassification

ConversationStatus = Literal["active", "archived"]
MessageRole = Literal["user", "assistant", "system"]

MAX_CONVERSATION_METADATA_BYTES = 16_384


def _validate_metadata_size(value: dict[str, Any]) -> dict[str, Any]:
    try:
        encoded = json.dumps(value, separators=(",", ":"), allow_nan=False).encode("utf-8")
    except (TypeError, ValueError) as exc:
        raise ValueError("Metadata must be valid JSON-serializable data.") from exc
    if len(encoded) > MAX_CONVERSATION_METADATA_BYTES:
        raise ValueError(
            f"Metadata exceeds maximum size of {MAX_CONVERSATION_METADATA_BYTES} bytes."
        )
    return value


class CreateConversationRequest(BaseModel):
    """Create a user-owned lightweight conversation thread."""

    model_config = ConfigDict(extra="forbid")

    title: str = Field(min_length=1, max_length=200)
    data_classification: DataClassification = DataClassification.INTERNAL
    metadata: dict[str, Any] = Field(default_factory=dict)

    @field_validator("title")
    @classmethod
    def _strip_non_blank_title(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            raise ValueError("Conversation title cannot be blank.")
        return stripped

    @field_validator("metadata")
    @classmethod
    def _check_metadata(cls, value: dict[str, Any]) -> dict[str, Any]:
        return _validate_metadata_size(value)


class UpdateConversationRequest(BaseModel):
    """Update mutable metadata, title, classification, or archive state."""

    model_config = ConfigDict(extra="forbid")

    title: str | None = Field(default=None, min_length=1, max_length=200)
    status: ConversationStatus | None = None
    data_classification: DataClassification | None = None
    metadata: dict[str, Any] | None = None

    @field_validator("title")
    @classmethod
    def _strip_optional_title(cls, value: str | None) -> str | None:
        if value is None:
            return None
        stripped = value.strip()
        if not stripped:
            raise ValueError("Conversation title cannot be blank.")
        return stripped

    @field_validator("metadata")
    @classmethod
    def _check_optional_metadata(cls, value: dict[str, Any] | None) -> dict[str, Any] | None:
        if value is None:
            return None
        return _validate_metadata_size(value)


class CreateConversationMessageRequest(BaseModel):
    """Append a message with server-assigned monotonic sequence ordering."""

    model_config = ConfigDict(extra="forbid")

    role: MessageRole = "user"
    content: str = Field(min_length=1, max_length=20_000)
    linked_task_id: uuid.UUID | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)

    @field_validator("content")
    @classmethod
    def _strip_non_blank_content(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            raise ValueError("Message content cannot be blank.")
        return stripped

    @field_validator("metadata")
    @classmethod
    def _check_metadata(cls, value: dict[str, Any]) -> dict[str, Any]:
        return _validate_metadata_size(value)


class ConversationResponse(BaseModel):
    """Public representation of a user-owned conversation thread."""

    id: uuid.UUID
    title: str
    status: ConversationStatus
    data_classification: str
    metadata: dict[str, Any]
    message_count: int
    linked_task_count: int
    last_message_at: datetime | None
    created_at: datetime
    updated_at: datetime


class PaginatedConversationsResponse(BaseModel):
    items: list[ConversationResponse]
    total: int
    limit: int
    offset: int


class ConversationMessageResponse(BaseModel):
    """Public representation of a sequenced conversation message."""

    id: uuid.UUID
    conversation_id: uuid.UUID
    sequence: int
    role: MessageRole
    content: str
    linked_task_id: uuid.UUID | None
    metadata: dict[str, Any]
    created_at: datetime


class PaginatedConversationMessagesResponse(BaseModel):
    conversation_id: uuid.UUID
    items: list[ConversationMessageResponse]
    total: int
    limit: int
    offset: int


class DeleteConversationResponse(BaseModel):
    deleted: bool
    conversation_id: uuid.UUID
