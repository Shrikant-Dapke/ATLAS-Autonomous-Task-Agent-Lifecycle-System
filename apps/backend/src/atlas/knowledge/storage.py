"""Contained filesystem storage with atomic writes and SHA-256 verification."""

from __future__ import annotations

import hashlib
import hmac
import os
import re
import uuid
from dataclasses import dataclass
from pathlib import Path

from atlas.core.errors import AtlasError, ConflictError, NotFoundError, ValidationError
from atlas.core.logging import get_logger

logger = get_logger(__name__)

_SAFE_NAME_RE = re.compile(r"[^A-Za-z0-9._-]+")
_DEFAULT_MAX_BYTES = 5_242_880


@dataclass(frozen=True)
class StoredKnowledgeFile:
    storage_key: str
    sha256: str
    size_bytes: int
    filename: str


def sanitize_knowledge_filename(raw_name: str) -> str:
    """Strip directory components, traversal tokens, and unsafe chars from uploaded names."""
    # Handle both POSIX and Windows separators regardless of host platform.
    normalized = raw_name.replace("\\", "/").strip()
    base = normalized.rsplit("/", 1)[-1]
    cleaned = _SAFE_NAME_RE.sub("_", base).strip(".")
    if not cleaned or cleaned in (".", ".."):
        return "document.txt"
    if len(cleaned) > 160:
        stem, dot, ext = cleaned.rpartition(".")
        if dot and len(ext) <= 16:
            cleaned = f"{stem[: max(1, 160 - len(ext) - 1)]}.{ext}"
        else:
            cleaned = cleaned[:160]
    return cleaned


class KnowledgeStorage:
    """Persists and reads bounded knowledge documents strictly within `base_dir`."""

    def __init__(self, base_dir: Path | str, *, max_bytes: int = _DEFAULT_MAX_BYTES) -> None:
        self.base_dir = Path(base_dir).resolve()
        self.max_bytes = max_bytes

    def resolve_contained_path(self, storage_key: str) -> Path:
        """Resolve `storage_key` and reject any absolute path or traversal escape."""
        if not storage_key or "\x00" in storage_key:
            raise ValidationError(
                message="Invalid knowledge storage key.",
                code="INVALID_KNOWLEDGE_PATH",
            )
        raw_path = Path(storage_key)
        if raw_path.is_absolute():
            raise ValidationError(
                message="Knowledge storage key must be relative.",
                code="INVALID_KNOWLEDGE_PATH",
            )
        candidate = (self.base_dir / storage_key).resolve()
        if not candidate.is_relative_to(self.base_dir) or candidate == self.base_dir:
            raise ValidationError(
                message="Knowledge storage key escapes configured storage directory.",
                code="INVALID_KNOWLEDGE_PATH",
            )
        return candidate

    def write_document_bytes(
        self,
        *,
        user_id: uuid.UUID,
        document_id: uuid.UUID,
        filename: str,
        data: bytes,
        max_bytes: int | None = None,
    ) -> StoredKnowledgeFile:
        """Write raw bytes atomically inside `{base_dir}/{user_id}/{doc_id}_{safe_name}`."""
        limit = self.max_bytes if max_bytes is None else max_bytes
        size = len(data)
        if size == 0:
            raise ValidationError(
                message="Uploaded document is empty.",
                code="EMPTY_DOCUMENT",
            )
        if size > limit:
            raise AtlasError(
                code="DOCUMENT_TOO_LARGE",
                message=f"Document exceeds maximum allowed size of {limit} bytes.",
                status_code=413,
                details={"max_bytes": limit, "size_bytes": size},
            )

        safe_name = sanitize_knowledge_filename(filename)
        storage_key = f"{user_id}/{document_id}_{safe_name}"
        target_path = self.resolve_contained_path(storage_key)
        target_path.parent.mkdir(parents=True, exist_ok=True)

        tmp_path = target_path.with_name(f".{target_path.name}.{uuid.uuid4().hex}.tmp")
        try:
            tmp_path.write_bytes(data)
            os.replace(tmp_path, target_path)
        except Exception:
            if tmp_path.exists():
                tmp_path.unlink(missing_ok=True)
            raise

        digest = hashlib.sha256(data).hexdigest()
        return StoredKnowledgeFile(
            storage_key=storage_key,
            sha256=digest,
            size_bytes=size,
            filename=safe_name,
        )

    def read_verified_bytes(self, storage_key: str, *, expected_sha256: str) -> bytes:
        """Read document bytes and enforce constant-time SHA-256 integrity verification."""
        target_path = self.resolve_contained_path(storage_key)
        if not target_path.is_file():
            raise NotFoundError(
                message="Stored knowledge document file is missing.",
                code="KNOWLEDGE_FILE_NOT_FOUND",
            )
        data = target_path.read_bytes()
        actual_sha = hashlib.sha256(data).hexdigest()
        if not hmac.compare_digest(actual_sha, expected_sha256):
            raise ConflictError(
                message="Stored knowledge document failed SHA-256 integrity verification.",
                code="DOCUMENT_INTEGRITY_ERROR",
            )
        return data

    def delete_file_best_effort(self, storage_key: str) -> bool:
        """Delete a contained knowledge file; call strictly post-commit or on rollback cleanup."""
        try:
            target_path = self.resolve_contained_path(storage_key)
            if target_path.is_file():
                target_path.unlink()
                return True
            return False
        except (ValidationError, OSError) as exc:
            logger.warning(
                "knowledge_file_delete_failed",
                error=type(exc).__name__,
            )
            return False
