"""Docker CLI sandbox driver with strict kernel isolation and fail-closed checks."""

from __future__ import annotations

import asyncio
import base64
import binascii
import hashlib
import json
import shutil
import uuid
from typing import Any

from atlas.core.config import Settings
from atlas.core.errors import ExecutionTimeoutError, SandboxUnavailableError
from atlas.sandbox.models import SandboxArtifact, SandboxResult, SandboxSpec

RESULT_MARKER = "__ATLAS_SANDBOX_RESULT__="

_UNAVAILABLE_ERR_PATTERNS = (
    "cannot connect to the docker daemon",
    "error during connect",
    "unable to find image",
    "no such image",
    "pull access denied",
    "tls: failed to verify certificate",
    "is the docker daemon running",
    "pipe/dockerdesktoplinuxengine",
)


def build_docker_run_args(spec: SandboxSpec, container_name: str) -> list[str]:
    """Build hardened `docker run` CLI flags with zero host mounts and no network."""
    if not spec.image.strip():
        raise SandboxUnavailableError("Sandbox container image must not be empty.")

    args: list[str] = [
        "run",
        "--rm",
        "--init",
        "-i",
        "--name",
        container_name,
        "--user",
        "65534:65534",
        "--read-only",
        "--network",
        "none",
        "--cap-drop",
        "ALL",
        "--security-opt",
        "no-new-privileges:true",
        "--pids-limit",
        str(spec.limits.pids_limit),
        "--memory",
        f"{spec.limits.memory_mb}m",
        "--memory-swap",
        f"{spec.limits.memory_mb}m",
        "--cpus",
        f"{spec.limits.cpus}",
        "--tmpfs",
        f"/tmp:rw,noexec,nosuid,nodev,size={spec.limits.tmpfs_mb}m",
        "--tmpfs",
        f"/workspace:rw,noexec,nosuid,nodev,size={spec.limits.tmpfs_mb}m,uid=65534,gid=65534",
        "--workdir",
        spec.workdir,
        "--label",
        "atlas.managed=true",
        "--label",
        f"atlas.execution_id={spec.execution_id}",
    ]

    for key, value in sorted(spec.env.items()):
        args.extend(["--env", f"{key}={value}"])

    args.append(spec.image)
    args.extend(spec.command)
    return args


def _truncate_text(data: bytes, max_bytes: int) -> tuple[str, bool]:
    if len(data) <= max_bytes:
        return data.decode("utf-8", errors="replace"), False
    clipped = data[:max_bytes].decode("utf-8", errors="replace")
    return f"{clipped}\n...[truncated]", True


def _extract_structured_result(
    raw_stdout: bytes,
    max_artifact_bytes: int,
) -> tuple[bytes, dict[str, Any] | None, list[SandboxArtifact]]:
    """Extract embedded `__ATLAS_SANDBOX_RESULT__=<json>` without letting logs corrupt JSON."""
    text = raw_stdout.decode("utf-8", errors="replace")
    marker_idx = text.rfind(RESULT_MARKER)
    if marker_idx == -1:
        return raw_stdout, None, []

    prefix_text = text[:marker_idx].rstrip("\n")
    json_segment = text[marker_idx + len(RESULT_MARKER) :].strip()
    first_line = json_segment.splitlines()[0] if json_segment else ""
    try:
        parsed = json.loads(first_line)
    except json.JSONDecodeError:
        return raw_stdout, None, []

    if not isinstance(parsed, dict):
        return raw_stdout, None, []

    raw_blobs = parsed.pop("_artifact_blobs", [])
    artifacts: list[SandboxArtifact] = []
    total_artifact_bytes = 0
    if isinstance(raw_blobs, list):
        for item in raw_blobs:
            if not isinstance(item, dict):
                continue
            filename = str(item.get("filename", "")).strip()
            media_type = str(item.get("media_type", "application/octet-stream"))
            content_b64 = str(item.get("content_b64", ""))
            expected_sha = str(item.get("sha256", ""))
            if not filename or not content_b64:
                continue
            try:
                content_bytes = base64.b64decode(content_b64, validate=True)
            except (binascii.Error, ValueError):
                continue
            actual_sha = hashlib.sha256(content_bytes).hexdigest()
            if expected_sha and actual_sha != expected_sha:
                continue
            if total_artifact_bytes + len(content_bytes) > max_artifact_bytes:
                break
            total_artifact_bytes += len(content_bytes)
            artifacts.append(
                SandboxArtifact(
                    filename=filename,
                    media_type=media_type,
                    content_bytes=content_bytes,
                    sha256=actual_sha,
                )
            )

    visible_stdout = prefix_text.encode("utf-8") if prefix_text else b""
    return visible_stdout, parsed, artifacts


class DockerSandboxDriver:
    """Executes tool payloads inside ephemeral, non-networked Docker containers."""

    def __init__(self, settings: Settings, docker_binary: str = "docker") -> None:
        self._settings = settings
        self._docker_binary = docker_binary

    def _resolve_docker_binary(self) -> str:
        binary_path = shutil.which(self._docker_binary)
        if binary_path is None:
            raise SandboxUnavailableError(
                f"Docker binary '{self._docker_binary}' is not installed or not on PATH."
            )
        return binary_path

    async def _force_remove_container(self, binary_path: str, container_name: str) -> None:
        """Best-effort `docker kill` and `docker rm -f` cleanup after timeout or cancellation."""
        for subcommand in ("kill", "rm"):
            cmd = [binary_path, subcommand]
            if subcommand == "rm":
                cmd.append("-f")
            cmd.append(container_name)
            try:
                cleanup = await asyncio.create_subprocess_exec(
                    *cmd,
                    stdout=asyncio.subprocess.DEVNULL,
                    stderr=asyncio.subprocess.DEVNULL,
                )
                await asyncio.wait_for(cleanup.wait(), timeout=5.0)
            except (OSError, TimeoutError):
                pass

    async def image_exists(self, image: str) -> bool:
        """Check whether a sandbox image is already present locally without pulling."""
        binary_path = self._resolve_docker_binary()
        proc = await asyncio.create_subprocess_exec(
            binary_path,
            "image",
            "inspect",
            image,
            stdout=asyncio.subprocess.DEVNULL,
            stderr=asyncio.subprocess.DEVNULL,
        )
        return (await proc.wait()) == 0

    async def run(self, spec: SandboxSpec) -> SandboxResult:
        """Run a container with `--pull never`, strict kernel isolation, and timeout cleanup."""
        binary_path = self._resolve_docker_binary()
        container_name = f"atlas-sbx-{spec.execution_id.hex[:12]}-{uuid.uuid4().hex[:8]}"
        args = build_docker_run_args(spec, container_name)
        # Never auto-pull unknown images during execution; image availability must be explicit.
        run_args = [args[0], "--pull", "never", *args[1:]]

        try:
            proc = await asyncio.create_subprocess_exec(
                binary_path,
                *run_args,
                stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
            )
        except OSError as exc:
            raise SandboxUnavailableError(
                f"Failed to launch Docker sandbox process: {exc}"
            ) from exc

        try:
            raw_stdout, raw_stderr = await asyncio.wait_for(
                proc.communicate(input=spec.stdin_data),
                timeout=float(spec.limits.timeout_seconds),
            )
        except TimeoutError as exc:
            await self._force_remove_container(binary_path, container_name)
            if proc.returncode is None:
                proc.kill()
                await proc.communicate()
            raise ExecutionTimeoutError(
                message=(
                    f"Sandbox container '{container_name}' timed out after "
                    f"{spec.limits.timeout_seconds}s."
                ),
                code="EXECUTION_TIMEOUT",
                details={"container_name": container_name},
            ) from exc
        except asyncio.CancelledError:
            await self._force_remove_container(binary_path, container_name)
            if proc.returncode is None:
                proc.kill()
                await proc.communicate()
            raise

        exit_code = int(proc.returncode or 0)
        stderr_lower = raw_stderr.decode("utf-8", errors="replace").lower()
        if exit_code in (125, 127) and any(p in stderr_lower for p in _UNAVAILABLE_ERR_PATTERNS):
            raise SandboxUnavailableError(
                message="Docker sandbox runtime or image is unavailable.",
                code="SANDBOX_UNAVAILABLE",
                details={"exit_code": exit_code, "stderr": stderr_lower[:500]},
            )
        if exit_code != 0 and any(
            p in stderr_lower
            for p in (
                "unable to find image",
                "no such image",
                "cannot connect to the docker daemon",
                "error during connect",
            )
        ):
            raise SandboxUnavailableError(
                message="Docker sandbox runtime or image is unavailable.",
                code="SANDBOX_UNAVAILABLE",
                details={"exit_code": exit_code, "stderr": stderr_lower[:500]},
            )

        visible_stdout_bytes, structured_result, artifacts = _extract_structured_result(
            raw_stdout,
            max_artifact_bytes=spec.limits.max_artifact_bytes,
        )
        stdout_text, truncated_stdout = _truncate_text(
            visible_stdout_bytes, spec.limits.max_output_bytes
        )
        stderr_text, truncated_stderr = _truncate_text(
            raw_stderr, spec.limits.max_output_bytes
        )

        return SandboxResult(
            exit_code=exit_code,
            stdout=stdout_text,
            stderr=stderr_text,
            timed_out=False,
            truncated_stdout=truncated_stdout,
            truncated_stderr=truncated_stderr,
            structured_result=structured_result,
            artifacts=artifacts,
        )
