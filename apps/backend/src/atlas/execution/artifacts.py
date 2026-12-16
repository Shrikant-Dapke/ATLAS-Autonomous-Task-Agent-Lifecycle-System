"""Secure local filesystem store and integrity verifier for execution artifacts."""

from __future__ import annotations

import hashlib
import os
import re
import uuid
from pathlib import Path

from sqlalchemy.ext.asyncio import AsyncSession

from atlas.core.errors import ConflictError, NotFoundError, ValidationError
from atlas.execution.models import ExecutionArtifact
from atlas.tools.base import ToolArtifactPayload

_SAFE_NAME_RE = re.compile(r"[^A-Za-z0-9._-]+")


def _sanitize_artifact_filename(raw_name: str) -> str:
    base = os.path.basename(raw_name.strip())
    cleaned = _SAFE_NAME_RE.sub("_", base).strip(".")
    if not cleaned or cleaned in (".", ".."):
        return "artifact.bin"
    return cleaned[:160]


class ArtifactStore:
    """Persists and reads bounded execution artifacts strictly within `base_dir`."""

    def __init__(self, base_dir: Path | str, *, max_bytes: int = 10_485_760) -> None:
        self.base_dir = Path(base_dir).resolve()
        self.max_bytes = max_bytes

    def _resolve_contained_path(self, relative_key: str) -> Path:
        candidate = (self.base_dir / relative_key).resolve()
        if not candidate.is_relative_to(self.base_dir):
            raise ValidationError(
                message="Artifact storage key escapes configured artifacts directory.",
                code="INVALID_ARTIFACT_PATH",
            )
        return candidate

    async def save_artifacts(
        self,
        db: AsyncSession,
        *,
        execution_id: uuid.UUID,
        user_id: uuid.UUID,
        payloads: list[ToolArtifactPayload],
    ) -> list[ExecutionArtifact]:
        """Write tool artifact payloads safely to disk and persist `ExecutionArtifact` rows."""
        if not payloads:
            return []

        total_bytes = sum(len(item.content_bytes) for item in payloads)
        if total_bytes > self.max_bytes:
            raise ValidationError(
                message="Generated artifacts exceed configured maximum artifact storage limit.",
                code="ARTIFACT_SIZE_EXCEEDED",
            )

        records: list[ExecutionArtifact] = []
        self.base_dir.mkdir(parents=True, exist_ok=True)
        for item in payloads:
            artifact_id = uuid.uuid4()
            safe_name = _sanitize_artifact_filename(item.filename)
            storage_key = f"{user_id}/{execution_id}/{artifact_id}_{safe_name}"
            target_path = self._resolve_contained_path(storage_key)
            target_path.parent.mkdir(parents=True, exist_ok=True)
            target_path.write_bytes(item.content_bytes)

            sha256_hex = hashlib.sha256(item.content_bytes).hexdigest()
            record = ExecutionArtifact(
                id=artifact_id,
                execution_id=execution_id,
                user_id=user_id,
                filename=safe_name,
                media_type=item.media_type,
                sha256=sha256_hex,
                size_bytes=len(item.content_bytes),
                storage_key=storage_key,
            )
            db.add(record)
            records.append(record)

        await db.flush()
        return records

    def read_artifact_bytes(self, artifact: ExecutionArtifact) -> bytes:
        """Read artifact bytes from disk and verify SHA-256 content integrity."""
        target_path = self._resolve_contained_path(artifact.storage_key)
        if not target_path.is_file():
            raise NotFoundError(
                message="Artifact file is missing from storage.",
                code="ARTIFACT_NOT_FOUND",
            )
        data = target_path.read_bytes()
        if hashlib.sha256(data).hexdigest() != artifact.sha256:
            raise ConflictError(
                message="Stored artifact failed SHA-256 integrity verification.",
                code="ARTIFACT_INTEGRITY_ERROR",
            )
        return data
