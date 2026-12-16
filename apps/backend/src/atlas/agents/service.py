"""Agent Registry service with immutable versioning, ownership checks, and tool validation."""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from typing import Any

import sqlalchemy as sa
from jsonschema import Draft202012Validator
from jsonschema.exceptions import SchemaError
from sqlalchemy.ext.asyncio import AsyncSession

from atlas.agents.builtins import (
    BUILTIN_AGENT_SPECS,
    builtin_agent_uuid,
    builtin_agent_version_uuid,
)
from atlas.agents.models import Agent, AgentTool, AgentVersion
from atlas.agents.schemas import (
    CreateAgentRequest,
    CreateAgentVersionRequest,
    CreateDynamicAgentRequest,
    UpdateAgentRequest,
)
from atlas.audit.service import AuditService
from atlas.core.config import Settings
from atlas.core.errors import AuthorizationError, ConflictError, NotFoundError, ValidationError
from atlas.execution.crypto import canonicalize_json, compute_sha256_hex
from atlas.rbac.permissions import PermissionCode
from atlas.tools.models import ToolDefinitionRecord
from atlas.tools.registry import ToolRegistry


@dataclass(frozen=True)
class AgentMetadata:
    ip_address: str | None = None
    user_agent: str | None = None


def _compute_definition_hash(
    *,
    instructions: str,
    capabilities: list[str],
    allowed_tools: list[str],
    model_policy: dict[str, Any],
    memory_policy: dict[str, Any],
    execution_limits: dict[str, Any],
    output_schema: dict[str, Any],
) -> str:
    payload = {
        "instructions": instructions,
        "capabilities": capabilities,
        "allowed_tools": allowed_tools,
        "model_policy": model_policy,
        "memory_policy": memory_policy,
        "execution_limits": execution_limits,
        "output_schema": output_schema,
    }
    return compute_sha256_hex(canonicalize_json(payload))


def _validate_definition_fields(
    *,
    instructions: str,
    capabilities: list[str],
    allowed_tools: list[str],
    model_policy: dict[str, Any],
    memory_policy: dict[str, Any],
    execution_limits: dict[str, Any],
    output_schema: dict[str, Any],
    tool_registry: ToolRegistry,
    settings: Settings,
    caller_permissions: frozenset[str] | None = None,
    disabled_tools: set[tuple[str, str]] | None = None,
) -> tuple[bool, list[str], list[str], str | None]:
    errors: list[str] = []
    if not instructions.strip():
        errors.append("Agent instructions must be non-empty.")

    clean_caps = [c.strip() for c in capabilities if c.strip()]
    if not clean_caps:
        errors.append("Agent must declare at least one capability.")

    normalized_tools: list[str] = []
    seen_tools: set[str] = set()
    for raw_tool in allowed_tools:
        tool_name = raw_tool.strip()
        if not tool_name or tool_name in seen_tools:
            continue
        seen_tools.add(tool_name)
        try:
            defn = tool_registry.get_definition(tool_name)
        except (KeyError, NotFoundError):
            errors.append(f"Unknown tool in allowed_tools: '{tool_name}'.")
            continue
        if disabled_tools and (defn.name, defn.version) in disabled_tools:
            errors.append(f"Disabled tool in allowed_tools: '{tool_name}'.")
            continue
        if caller_permissions is not None:
            missing = [p for p in defn.required_permissions if p not in caller_permissions]
            if missing:
                errors.append(
                    f"Caller lacks required permissions {missing} for tool '{tool_name}'."
                )
                continue
        normalized_tools.append(tool_name)

    if not normalized_tools and not errors:
        errors.append("Agent must declare at least one valid allowed tool.")

    max_timeout = execution_limits.get("max_timeout_seconds", 60)
    if (
        not isinstance(max_timeout, int)
        or max_timeout < 1
        or max_timeout > settings.execution_max_timeout_seconds
    ):
        errors.append(
            f"execution_limits.max_timeout_seconds must be between 1 and "
            f"{settings.execution_max_timeout_seconds}."
        )

    max_steps = execution_limits.get("max_steps", 10)
    if not isinstance(max_steps, int) or max_steps < 1 or max_steps > settings.planning_max_steps:
        errors.append(
            f"execution_limits.max_steps must be between 1 and {settings.planning_max_steps}."
        )

    if not isinstance(output_schema, dict) or "type" not in output_schema:
        errors.append("output_schema must be a JSON object schema with a 'type' property.")
    else:
        try:
            Draft202012Validator.check_schema(output_schema)
        except SchemaError as exc:
            errors.append(f"Invalid output_schema: {exc.message}")

    if errors:
        return False, errors, normalized_tools, None

    definition_hash = _compute_definition_hash(
        instructions=instructions.strip(),
        capabilities=clean_caps,
        allowed_tools=normalized_tools,
        model_policy=model_policy,
        memory_policy=memory_policy,
        execution_limits=execution_limits,
        output_schema=output_schema,
    )
    return True, [], normalized_tools, definition_hash


class AgentRegistryService:
    """Manages built-in, custom user-owned, and dynamic agents with immutable versions."""

    @staticmethod
    async def load_disabled_tool_keys(db: AsyncSession) -> set[tuple[str, str]]:
        """Return (name, version) pairs explicitly marked disabled in tool_definitions."""
        rows = (
            await db.execute(
                sa.select(ToolDefinitionRecord.name, ToolDefinitionRecord.version).where(
                    ToolDefinitionRecord.is_enabled.is_(False)
                )
            )
        ).all()
        return {(row[0], row[1]) for row in rows}

    @staticmethod
    async def ensure_builtin_agents_seeded(
        db: AsyncSession, *, tool_registry: ToolRegistry
    ) -> list[Agent]:
        """Idempotently seed Blueprint Section 6.3 built-in agents and v1 definitions."""
        agents: list[Agent] = []
        for spec in BUILTIN_AGENT_SPECS:
            agent_id = builtin_agent_uuid(spec.slug)
            agent = await db.scalar(sa.select(Agent).where(Agent.id == agent_id))
            if agent is None:
                agent = Agent(
                    id=agent_id,
                    owner_id=None,
                    slug=spec.slug,
                    name=spec.name,
                    description=spec.description,
                    agent_type="builtin",
                    status="active",
                )
                db.add(agent)
                await db.flush()

            version_id = builtin_agent_version_uuid(spec.slug, 1)
            ver = await db.scalar(sa.select(AgentVersion).where(AgentVersion.id == version_id))
            if ver is None:
                registered = {d.name for d in tool_registry.list_definitions()}
                valid_tools = [t for t in spec.allowed_tools if t in registered]
                def_hash = _compute_definition_hash(
                    instructions=spec.instructions,
                    capabilities=list(spec.capabilities),
                    allowed_tools=list(valid_tools),
                    model_policy=dict(spec.model_policy),
                    memory_policy=dict(spec.memory_policy),
                    execution_limits=dict(spec.execution_limits),
                    output_schema=dict(spec.output_schema),
                )
                ver = AgentVersion(
                    id=version_id,
                    agent_id=agent.id,
                    version=1,
                    instructions=spec.instructions,
                    capabilities=list(spec.capabilities),
                    allowed_tools=list(valid_tools),
                    model_policy=dict(spec.model_policy),
                    memory_policy=dict(spec.memory_policy),
                    execution_limits=dict(spec.execution_limits),
                    output_schema=dict(spec.output_schema),
                    definition_hash=def_hash,
                    is_active=True,
                )
                db.add(ver)
                await db.flush()
                for tool_name in valid_tools:
                    db.add(AgentTool(agent_version_id=ver.id, tool_name=tool_name))
                await db.flush()
            agents.append(agent)
        return agents

    @staticmethod
    def validate_config(
        *,
        instructions: str,
        capabilities: list[str],
        allowed_tools: list[str],
        model_policy: dict[str, Any],
        memory_policy: dict[str, Any],
        execution_limits: dict[str, Any],
        output_schema: dict[str, Any],
        tool_registry: ToolRegistry,
        settings: Settings,
        caller_permissions: frozenset[str] | None = None,
        disabled_tools: set[tuple[str, str]] | None = None,
    ) -> tuple[bool, list[str], list[str], str | None]:
        return _validate_definition_fields(
            instructions=instructions,
            capabilities=capabilities,
            allowed_tools=allowed_tools,
            model_policy=model_policy,
            memory_policy=memory_policy,
            execution_limits=execution_limits,
            output_schema=output_schema,
            tool_registry=tool_registry,
            settings=settings,
            caller_permissions=caller_permissions,
            disabled_tools=disabled_tools,
        )

    @staticmethod
    async def list_accessible_agents_with_latest_version(
        db: AsyncSession,
        *,
        user_id: uuid.UUID,
        include_inactive: bool = False,
        task_id: uuid.UUID | None = None,
    ) -> list[tuple[Agent, AgentVersion | None, list[AgentVersion]]]:
        filters = [sa.or_(Agent.owner_id.is_(None), Agent.owner_id == user_id)]
        if not include_inactive:
            filters.append(Agent.status == "active")
        if task_id is None:
            filters.append(Agent.is_task_scoped.is_(False))
        else:
            filters.append(
                sa.or_(
                    Agent.is_task_scoped.is_(False),
                    sa.and_(Agent.scoped_task_id.is_not(None), Agent.scoped_task_id == task_id),
                )
            )
        agents = list(
            (
                await db.scalars(
                    sa.select(Agent)
                    .where(*filters)
                    .order_by(Agent.agent_type.asc(), Agent.slug.asc())
                )
            ).all()
        )
        if not agents:
            return []
        agent_ids = [a.id for a in agents]
        versions = list(
            (
                await db.scalars(
                    sa.select(AgentVersion)
                    .where(AgentVersion.agent_id.in_(agent_ids))
                    .order_by(AgentVersion.agent_id, AgentVersion.version.desc())
                )
            ).all()
        )
        by_agent: dict[uuid.UUID, list[AgentVersion]] = {}
        for ver in versions:
            by_agent.setdefault(ver.agent_id, []).append(ver)
        out: list[tuple[Agent, AgentVersion | None, list[AgentVersion]]] = []
        for agent in agents:
            vers = by_agent.get(agent.id, [])
            active_latest = next((v for v in vers if v.is_active), vers[0] if vers else None)
            out.append((agent, active_latest, vers))
        return out

    @staticmethod
    async def get_agent_detail(
        db: AsyncSession,
        *,
        agent_id: uuid.UUID,
        user_id: uuid.UUID,
    ) -> tuple[Agent, AgentVersion | None, list[AgentVersion]]:
        agent = await db.scalar(sa.select(Agent).where(Agent.id == agent_id))
        if agent is None:
            raise NotFoundError(message="Agent definition not found.", code="AGENT_NOT_FOUND")
        if agent.owner_id is not None and agent.owner_id != user_id:
            raise AuthorizationError(
                message="You do not own this private agent definition.",
                code="RESOURCE_ACCESS_DENIED",
            )
        versions = list(
            (
                await db.scalars(
                    sa.select(AgentVersion)
                    .where(AgentVersion.agent_id == agent.id)
                    .order_by(AgentVersion.version.desc())
                )
            ).all()
        )
        latest = next((v for v in versions if v.is_active), versions[0] if versions else None)
        return agent, latest, versions

    @staticmethod
    async def resolve_accessible_agent_version(
        db: AsyncSession,
        *,
        user_id: uuid.UUID,
        agent_slug: str,
        agent_version_number: int | None = None,
        task_id: uuid.UUID | None = None,
    ) -> tuple[Agent, AgentVersion] | None:
        """Resolve active built-in or owned agent honoring dynamic task scope."""
        scope_filter = (
            sa.or_(
                Agent.is_task_scoped.is_(False),
                sa.and_(Agent.scoped_task_id.is_not(None), Agent.scoped_task_id == task_id),
            )
            if task_id is not None
            else Agent.is_task_scoped.is_(False)
        )
        candidates = list(
            (
                await db.scalars(
                    sa.select(Agent).where(
                        Agent.slug == agent_slug,
                        Agent.status == "active",
                        sa.or_(Agent.owner_id == user_id, Agent.owner_id.is_(None)),
                        scope_filter,
                    )
                )
            ).all()
        )
        if not candidates:
            return None
        # Prefer user's own agent if slug collides with a built-in, else built-in.
        agent = next((c for c in candidates if c.owner_id == user_id), candidates[0])
        stmt = sa.select(AgentVersion).where(
            AgentVersion.agent_id == agent.id,
            AgentVersion.is_active.is_(True),
        )
        if agent_version_number is not None:
            stmt = stmt.where(AgentVersion.version == agent_version_number)
        else:
            stmt = stmt.order_by(AgentVersion.version.desc())
        ver = await db.scalar(stmt.limit(1))
        if ver is None:
            return None
        return agent, ver

    @staticmethod
    async def create_custom_agent(
        db: AsyncSession,
        *,
        user_id: uuid.UUID,
        payload: CreateAgentRequest,
        tool_registry: ToolRegistry,
        settings: Settings,
        caller_permissions: frozenset[str],
        metadata: AgentMetadata | None = None,
    ) -> tuple[Agent, AgentVersion]:
        meta = metadata or AgentMetadata()
        existing = await db.scalar(
            sa.select(Agent).where(Agent.owner_id == user_id, Agent.slug == payload.slug)
        )
        if existing is not None:
            raise ConflictError(
                message=f"Agent with slug '{payload.slug}' already exists for this user.",
                code="AGENT_SLUG_EXISTS",
            )

        disabled_tools = await AgentRegistryService.load_disabled_tool_keys(db)
        valid, errors, normalized_tools, def_hash = _validate_definition_fields(
            instructions=payload.instructions,
            capabilities=payload.capabilities,
            allowed_tools=payload.allowed_tools,
            model_policy=payload.model_policy,
            memory_policy=payload.memory_policy,
            execution_limits=payload.execution_limits,
            output_schema=payload.output_schema,
            tool_registry=tool_registry,
            settings=settings,
            caller_permissions=caller_permissions,
            disabled_tools=disabled_tools,
        )
        if not valid or def_hash is None:
            raise ValidationError(
                message="; ".join(errors),
                code="AGENT_DEFINITION_INVALID",
                details={"errors": errors},
            )

        agent = Agent(
            owner_id=user_id,
            slug=payload.slug,
            name=payload.name.strip(),
            description=payload.description.strip(),
            agent_type="custom",
            status="active",
        )
        db.add(agent)
        await db.flush()

        ver = AgentVersion(
            agent_id=agent.id,
            version=1,
            instructions=payload.instructions.strip(),
            capabilities=[c.strip() for c in payload.capabilities if c.strip()],
            allowed_tools=normalized_tools,
            model_policy=dict(payload.model_policy),
            memory_policy=dict(payload.memory_policy),
            execution_limits=dict(payload.execution_limits),
            output_schema=dict(payload.output_schema),
            definition_hash=def_hash,
            is_active=True,
        )
        db.add(ver)
        await db.flush()
        for tool_name in normalized_tools:
            db.add(AgentTool(agent_version_id=ver.id, tool_name=tool_name))

        await AuditService.record(
            db,
            "agent.created",
            user_id=user_id,
            resource_type="agent",
            resource_id=agent.id,
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
            metadata={"slug": agent.slug, "agent_type": agent.agent_type, "version": 1},
        )
        await db.commit()
        return agent, ver

    @staticmethod
    async def create_dynamic_agent(
        db: AsyncSession,
        *,
        user_id: uuid.UUID,
        payload: CreateDynamicAgentRequest,
        tool_registry: ToolRegistry,
        settings: Settings,
        caller_permissions: frozenset[str],
        metadata: AgentMetadata | None = None,
    ) -> tuple[Agent, AgentVersion]:
        """Create a capability-restricted temporary task-scoped dynamic agent (Section 6.5)."""
        meta = metadata or AgentMetadata()
        if payload.task_id is not None:
            from atlas.tasks.models import Task

            task_row = await db.scalar(sa.select(Task).where(Task.id == payload.task_id))
            if task_row is None:
                raise NotFoundError(message="Target task not found.", code="TASK_NOT_FOUND")
            if task_row.user_id != user_id:
                raise AuthorizationError(
                    message="Cannot bind dynamic agent to another user's task.",
                    code="RESOURCE_ACCESS_DENIED",
                )

        disabled_tools = await AgentRegistryService.load_disabled_tool_keys(db)
        valid, errors, normalized_tools, def_hash = _validate_definition_fields(
            instructions=payload.instructions,
            capabilities=payload.capabilities,
            allowed_tools=payload.allowed_tools,
            model_policy=payload.model_policy,
            memory_policy=payload.memory_policy,
            execution_limits=payload.execution_limits,
            output_schema=payload.output_schema,
            tool_registry=tool_registry,
            settings=settings,
            caller_permissions=caller_permissions,
            disabled_tools=disabled_tools,
        )
        if not valid or def_hash is None:
            raise ValidationError(
                message="; ".join(errors),
                code="AGENT_DEFINITION_INVALID",
                details={"errors": errors},
            )

        slug = payload.slug or f"dyn-{uuid.uuid4().hex[:10]}"
        existing = await db.scalar(
            sa.select(Agent).where(Agent.owner_id == user_id, Agent.slug == slug)
        )
        if existing is not None:
            raise ConflictError(
                message=f"Agent with slug '{slug}' already exists for this user.",
                code="AGENT_SLUG_EXISTS",
            )

        agent = Agent(
            owner_id=user_id,
            slug=slug,
            name=payload.name.strip(),
            description=payload.description.strip(),
            agent_type="dynamic",
            status="active",
            is_task_scoped=(payload.task_id is not None),
            scoped_task_id=payload.task_id,
        )
        db.add(agent)
        await db.flush()

        ver = AgentVersion(
            agent_id=agent.id,
            version=1,
            instructions=payload.instructions.strip(),
            capabilities=[c.strip() for c in payload.capabilities if c.strip()],
            allowed_tools=normalized_tools,
            model_policy=dict(payload.model_policy),
            memory_policy=dict(payload.memory_policy),
            execution_limits=dict(payload.execution_limits),
            output_schema=dict(payload.output_schema),
            definition_hash=def_hash,
            is_active=True,
        )
        db.add(ver)
        await db.flush()
        for tool_name in normalized_tools:
            db.add(AgentTool(agent_version_id=ver.id, tool_name=tool_name))

        await AuditService.record(
            db,
            "agent.dynamic_created",
            user_id=user_id,
            resource_type="agent",
            resource_id=agent.id,
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
            metadata={
                "slug": agent.slug,
                "scoped_task_id": str(payload.task_id) if payload.task_id else None,
            },
        )
        await db.commit()
        return agent, ver

    @staticmethod
    async def update_agent_metadata(
        db: AsyncSession,
        *,
        agent_id: uuid.UUID,
        user_id: uuid.UUID,
        caller_permissions: frozenset[str],
        payload: UpdateAgentRequest,
        metadata: AgentMetadata | None = None,
    ) -> Agent:
        meta = metadata or AgentMetadata()
        agent = await db.scalar(sa.select(Agent).where(Agent.id == agent_id).with_for_update())
        if agent is None:
            raise NotFoundError(message="Agent definition not found.", code="AGENT_NOT_FOUND")
        if agent.agent_type == "builtin":
            if PermissionCode.AGENTS_MANAGE_SYSTEM.value not in caller_permissions:
                raise AuthorizationError(
                    message="Built-in agents require system management permission.",
                    code="INSUFFICIENT_PERMISSIONS",
                )
        elif agent.owner_id != user_id:
            raise AuthorizationError(
                message="You do not own this agent definition.",
                code="RESOURCE_ACCESS_DENIED",
            )

        if payload.name is not None:
            agent.name = payload.name.strip()
        if payload.description is not None:
            agent.description = payload.description.strip()
        if payload.status is not None:
            agent.status = payload.status

        await AuditService.record(
            db,
            "agent.updated",
            user_id=user_id,
            resource_type="agent",
            resource_id=agent.id,
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
            metadata={"status": agent.status},
        )
        await db.commit()
        return agent

    @staticmethod
    async def create_new_version(
        db: AsyncSession,
        *,
        agent_id: uuid.UUID,
        user_id: uuid.UUID,
        caller_permissions: frozenset[str],
        payload: CreateAgentVersionRequest,
        tool_registry: ToolRegistry,
        settings: Settings,
        metadata: AgentMetadata | None = None,
    ) -> tuple[Agent, AgentVersion]:
        """Create an immutable new integer version without mutating previous versions."""
        meta = metadata or AgentMetadata()
        agent = await db.scalar(sa.select(Agent).where(Agent.id == agent_id).with_for_update())
        if agent is None:
            raise NotFoundError(message="Agent definition not found.", code="AGENT_NOT_FOUND")
        if agent.agent_type == "builtin":
            if PermissionCode.AGENTS_MANAGE_SYSTEM.value not in caller_permissions:
                raise AuthorizationError(
                    message="Built-in agent versioning requires system management permission.",
                    code="INSUFFICIENT_PERMISSIONS",
                )
        elif agent.owner_id != user_id:
            raise AuthorizationError(
                message="You do not own this agent definition.",
                code="RESOURCE_ACCESS_DENIED",
            )
        if agent.agent_type == "dynamic":
            raise ConflictError(
                message="Temporary dynamic agents cannot create additional mutable revisions.",
                code="DYNAMIC_AGENT_IMMUTABLE",
            )

        disabled_tools = await AgentRegistryService.load_disabled_tool_keys(db)
        valid, errors, normalized_tools, def_hash = _validate_definition_fields(
            instructions=payload.instructions,
            capabilities=payload.capabilities,
            allowed_tools=payload.allowed_tools,
            model_policy=payload.model_policy,
            memory_policy=payload.memory_policy,
            execution_limits=payload.execution_limits,
            output_schema=payload.output_schema,
            tool_registry=tool_registry,
            settings=settings,
            caller_permissions=caller_permissions,
            disabled_tools=disabled_tools,
        )
        if not valid or def_hash is None:
            raise ValidationError(
                message="; ".join(errors),
                code="AGENT_DEFINITION_INVALID",
                details={"errors": errors},
            )

        max_ver = int(
            await db.scalar(
                sa.select(sa.func.coalesce(sa.func.max(AgentVersion.version), 0)).where(
                    AgentVersion.agent_id == agent.id
                )
            )
            or 0
        )
        next_version = max_ver + 1
        new_ver = AgentVersion(
            agent_id=agent.id,
            version=next_version,
            instructions=payload.instructions.strip(),
            capabilities=[c.strip() for c in payload.capabilities if c.strip()],
            allowed_tools=normalized_tools,
            model_policy=dict(payload.model_policy),
            memory_policy=dict(payload.memory_policy),
            execution_limits=dict(payload.execution_limits),
            output_schema=dict(payload.output_schema),
            definition_hash=def_hash,
            is_active=True,
        )
        db.add(new_ver)
        await db.flush()
        for tool_name in normalized_tools:
            db.add(AgentTool(agent_version_id=new_ver.id, tool_name=tool_name))

        await AuditService.record(
            db,
            "agent.version_created",
            user_id=user_id,
            resource_type="agent_version",
            resource_id=new_ver.id,
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
            metadata={"agent_id": str(agent.id), "version": next_version},
        )
        await db.commit()
        return agent, new_ver
