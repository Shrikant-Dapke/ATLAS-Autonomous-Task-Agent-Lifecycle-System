"""Typed models for isolated Docker sandbox execution."""

from __future__ import annotations

import uuid
from dataclasses import dataclass, field


@dataclass(frozen=True, slots=True)
class SandboxLimits:
    """Resource and execution limits enforced on sandbox containers."""

    cpus: float = 0.5
    memory_mb: int = 256
    pids_limit: int = 64
    tmpfs_mb: int = 64
    timeout_seconds: int = 30
    max_output_bytes: int = 65536
    max_artifact_bytes: int = 10485760


@dataclass(frozen=True, slots=True)
class SandboxArtifact:
    """Generated artifact bytes extracted from a sandbox run."""

    filename: str
    media_type: str
    content_bytes: bytes
    sha256: str


@dataclass(frozen=True, slots=True)
class SandboxSpec:
    """Specification for a single non-networked sandbox container invocation."""

    execution_id: uuid.UUID
    image: str
    command: list[str]
    stdin_data: bytes = b""
    env: dict[str, str] = field(default_factory=dict)
    limits: SandboxLimits = field(default_factory=SandboxLimits)
    workdir: str = "/workspace"


@dataclass(frozen=True, slots=True)
class SandboxResult:
    """Normalized execution output returned by a sandbox driver."""

    exit_code: int
    stdout: str
    stderr: str
    timed_out: bool = False
    truncated_stdout: bool = False
    truncated_stderr: bool = False
    structured_result: dict[str, object] | None = None
    artifacts: list[SandboxArtifact] = field(default_factory=list)
