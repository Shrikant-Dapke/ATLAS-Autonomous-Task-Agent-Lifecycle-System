"""Versioned Tool Registry with strict JSON Schema validation and DB synchronization."""

from typing import Any

import sqlalchemy as sa
from jsonschema import Draft202012Validator
from jsonschema.exceptions import ValidationError as JsonSchemaValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from atlas.bridge.manager import BridgeConnectionManager
from atlas.core.errors import NotFoundError, ValidationError
from atlas.execution.local_tools import FsReadTool, FsWriteTool, GitInspectTool
from atlas.sandbox.driver import SandboxDriver
from atlas.tools.base import BaseTool, ToolDefinition
from atlas.tools.catalog.browser_tool import BrowserFetchTool
from atlas.tools.catalog.definitions import BUILTIN_TOOL_DEFINITIONS
from atlas.tools.catalog.sandbox_tools import (
    CsvAnalyzeTool,
    DocGenerateTool,
    PythonExecuteTool,
    TerminalExecuteTool,
)
from atlas.tools.catalog.url_reader import UrlReaderTool
from atlas.tools.catalog.web_search import WebSearchTool
from atlas.tools.enums import ExecutionTarget
from atlas.tools.models import ToolDefinitionRecord
from atlas.tools.schemas import ToolDefinitionResponse


def _semver_key(version: str) -> tuple[int, ...]:
    parts: list[int] = []
    for token in version.split("."):
        try:
            parts.append(int(token))
        except ValueError:
            parts.append(0)
    return tuple(parts)


class ToolRegistry:
    """Authoritative versioned registry for ATLAS tool definitions and executors."""

    def __init__(
        self,
        *,
        register_builtins: bool = True,
        sandbox_driver: SandboxDriver | None = None,
        bridge_manager: BridgeConnectionManager | None = None,
    ) -> None:
        self._definitions: dict[tuple[str, str], ToolDefinition] = {}
        self._executors: dict[tuple[str, str], BaseTool] = {}
        self._input_validators: dict[tuple[str, str], Draft202012Validator] = {}
        self._output_validators: dict[tuple[str, str], Draft202012Validator] = {}

        if register_builtins:
            for definition in BUILTIN_TOOL_DEFINITIONS:
                self.register_definition(definition)
            self.register_executor(WebSearchTool())
            self.register_executor(UrlReaderTool())
            self.register_executor(BrowserFetchTool())
            self.register_executor(PythonExecuteTool(driver=sandbox_driver))
            self.register_executor(TerminalExecuteTool(driver=sandbox_driver))
            self.register_executor(CsvAnalyzeTool(driver=sandbox_driver))
            self.register_executor(DocGenerateTool(driver=sandbox_driver))
            self.register_executor(FsReadTool(bridge_manager=bridge_manager))
            self.register_executor(FsWriteTool(bridge_manager=bridge_manager))
            self.register_executor(GitInspectTool(bridge_manager=bridge_manager))

    def register_definition(self, definition: ToolDefinition) -> None:
        key = (definition.name, definition.version)
        self._definitions[key] = definition
        self._input_validators[key] = Draft202012Validator(definition.input_schema)
        self._output_validators[key] = Draft202012Validator(definition.output_schema)

    def register_executor(self, tool: BaseTool) -> None:
        definition = tool.definition
        key = (definition.name, definition.version)
        if key not in self._definitions:
            self.register_definition(definition)
        self._executors[key] = tool

    def get_definition(self, name: str, version: str | None = None) -> ToolDefinition:
        if version is not None:
            key = (name, version)
            if key not in self._definitions:
                raise NotFoundError(
                    message=f"Tool '{name}@{version}' is not registered.",
                    code="TOOL_NOT_FOUND",
                )
            return self._definitions[key]

        matching = [
            defn for (t_name, _), defn in self._definitions.items() if t_name == name
        ]
        if not matching:
            raise NotFoundError(
                message=f"Tool '{name}' is not registered.",
                code="TOOL_NOT_FOUND",
            )
        return max(matching, key=lambda d: _semver_key(d.version))

    def get_executor(self, name: str, version: str) -> BaseTool | None:
        return self._executors.get((name, version))

    def list_definitions(
        self,
        *,
        category: str | None = None,
        target: ExecutionTarget | None = None,
    ) -> list[ToolDefinition]:
        items = list(self._definitions.values())
        if category is not None:
            items = [d for d in items if d.category == category]
        if target is not None:
            items = [d for d in items if target in d.allowed_targets]
        return sorted(items, key=lambda d: (d.name, _semver_key(d.version)))

    def validate_arguments(
        self, name: str, version: str, arguments: dict[str, Any]
    ) -> dict[str, Any]:
        """Validate tool input payload against the registered Draft 2020-12 schema."""
        if not isinstance(arguments, dict):
            raise ValidationError(
                message="Tool arguments must be a JSON object.",
                code="TOOL_INPUT_INVALID",
            )
        key = (name, version)
        validator = self._input_validators.get(key)
        if validator is None:
            raise NotFoundError(
                message=f"Tool '{name}@{version}' is not registered.",
                code="TOOL_NOT_FOUND",
            )
        try:
            validator.validate(arguments)
        except JsonSchemaValidationError as exc:
            raise ValidationError(
                message=f"Tool input validation failed: {exc.message}",
                code="TOOL_INPUT_INVALID",
                details={"path": list(exc.path)},
            ) from exc
        return arguments

    def validate_output(
        self, name: str, version: str, output: dict[str, Any]
    ) -> dict[str, Any]:
        """Validate normalized tool output against the declared Draft 2020-12 output schema."""
        key = (name, version)
        validator = self._output_validators.get(key)
        if validator is None:
            raise NotFoundError(
                message=f"Tool '{name}@{version}' is not registered.",
                code="TOOL_NOT_FOUND",
            )
        try:
            validator.validate(output)
        except JsonSchemaValidationError as exc:
            raise ValidationError(
                message=f"Tool output validation failed: {exc.message}",
                code="TOOL_OUTPUT_INVALID",
                details={"path": list(exc.path)},
            ) from exc
        return output

    async def sync_to_db(self, db: AsyncSession) -> list[ToolDefinitionRecord]:
        """Upsert all registered definitions into `tool_definitions`, preserving `is_enabled`."""
        existing_rows = {
            (row.name, row.version): row
            for row in (await db.scalars(sa.select(ToolDefinitionRecord))).all()
        }
        records: list[ToolDefinitionRecord] = []
        for defn in self.list_definitions():
            key = (defn.name, defn.version)
            row = existing_rows.get(key)
            if row is None:
                row = ToolDefinitionRecord(
                    name=defn.name,
                    version=defn.version,
                    display_name=defn.display_name,
                    description=defn.description,
                    category=defn.category,
                    input_schema=defn.input_schema,
                    output_schema=defn.output_schema,
                    schema_hash=defn.schema_hash,
                    default_risk_class=defn.default_risk_class.value,
                    allowed_targets=[t.value for t in defn.allowed_targets],
                    default_target=defn.default_target.value,
                    required_permissions=list(defn.required_permissions),
                    timeout_seconds=defn.timeout_seconds,
                    max_timeout_seconds=defn.max_timeout_seconds,
                    max_output_bytes=defn.max_output_bytes,
                    requires_workspace=defn.requires_workspace,
                    supports_cancellation=defn.supports_cancellation,
                    network_access=defn.network_access,
                    is_prohibited_autonomous=defn.is_prohibited_autonomous,
                    is_enabled=True,
                )
                db.add(row)
            else:
                row.display_name = defn.display_name
                row.description = defn.description
                row.category = defn.category
                row.input_schema = defn.input_schema
                row.output_schema = defn.output_schema
                row.schema_hash = defn.schema_hash
                row.default_risk_class = defn.default_risk_class.value
                row.allowed_targets = [t.value for t in defn.allowed_targets]
                row.default_target = defn.default_target.value
                row.required_permissions = list(defn.required_permissions)
                row.timeout_seconds = defn.timeout_seconds
                row.max_timeout_seconds = defn.max_timeout_seconds
                row.max_output_bytes = defn.max_output_bytes
                row.requires_workspace = defn.requires_workspace
                row.supports_cancellation = defn.supports_cancellation
                row.network_access = defn.network_access
                row.is_prohibited_autonomous = defn.is_prohibited_autonomous
            records.append(row)
        await db.flush()
        return records

    @staticmethod
    async def list_from_db(
        db: AsyncSession,
        *,
        category: str | None = None,
        enabled_only: bool = False,
    ) -> list[ToolDefinitionResponse]:
        stmt = sa.select(ToolDefinitionRecord).order_by(
            ToolDefinitionRecord.name.asc(), ToolDefinitionRecord.version.desc()
        )
        if category is not None:
            stmt = stmt.where(ToolDefinitionRecord.category == category)
        if enabled_only:
            stmt = stmt.where(ToolDefinitionRecord.is_enabled.is_(True))
        rows = (await db.scalars(stmt)).all()
        return [ToolDefinitionResponse.model_validate(row) for row in rows]

    @staticmethod
    async def set_tool_enabled(
        db: AsyncSession, *, name: str, version: str, is_enabled: bool
    ) -> ToolDefinitionRecord:
        row = await db.scalar(
            sa.select(ToolDefinitionRecord).where(
                ToolDefinitionRecord.name == name,
                ToolDefinitionRecord.version == version,
            )
        )
        if row is None:
            raise NotFoundError(
                message=f"Tool '{name}@{version}' not found.",
                code="TOOL_NOT_FOUND",
            )
        row.is_enabled = is_enabled
        await db.flush()
        return row
