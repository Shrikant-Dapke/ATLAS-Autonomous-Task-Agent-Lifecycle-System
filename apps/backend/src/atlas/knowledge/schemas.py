"""Pydantic request and response schemas for the M6 Knowledge Document Pipeline."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from atlas.memory.schemas import EmbeddingStatus
from atlas.tools.enums import DataClassification

KnowledgeSourceType = Literal["upload", "text", "execution_artifact"]
IndexingStatus = Literal["pending", "indexing", "ready", "ready_lexical_only", "failed"]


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
        raise ValueError("A document may have at most 20 tags.")
    return cleaned


class CreateKnowledgeTextRequest(BaseModel):
    """Ingest a UTF-8 text knowledge document directly via JSON."""

    model_config = ConfigDict(extra="forbid")

    title: str = Field(min_length=1, max_length=200)
    filename: str = Field(default="document.md", min_length=1, max_length=160)
    content: str = Field(min_length=1, max_length=500_000)
    media_type: str | None = Field(default=None, max_length=100)
    data_classification: DataClassification = DataClassification.INTERNAL
    tags: list[str] = Field(default_factory=list, max_length=20)
    metadata: dict[str, Any] = Field(default_factory=dict)

    @field_validator("title")
    @classmethod
    def _clean_title(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            raise ValueError("Document title cannot be blank.")
        return stripped

    @field_validator("content")
    @classmethod
    def _clean_content(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("Document content cannot be blank.")
        return value

    @field_validator("tags")
    @classmethod
    def _clean_tags(cls, value: list[str]) -> list[str]:
        return _normalize_tags(value)


class CreateKnowledgeFromArtifactRequest(BaseModel):
    """Index an owned ExecutionArtifact into the user's knowledge store."""

    model_config = ConfigDict(extra="forbid")

    title: str | None = Field(default=None, max_length=200)
    data_classification: DataClassification = DataClassification.INTERNAL
    tags: list[str] = Field(default_factory=list, max_length=20)

    @field_validator("title")
    @classmethod
    def _clean_optional_title(cls, value: str | None) -> str | None:
        if value is None:
            return None
        stripped = value.strip()
        return stripped or None

    @field_validator("tags")
    @classmethod
    def _clean_tags(cls, value: list[str]) -> list[str]:
        return _normalize_tags(value)


class UpdateKnowledgeDocumentRequest(BaseModel):
    """Update metadata or classification (escalating classification purges chunk vectors)."""

    model_config = ConfigDict(extra="forbid")

    title: str | None = Field(default=None, min_length=1, max_length=200)
    tags: list[str] | None = Field(default=None, max_length=20)
    data_classification: DataClassification | None = None

    @field_validator("title")
    @classmethod
    def _clean_optional_title(cls, value: str | None) -> str | None:
        if value is None:
            return None
        stripped = value.strip()
        if not stripped:
            raise ValueError("Document title cannot be blank.")
        return stripped

    @field_validator("tags")
    @classmethod
    def _clean_optional_tags(cls, value: list[str] | None) -> list[str] | None:
        if value is None:
            return None
        return _normalize_tags(value)


class KnowledgeDocumentResponse(BaseModel):
    id: uuid.UUID
    title: str
    filename: str
    media_type: str
    source_type: KnowledgeSourceType
    source_artifact_id: uuid.UUID | None
    data_classification: str
    sha256: str
    size_bytes: int
    indexing_status: IndexingStatus
    chunk_count: int
    error_message: str | None
    tags: list[str]
    metadata: dict[str, Any]
    indexed_at: datetime | None
    created_at: datetime
    updated_at: datetime


class PaginatedKnowledgeDocumentsResponse(BaseModel):
    items: list[KnowledgeDocumentResponse]
    total: int
    limit: int
    offset: int


class DocumentChunkResponse(BaseModel):
    """Public chunk view (never exposes raw embedding float arrays)."""

    id: uuid.UUID
    document_id: uuid.UUID
    chunk_index: int
    content: str
    char_count: int
    sha256: str
    data_classification: str
    metadata: dict[str, Any]
    has_embedding: bool
    embedding_provider: str | None
    embedding_model: str | None
    embedding_dimensions: int | None
    embedding_status: EmbeddingStatus
    created_at: datetime


class PaginatedDocumentChunksResponse(BaseModel):
    items: list[DocumentChunkResponse]
    total: int
    limit: int
    offset: int


class DeleteKnowledgeDocumentResponse(BaseModel):
    status: Literal["deleted"] = "deleted"
    id: uuid.UUID
