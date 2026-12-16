"""Local desktop tool adapters dispatching strictly via `BridgeConnectionManager`."""

from __future__ import annotations

from typing import Any

from jsonschema import Draft202012Validator
from jsonschema import ValidationError as JsonSchemaValidationError

from atlas.bridge.manager import BridgeConnectionManager
from atlas.core.errors import BridgeUnavailableError, PolicyDeniedError, ValidationError
from atlas.tools.base import BaseTool, ToolDefinition, ToolExecutionContext, ToolExecutionOutput
from atlas.tools.catalog.definitions import BUILTIN_TOOL_DEFINITION_MAP
from atlas.tools.enums import ExecutionTarget


class _BaseLocalDesktopTool(BaseTool):
    """Dispatches authorized local workspace operations over the desktop WS bridge (no fallback)."""

    def __init__(self, bridge_manager: BridgeConnectionManager | None = None) -> None:
        self._bridge_manager = bridge_manager

    async def validate(self, arguments: dict[str, Any]) -> dict[str, Any]:
        if not isinstance(arguments, dict):
            raise ValidationError("Local tool arguments must be a JSON object.")
        try:
            Draft202012Validator(self.definition.input_schema).validate(arguments)
        except JsonSchemaValidationError as exc:
            raise ValidationError(
                message=f"Tool schema validation failed: {exc.message}",
                code="TOOL_INPUT_INVALID",
                details={"path": list(exc.path)},
            ) from exc
        return dict(arguments)

    async def execute(
        self, arguments: dict[str, Any], context: ToolExecutionContext
    ) -> ToolExecutionOutput:
        if context.resolved_target != ExecutionTarget.LOCAL_DESKTOP:
            raise PolicyDeniedError(
                message=(
                    f"Tool '{self.definition.name}' cannot run on target "
                    f"'{context.resolved_target.value}'."
                ),
                code="TARGET_NOT_ALLOWED",
            )
        normalized = await self.validate(arguments)

        bridge_manager = self._bridge_manager or context.extra.get("bridge_manager")
        if not isinstance(bridge_manager, BridgeConnectionManager):
            raise BridgeUnavailableError(
                message="Desktop bridge manager is unavailable; local execution cannot fall back.",
                code="LOCAL_DEVICE_OFFLINE",
            )
        if context.device_id is None or context.workspace_id is None:
            raise PolicyDeniedError(
                message="Local execution requires valid device_id and workspace_id bindings.",
                code="WORKSPACE_ACCESS_DENIED",
            )
        root_path_hash = str(context.extra.get("root_path_hash", "")).strip()
        if len(root_path_hash) != 64:
            raise PolicyDeniedError(
                message="Local execution requires an authorized workspace root_path_hash.",
                code="WORKSPACE_ACCESS_DENIED",
            )

        reply = await bridge_manager.dispatch_execution(
            device_id=context.device_id,
            execution_id=context.execution_id,
            idempotency_key=str(context.extra.get("idempotency_key") or context.execution_id),
            tool_name=self.definition.name,
            tool_version=self.definition.version,
            workspace_id=context.workspace_id,
            root_path_hash=root_path_hash,
            arguments=normalized,
            timeout_seconds=context.timeout_seconds,
            redis=context.extra.get("redis"),
        )
        msg_type = str(reply.get("type", ""))
        payload = dict(reply.get("payload") or {})

        if msg_type == "exec.error":
            return ToolExecutionOutput(
                status="failed",
                output={},
                error_code=str(payload.get("error_code") or "LOCAL_EXECUTION_FAILED"),
                error_message=str(payload.get("message") or "Local desktop execution failed."),
            )

        raw_output = payload.get("output")
        if not isinstance(raw_output, dict):
            return ToolExecutionOutput(
                status="failed",
                output={},
                error_code="LOCAL_OUTPUT_INVALID",
                error_message="Desktop bridge returned malformed execution output.",
            )

        Draft202012Validator(self.definition.output_schema).validate(raw_output)
        return ToolExecutionOutput(
            status="completed",
            output=raw_output,
        )


class FsReadTool(_BaseLocalDesktopTool):
    """Executor for `fs.read@1.0.0`."""

    definition: ToolDefinition = BUILTIN_TOOL_DEFINITION_MAP[("fs.read", "1.0.0")]


class FsWriteTool(_BaseLocalDesktopTool):
    """Executor for `fs.write@1.0.0`."""

    definition: ToolDefinition = BUILTIN_TOOL_DEFINITION_MAP[("fs.write", "1.0.0")]


class GitInspectTool(_BaseLocalDesktopTool):
    """Executor for `git.inspect@1.0.0`."""

    definition: ToolDefinition = BUILTIN_TOOL_DEFINITION_MAP[("git.inspect", "1.0.0")]
