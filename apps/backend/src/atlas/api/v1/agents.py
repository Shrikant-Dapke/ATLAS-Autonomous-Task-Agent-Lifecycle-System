"""Agent Registry & immutable versioning REST API endpoints."""

from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, Query, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from atlas.agents.models import Agent, AgentVersion
from atlas.agents.schemas import (
    AgentResponse,
    AgentValidationResponse,
    AgentVersionResponse,
    CreateAgentRequest,
    CreateAgentVersionRequest,
    CreateDynamicAgentRequest,
    UpdateAgentRequest,
    ValidateAgentRequest,
)
from atlas.agents.service import AgentMetadata, AgentRegistryService
from atlas.api.deps import (
    AuthContext,
    extract_request_metadata,
    get_app_settings,
    get_tool_registry,
)
from atlas.core.config import Settings
from atlas.db.session import get_db_session
from atlas.rbac.dependencies import require_permissions
from atlas.rbac.permissions import PermissionCode
from atlas.tools.registry import ToolRegistry

router = APIRouter(prefix="/agents", tags=["agents"])


def _to_agent_response(
    agent: Agent,
    latest: AgentVersion | None,
    versions: list[AgentVersion],
) -> AgentResponse:
    return AgentResponse(
        id=agent.id,
        owner_id=agent.owner_id,
        slug=agent.slug,
        name=agent.name,
        description=agent.description,
        agent_type=agent.agent_type,
        status=agent.status,
        is_task_scoped=agent.is_task_scoped,
        scoped_task_id=agent.scoped_task_id,
        created_at=agent.created_at,
        updated_at=agent.updated_at,
        latest_version=(
            AgentVersionResponse.model_validate(latest) if latest is not None else None
        ),
        versions=[AgentVersionResponse.model_validate(v) for v in versions],
    )


@router.get("", response_model=list[AgentResponse])
async def list_agents(
    include_inactive: bool = Query(default=False),
    auth: AuthContext = Depends(require_permissions(PermissionCode.AGENTS_READ)),
    db: AsyncSession = Depends(get_db_session),
    registry: ToolRegistry = Depends(get_tool_registry),
) -> list[AgentResponse]:
    await AgentRegistryService.ensure_builtin_agents_seeded(db, tool_registry=registry)
    await db.commit()
    rows = await AgentRegistryService.list_accessible_agents_with_latest_version(
        db, user_id=auth.user.id, include_inactive=include_inactive
    )
    return [_to_agent_response(ag, latest, vers) for ag, latest, vers in rows]


@router.post("", response_model=AgentResponse, status_code=status.HTTP_201_CREATED)
async def create_agent(
    payload: CreateAgentRequest,
    request: Request,
    auth: AuthContext = Depends(require_permissions(PermissionCode.AGENTS_MANAGE_OWN)),
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
    registry: ToolRegistry = Depends(get_tool_registry),
) -> AgentResponse:
    meta = extract_request_metadata(request, settings=settings)
    agent, ver = await AgentRegistryService.create_custom_agent(
        db,
        user_id=auth.user.id,
        payload=payload,
        tool_registry=registry,
        settings=settings,
        caller_permissions=auth.permissions,
        metadata=AgentMetadata(ip_address=meta.ip_address, user_agent=meta.user_agent),
    )
    return _to_agent_response(agent, ver, [ver])


@router.post("/dynamic", response_model=AgentResponse, status_code=status.HTTP_201_CREATED)
async def create_dynamic_agent(
    payload: CreateDynamicAgentRequest,
    request: Request,
    auth: AuthContext = Depends(require_permissions(PermissionCode.AGENTS_MANAGE_OWN)),
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
    registry: ToolRegistry = Depends(get_tool_registry),
) -> AgentResponse:
    meta = extract_request_metadata(request, settings=settings)
    agent, ver = await AgentRegistryService.create_dynamic_agent(
        db,
        user_id=auth.user.id,
        payload=payload,
        tool_registry=registry,
        settings=settings,
        caller_permissions=auth.permissions,
        metadata=AgentMetadata(ip_address=meta.ip_address, user_agent=meta.user_agent),
    )
    return _to_agent_response(agent, ver, [ver])


@router.get("/{agent_id}", response_model=AgentResponse)
async def get_agent_detail(
    agent_id: uuid.UUID,
    auth: AuthContext = Depends(require_permissions(PermissionCode.AGENTS_READ)),
    db: AsyncSession = Depends(get_db_session),
) -> AgentResponse:
    agent, latest, versions = await AgentRegistryService.get_agent_detail(
        db, agent_id=agent_id, user_id=auth.user.id
    )
    return _to_agent_response(agent, latest, versions)


@router.patch("/{agent_id}", response_model=AgentResponse)
async def update_agent(
    agent_id: uuid.UUID,
    payload: UpdateAgentRequest,
    request: Request,
    auth: AuthContext = Depends(require_permissions(PermissionCode.AGENTS_MANAGE_OWN)),
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
) -> AgentResponse:
    meta = extract_request_metadata(request, settings=settings)
    agent = await AgentRegistryService.update_agent_metadata(
        db,
        agent_id=agent_id,
        user_id=auth.user.id,
        caller_permissions=auth.permissions,
        payload=payload,
        metadata=AgentMetadata(ip_address=meta.ip_address, user_agent=meta.user_agent),
    )
    _, latest, versions = await AgentRegistryService.get_agent_detail(
        db, agent_id=agent.id, user_id=auth.user.id
    )
    return _to_agent_response(agent, latest, versions)


@router.post("/{agent_id}/versions", response_model=AgentVersionResponse, status_code=201)
async def create_agent_version(
    agent_id: uuid.UUID,
    payload: CreateAgentVersionRequest,
    request: Request,
    auth: AuthContext = Depends(require_permissions(PermissionCode.AGENTS_MANAGE_OWN)),
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
    registry: ToolRegistry = Depends(get_tool_registry),
) -> AgentVersionResponse:
    meta = extract_request_metadata(request, settings=settings)
    _, ver = await AgentRegistryService.create_new_version(
        db,
        agent_id=agent_id,
        user_id=auth.user.id,
        caller_permissions=auth.permissions,
        payload=payload,
        tool_registry=registry,
        settings=settings,
        metadata=AgentMetadata(ip_address=meta.ip_address, user_agent=meta.user_agent),
    )
    return AgentVersionResponse.model_validate(ver)


@router.post("/{agent_id}/validate", response_model=AgentValidationResponse)
async def validate_agent_definition(
    agent_id: uuid.UUID,
    payload: ValidateAgentRequest,
    auth: AuthContext = Depends(require_permissions(PermissionCode.AGENTS_READ)),
    db: AsyncSession = Depends(get_db_session),
    settings: Settings = Depends(get_app_settings),
    registry: ToolRegistry = Depends(get_tool_registry),
) -> AgentValidationResponse:
    # Verify caller can read target agent first
    await AgentRegistryService.get_agent_detail(db, agent_id=agent_id, user_id=auth.user.id)
    disabled_tools = await AgentRegistryService.load_disabled_tool_keys(db)
    valid, errors, normalized_tools, def_hash = AgentRegistryService.validate_config(
        instructions=payload.instructions,
        capabilities=payload.capabilities,
        allowed_tools=payload.allowed_tools,
        model_policy=payload.model_policy,
        memory_policy=payload.memory_policy,
        execution_limits=payload.execution_limits,
        output_schema=payload.output_schema,
        tool_registry=registry,
        settings=settings,
        caller_permissions=auth.permissions,
        disabled_tools=disabled_tools,
    )
    return AgentValidationResponse(
        valid=valid,
        errors=errors,
        normalized_tools=normalized_tools,
        definition_hash=def_hash,
    )
