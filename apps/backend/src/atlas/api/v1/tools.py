"""Tool Registry discovery and administrative toggle REST API endpoints."""

from __future__ import annotations

import sqlalchemy as sa
from fastapi import APIRouter, Depends, Query, Request
from sqlalchemy.ext.asyncio import AsyncSession

from atlas.api.deps import (
    AuthContext,
    extract_request_metadata,
    get_app_settings,
    get_tool_registry,
)
from atlas.audit.service import AuditService
from atlas.core.config import Settings
from atlas.core.errors import NotFoundError
from atlas.db.session import get_db_session
from atlas.rbac.dependencies import require_permissions
from atlas.rbac.permissions import PermissionCode
from atlas.tools.models import ToolDefinitionRecord
from atlas.tools.registry import ToolRegistry
from atlas.tools.schemas import (
    ToolDefinitionResponse,
    ToolListResponse,
    UpdateToolEnabledRequest,
)

router = APIRouter(prefix="/tools", tags=["tools"])


@router.get("", response_model=ToolListResponse)
async def list_tools(
    category: str | None = Query(default=None, max_length=64),
    enabled_only: bool = Query(default=True),
    _auth: AuthContext = Depends(require_permissions(PermissionCode.TOOLS_READ)),
    db: AsyncSession = Depends(get_db_session),
    registry: ToolRegistry = Depends(get_tool_registry),
) -> ToolListResponse:
    existing_count = int(
        await db.scalar(sa.select(sa.func.count(ToolDefinitionRecord.id))) or 0
    )
    if existing_count == 0:
        await registry.sync_to_db(db)
        await db.commit()

    items = await ToolRegistry.list_from_db(
        db, category=category, enabled_only=enabled_only
    )
    return ToolListResponse(items=items, total=len(items))


@router.get("/{name}", response_model=ToolDefinitionResponse)
async def get_tool_definition(
    name: str,
    version: str | None = Query(default=None, max_length=32),
    _auth: AuthContext = Depends(require_permissions(PermissionCode.TOOLS_READ)),
    db: AsyncSession = Depends(get_db_session),
    registry: ToolRegistry = Depends(get_tool_registry),
) -> ToolDefinitionResponse:
    defn = registry.get_definition(name, version)
    row = await db.scalar(
        sa.select(ToolDefinitionRecord).where(
            ToolDefinitionRecord.name == defn.name,
            ToolDefinitionRecord.version == defn.version,
        )
    )
    if row is None:
        await registry.sync_to_db(db)
        await db.commit()
        row = await db.scalar(
            sa.select(ToolDefinitionRecord).where(
                ToolDefinitionRecord.name == defn.name,
                ToolDefinitionRecord.version == defn.version,
            )
        )
    if row is None:
        raise NotFoundError(
            message=f"Tool '{name}' definition not found.",
            code="TOOL_NOT_FOUND",
        )
    return ToolDefinitionResponse.model_validate(row)


@router.patch("/{name}/{version}", response_model=ToolDefinitionResponse)
async def update_tool_enabled(
    name: str,
    version: str,
    payload: UpdateToolEnabledRequest,
    request: Request,
    auth: AuthContext = Depends(require_permissions(PermissionCode.TOOLS_MANAGE)),
    db: AsyncSession = Depends(get_db_session),
    registry: ToolRegistry = Depends(get_tool_registry),
    settings: Settings = Depends(get_app_settings),
) -> ToolDefinitionResponse:
    existing_count = int(
        await db.scalar(sa.select(sa.func.count(ToolDefinitionRecord.id))) or 0
    )
    if existing_count == 0:
        await registry.sync_to_db(db)

    updated = await ToolRegistry.set_tool_enabled(
        db, name=name, version=version, is_enabled=payload.is_enabled
    )
    meta = extract_request_metadata(request, settings=settings)
    await AuditService.record(
        db,
        "tool.availability_updated",
        user_id=auth.user.id,
        resource_type="tool_definition",
        resource_id=updated.id,
        ip_address=meta.ip_address,
        user_agent=meta.user_agent,
        metadata={
            "tool_name": updated.name,
            "tool_version": updated.version,
            "is_enabled": updated.is_enabled,
        },
    )
    await db.commit()
    return ToolDefinitionResponse.model_validate(updated)
