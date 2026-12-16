"""Sandbox-backed tool executors for M3 (`python.execute`, `terminal.execute`, etc.)."""

from __future__ import annotations

import json
from typing import Any

from jsonschema import Draft202012Validator
from jsonschema import ValidationError as JsonSchemaValidationError

from atlas.core.config import Settings
from atlas.core.errors import (
    ExecutionTimeoutError,
    PolicyDeniedError,
    SandboxUnavailableError,
    ValidationError,
)
from atlas.sandbox.docker_driver import DockerSandboxDriver
from atlas.sandbox.driver import FakeSandboxDriver, SandboxDriver
from atlas.sandbox.models import SandboxLimits, SandboxResult, SandboxSpec
from atlas.tools.base import (
    BaseTool,
    ToolArtifactPayload,
    ToolDefinition,
    ToolExecutionContext,
    ToolExecutionOutput,
)
from atlas.tools.catalog.definitions import BUILTIN_TOOL_DEFINITION_MAP
from atlas.tools.enums import ExecutionTarget

_SANDBOX_RUNNER_PATH = "/opt/atlas/python_runner.py"


def _build_limits(settings: Settings, context: ToolExecutionContext) -> SandboxLimits:
    return SandboxLimits(
        cpus=settings.sandbox_cpu_limit,
        memory_mb=settings.sandbox_memory_mb,
        pids_limit=settings.sandbox_pids_limit,
        tmpfs_mb=settings.sandbox_tmpfs_mb,
        timeout_seconds=context.timeout_seconds,
        max_output_bytes=context.max_output_bytes,
        max_artifact_bytes=settings.artifact_max_bytes,
    )


def _validate_with_schema(schema: dict[str, Any], payload: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(payload, dict):
        raise ValidationError("Tool input arguments must be a JSON object.")
    validator = Draft202012Validator(schema)
    try:
        validator.validate(payload)
    except JsonSchemaValidationError as exc:
        raise ValidationError(
            message=f"Tool schema validation failed: {exc.message}",
            details={"path": list(exc.path)},
        ) from exc
    return dict(payload)


def _extract_tool_artifacts(result: SandboxResult) -> list[ToolArtifactPayload]:
    return [
        ToolArtifactPayload(
            filename=artifact.filename,
            media_type=artifact.media_type,
            content_bytes=artifact.content_bytes,
        )
        for artifact in result.artifacts
    ]


class _BaseSandboxTool(BaseTool):
    """Shared driver resolution, target enforcement, and schema helpers for sandbox tools."""

    def __init__(self, driver: SandboxDriver | None = None) -> None:
        self._driver = driver

    def _resolve_driver(self, settings: Settings) -> SandboxDriver:
        if self._driver is not None:
            if isinstance(self._driver, FakeSandboxDriver) and settings.app_env != "test":
                raise SandboxUnavailableError(
                    "FakeSandboxDriver cannot be used outside APP_ENV='test'."
                )
            return self._driver

        if settings.sandbox_driver == "docker":
            return DockerSandboxDriver(settings)
        if settings.sandbox_driver == "fake":
            return FakeSandboxDriver(settings)
        raise SandboxUnavailableError(
            f"Unsupported sandbox driver configured: '{settings.sandbox_driver}'."
        )

    def _assert_allowed_target(self, context: ToolExecutionContext) -> None:
        if context.resolved_target not in self.definition.allowed_targets:
            raise PolicyDeniedError(
                message=(
                    f"Tool '{self.definition.name}' cannot run on target "
                    f"'{context.resolved_target.value}'."
                ),
                code="TARGET_NOT_ALLOWED",
            )

    async def validate(self, arguments: dict[str, Any]) -> dict[str, Any]:
        return _validate_with_schema(self.definition.input_schema, arguments)


class _PythonRunnerTool(_BaseSandboxTool):
    """Base executor for tools implemented by `infra/sandbox/python_runner.py`."""

    async def execute(
        self, arguments: dict[str, Any], context: ToolExecutionContext
    ) -> ToolExecutionOutput:
        self._assert_allowed_target(context)
        normalized = await self.validate(arguments)
        driver = self._resolve_driver(context.settings)

        stdin_payload = {
            "mode": self.definition.name,
            "cpu_limit_seconds": context.timeout_seconds,
            "max_file_bytes": context.settings.artifact_max_bytes,
            "arguments": normalized,
        }
        spec = SandboxSpec(
            execution_id=context.execution_id,
            image=context.settings.sandbox_python_image,
            command=["python", "-I", _SANDBOX_RUNNER_PATH],
            stdin_data=json.dumps(stdin_payload, ensure_ascii=False).encode("utf-8"),
            limits=_build_limits(context.settings, context),
        )

        result = await driver.run(spec)
        if result.timed_out:
            raise ExecutionTimeoutError(
                message=(
                    f"Sandbox execution for '{self.definition.name}' timed out after "
                    f"{context.timeout_seconds}s."
                )
            )

        tool_artifacts = _extract_tool_artifacts(result)
        structured = result.structured_result
        if structured is None:
            if self.definition.name == "python.execute":
                fallback_output = {
                    "exit_code": result.exit_code,
                    "stdout": result.stdout,
                    "stderr": result.stderr,
                    "artifacts": [a.filename for a in tool_artifacts],
                }
                return ToolExecutionOutput(
                    status="completed" if result.exit_code == 0 else "failed",
                    output=fallback_output,
                    artifacts=tool_artifacts,
                    exit_code=result.exit_code,
                    error_code=None if result.exit_code == 0 else "SANDBOX_EXECUTION_FAILED",
                    error_message=(
                        None
                        if result.exit_code == 0
                        else (result.stderr or "Python sandbox exited without structured output.")
                    ),
                )
            return ToolExecutionOutput(
                status="failed",
                output={},
                artifacts=[],
                exit_code=result.exit_code,
                error_code="SANDBOX_EXECUTION_FAILED",
                error_message=(
                    result.stderr or "Python sandbox failed to produce structured output."
                ),
            )

        allowed_keys = set(self.definition.output_schema.get("properties", {}).keys())
        clean_output = {k: v for k, v in structured.items() if k in allowed_keys}
        if "artifacts" in allowed_keys and "artifacts" not in clean_output:
            clean_output["artifacts"] = [a.filename for a in tool_artifacts]

        Draft202012Validator(self.definition.output_schema).validate(clean_output)

        if result.exit_code != 0:
            return ToolExecutionOutput(
                status="failed",
                output=clean_output,
                artifacts=tool_artifacts,
                exit_code=result.exit_code,
                error_code="TOOL_NONZERO_EXIT",
                error_message=str(clean_output.get("stderr") or result.stderr or "Non-zero exit."),
            )
        return ToolExecutionOutput(
            status="completed",
            output=clean_output,
            artifacts=tool_artifacts,
            exit_code=0,
        )


class PythonExecuteTool(_PythonRunnerTool):
    """Executor for `python.execute@1.0.0`."""

    definition: ToolDefinition = BUILTIN_TOOL_DEFINITION_MAP[("python.execute", "1.0.0")]


class CsvAnalyzeTool(_PythonRunnerTool):
    """Executor for `data.csv_analyze@1.0.0`."""

    definition: ToolDefinition = BUILTIN_TOOL_DEFINITION_MAP[("data.csv_analyze", "1.0.0")]


class DocGenerateTool(_PythonRunnerTool):
    """Executor for `doc.generate@1.0.0`."""

    definition: ToolDefinition = BUILTIN_TOOL_DEFINITION_MAP[("doc.generate", "1.0.0")]


class TerminalExecuteTool(_BaseSandboxTool):
    """Executor for `terminal.execute@1.0.0`."""

    definition: ToolDefinition = BUILTIN_TOOL_DEFINITION_MAP[("terminal.execute", "1.0.0")]

    async def execute(
        self, arguments: dict[str, Any], context: ToolExecutionContext
    ) -> ToolExecutionOutput:
        self._assert_allowed_target(context)
        normalized = await self.validate(arguments)
        driver = self._resolve_driver(context.settings)

        if context.resolved_target != ExecutionTarget.SANDBOX_TERMINAL:
            raise PolicyDeniedError(
                message="terminal.execute requires SANDBOX_TERMINAL target.",
                code="TARGET_NOT_ALLOWED",
            )

        spec = SandboxSpec(
            execution_id=context.execution_id,
            image=context.settings.sandbox_terminal_image,
            command=["/bin/sh", "-c", str(normalized["command"])],
            stdin_data=b"",
            limits=_build_limits(context.settings, context),
        )
        result = await driver.run(spec)
        if result.timed_out:
            raise ExecutionTimeoutError(
                message=(
                    f"Sandbox execution for 'terminal.execute' timed out after "
                    f"{context.timeout_seconds}s."
                )
            )

        clean_output = {
            "exit_code": result.exit_code,
            "stdout": result.stdout,
            "stderr": result.stderr,
        }
        Draft202012Validator(self.definition.output_schema).validate(clean_output)

        if result.exit_code != 0:
            return ToolExecutionOutput(
                status="failed",
                output=clean_output,
                artifacts=[],
                exit_code=result.exit_code,
                error_code="TOOL_NONZERO_EXIT",
                error_message=result.stderr or f"Command exited with status {result.exit_code}.",
            )
        return ToolExecutionOutput(
            status="completed",
            output=clean_output,
            artifacts=[],
            exit_code=0,
        )
