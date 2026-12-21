"""Pydantic request and response schemas for the M6 Memory Engine."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from atlas.tools.enums import DataClassification

MemoryType = Literal[
    "conversational",
    "preference",
    "episodic",
    "semantic",
    "procedural",
    "knowledge",
]
MemoryStatus = Literal["active", "proposed", "rejected", "archived", "expired"]
MemoryTrustLevel = Literal["verified", "system_recorded", "inferred"]
MemorySourceType = Literal["user", "task", "conversation", "document", "agent_extraction"]
EmbeddingStatus = Literal["pending", "ready", "skipped_policy", "failed"]
RetrievalMode = Literal["hybrid", "lexical_only"]


def _normalize_tags(raw: list[str] | None) -> list[str]:
    if not raw:
        return []
    seen: set[str] = set()
    cleaned: list[str] = []
    for item in raw:
        tag = item.strip().lower()
        if not tag:
            continue
        if len(tag) > 40:
            raise ValueError("Each tag must be 40 characters or fewer.")
        if tag not in seen:
            seen.add(tag)
            cleaned.append(tag)
    if len(cleaned) > 20:
        raise ValueError("A memory may have at most 20 tags.")
    return cleaned


class CreateMemoryRequest(BaseModel):
    """Create a user-authored verified memory record."""

    model_config = ConfigDict(extra="forbid")

    memory_type: MemoryType
    title: str | None = Field(default=None, max_length=200)
    content: str = Field(min_length=1, max_length=10_000)
    data_classification: DataClassification = DataClassification.INTERNAL
    tags: list[str] = Field(default_factory=list, max_length=20)
    expires_at: datetime | None = None
    source_conversation_id: uuid.UUID | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)

    @field_validator("content")
    @classmethod
    def _validate_non_blank_content(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            raise ValueError("Memory content cannot be blank.")
        return stripped

    @field_validator("title")
    @classmethod
    def _normalize_title(cls, value: str | None) -> str | None:
        if value is None:
            return None
        stripped = value.strip()
        return stripped or None

    @field_validator("tags")
    @classmethod
    def _clean_tags(cls, value: list[str]) -> list[str]:
        return _normalize_tags(value)


class UpdateMemoryRequest(BaseModel):
    """Update mutable fields of an owned memory (never promotes proposed -> active)."""

    model_config = ConfigDict(extra="forbid")

    title: str | None = Field(default=None, max_length=200)
    content: str | None = Field(default=None, min_length=1, max_length=10_000)
    tags: list[str] | None = Field(default=None, max_length=20)
    data_classification: DataClassification | None = None
    status: Literal["active", "archived"] | None = None
    expires_at: datetime | None = None
    clear_expires_at: bool = False

    @field_validator("content")
    @classmethod
    def _validate_optional_content(cls, value: str | None) -> str | None:
        if value is None:
            return None
        stripped = value.strip()
        if not stripped:
            raise ValueError("Memory content cannot be blank.")
        return stripped

    @field_validator("title")
    @classmethod
    def _normalize_optional_title(cls, value: str | None) -> str | None:
        if value is None:
            return None
        stripped = value.strip()
        return stripped or None

    @field_validator("tags")
    @classmethod
    def _clean_optional_tags(cls, value: list[str] | None) -> list[str] | None:
        if value is None:
            return None
        return _normalize_tags(value)


class MemorySearchRequest(BaseModel):
    """Hybrid pgvector + FTS search request scoped strictly to the caller."""

    model_config = ConfigDict(extra="forbid")

    query: str = Field(min_length=1, max_length=1000)
    memory_types: list[MemoryType] | None = None
    data_classifications: list[DataClassification] | None = None
    source_conversation_id: uuid.UUID | None = None
    include_knowledge: bool = False
    limit: int = Field(default=10, ge=1, le=50)

    @field_validator("query")
    @classmethod
    def _strip_query(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            raise ValueError("Search query cannot be blank.")
        return stripped


class MemoryResponse(BaseModel):
    """Public memory representation (never exposes raw embedding float arrays)."""

    id: uuid.UUID
    memory_type: MemoryType
    status: MemoryStatus
    trust_level: MemoryTrustLevel
    data_classification: str
    title: str | None
    content: str
    content_hash: str
    tags: list[str]
    metadata: dict[str, Any]
    source_type: MemorySourceType
    source_task_id: uuid.UUID | None
    source_conversation_id: uuid.UUID | None
    source_document_id: uuid.UUID | None
    confidence: float
    has_embedding: bool
    embedding_provider: str | None
    embedding_model: str | None
    embedding_dimensions: int | None
    embedding_status: EmbeddingStatus
    expires_at: datetime | None
    reviewed_at: datetime | None
    created_at: datetime
    updated_at: datetime


class PaginatedMemoriesResponse(BaseModel):
    items: list[MemoryResponse]
    total: int
    limit: int
    offset: int


class MemorySearchHit(BaseModel):
    source_kind: Literal["memory", "knowledge_chunk"]
    id: uuid.UUID
    document_id: uuid.UUID | None = None
    title: str | None = None
    excerpt: str
    memory_type: MemoryType | None = None
    trust_level: MemoryTrustLevel | None = None
    data_classification: str
    source_type: str | None = None
    source_task_id: uuid.UUID | None = None
    source_conversation_id: uuid.UUID | None = None
    vector_score: float | None = None
    lexical_score: float | None = None
    rrf_score: float
    retrieval_mode: RetrievalMode
    created_at: datetime


class MemorySearchResponse(BaseModel):
    query: str
    retrieval_mode: RetrievalMode
    embedding_status: EmbeddingStatus
    hits: list[MemorySearchHit]
    total: int


class DeleteMemoryResponse(BaseModel):
    status: Literal["deleted"] = "deleted"
    id: uuid.UUID
