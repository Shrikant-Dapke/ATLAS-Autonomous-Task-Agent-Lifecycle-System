"""Unit tests for AgentRegistryService, built-ins, immutable versioning, & dynamic agents."""

from __future__ import annotations

import uuid

import pytest
import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from atlas.agents.schemas import (
    CreateAgentRequest,
    CreateAgentVersionRequest,
    CreateDynamicAgentRequest,
    UpdateAgentRequest,
)
from atlas.agents.service import AgentRegistryService
from atlas.auth.models import User
from atlas.core.config import Settings
from atlas.core.errors import AuthorizationError, ConflictError, ValidationError
from atlas.rbac.service import RBACService
from atlas.tools.registry import ToolRegistry


async def _create_user(db: AsyncSession, email: str) -> tuple[User, frozenset[str]]:
    user = User(id=uuid.uuid4(), email=email)
    db.add(user)
    await db.flush()
    await RBACService.ensure_seeded(db)
    await RBACService.assign_default_user_role(db, user.id)
    await db.commit()
    _, perms = await RBACService.get_user_roles_and_permissions(db, user.id)
    return user, perms


@pytest.mark.asyncio
async def test_builtin_agents_seeded_idempotently_and_accessible(
    db_session: AsyncSession, test_settings: Settings
) -> None:
    tool_registry = ToolRegistry()
    await tool_registry.sync_to_db(db_session)
    await AgentRegistryService.ensure_builtin_agents_seeded(
        db_session, tool_registry=tool_registry
    )
    await AgentRegistryService.ensure_builtin_agents_seeded(
        db_session, tool_registry=tool_registry
    )
    await db_session.commit()

    user, _ = await _create_user(db_session, "agent-list@example.com")
    rows = await AgentRegistryService.list_accessible_agents_with_latest_version(
        db_session, user_id=user.id
    )
    slugs = {ag.slug for ag, _, _ in rows}
    assert {"research", "developer", "data-analyst", "document"}.issubset(slugs)
    for ag, latest, _ in rows:
        assert ag.agent_type == "builtin"
        assert ag.owner_id is None
        assert latest is not None and latest.version == 1
        assert len(latest.allowed_tools) >= 1


@pytest.mark.asyncio
async def test_custom_agent_immutable_versioning_and_ownership_isolation(
    db_session: AsyncSession, test_settings: Settings
) -> None:
    tool_registry = ToolRegistry()
    owner, owner_perms = await _create_user(db_session, "agent-owner@example.com")
    other, other_perms = await _create_user(db_session, "agent-other@example.com")

    agent, v1 = await AgentRegistryService.create_custom_agent(
        db_session,
        user_id=owner.id,
        payload=CreateAgentRequest(
            slug="custom-csv-helper",
            name="Custom CSV Helper",
            description="Analyzes CSVs and generates reports.",
            instructions="Analyze uploaded CSV datasets and produce concise JSON reports.",
            capabilities=["csv_processing"],
            allowed_tools=["data.csv_analyze"],
        ),
        tool_registry=tool_registry,
        settings=test_settings,
        caller_permissions=owner_perms,
    )
    assert v1.version == 1
    v1_hash = v1.definition_hash

    _, v2 = await AgentRegistryService.create_new_version(
        db_session,
        agent_id=agent.id,
        user_id=owner.id,
        caller_permissions=owner_perms,
        payload=CreateAgentVersionRequest(
            instructions="Analyze CSV datasets and format polished HTML summaries.",
            capabilities=["csv_processing", "report_formatting"],
            allowed_tools=["data.csv_analyze", "doc.generate"],
        ),
        tool_registry=tool_registry,
        settings=test_settings,
    )
    assert v2.version == 2
    assert v2.definition_hash != v1_hash

    # v1 remains strictly immutable
    _, latest, versions = await AgentRegistryService.get_agent_detail(
        db_session, agent_id=agent.id, user_id=owner.id
    )
    assert latest is not None and latest.version == 2
    assert len(versions) == 2
    reloaded_v1 = next(v for v in versions if v.version == 1)
    assert reloaded_v1.allowed_tools == ["data.csv_analyze"]
    assert reloaded_v1.definition_hash == v1_hash

    # Another user cannot inspect or mutate owner's custom agent
    with pytest.raises(AuthorizationError):
        await AgentRegistryService.get_agent_detail(
            db_session, agent_id=agent.id, user_id=other.id
        )
    with pytest.raises(AuthorizationError):
        await AgentRegistryService.update_agent_metadata(
            db_session,
            agent_id=agent.id,
            user_id=other.id,
            caller_permissions=other_perms,
            payload=UpdateAgentRequest(name="Hijacked"),
        )


@pytest.mark.asyncio
async def test_agent_validation_and_dynamic_agent_restrictions(
    db_session: AsyncSession, test_settings: Settings
) -> None:
    tool_registry = ToolRegistry()
    user, perms = await _create_user(db_session, "dyn-user@example.com")

    # Unknown tool rejected
    with pytest.raises(ValidationError):
        await AgentRegistryService.create_custom_agent(
            db_session,
            user_id=user.id,
            payload=CreateAgentRequest(
                slug="bad-tool-agent",
                name="Bad Tool Agent",
                description="Tries to declare non-existent shell tool.",
                instructions="Do arbitrary host shell work.",
                capabilities=["hack"],
                allowed_tools=["host.rm_rf"],
            ),
            tool_registry=tool_registry,
            settings=test_settings,
            caller_permissions=perms,
        )

    # Caller lacking tools:execute cannot elevate privilege in dynamic agent
    restricted_perms = frozenset({"tools:read", "agents:manage:own"})
    with pytest.raises(ValidationError):
        await AgentRegistryService.create_dynamic_agent(
            db_session,
            user_id=user.id,
            payload=CreateDynamicAgentRequest(
                name="Temp Escalation",
                description="Attempts to bind terminal.execute without tools:execute.",
                instructions="Run shell command safely.",
                capabilities=["compute"],
                allowed_tools=["terminal.execute"],
            ),
            tool_registry=tool_registry,
            settings=test_settings,
            caller_permissions=restricted_perms,
        )

    # Valid dynamic agent works and refuses additional mutable revisions
    dyn, ver = await AgentRegistryService.create_dynamic_agent(
        db_session,
        user_id=user.id,
        payload=CreateDynamicAgentRequest(
            name="Scoped Analyst",
            description="Temporary CSV summarization specialist.",
            instructions="Analyze the input CSV and summarize totals.",
            capabilities=["csv_processing"],
            allowed_tools=["data.csv_analyze"],
        ),
        tool_registry=tool_registry,
        settings=test_settings,
        caller_permissions=perms,
    )
    assert dyn.agent_type == "dynamic"
    assert ver.version == 1
    with pytest.raises(ConflictError):
        await AgentRegistryService.create_new_version(
            db_session,
            agent_id=dyn.id,
            user_id=user.id,
            caller_permissions=perms,
            payload=CreateAgentVersionRequest(
                instructions="Attempt mutation of dynamic agent.",
                capabilities=["csv_processing"],
                allowed_tools=["data.csv_analyze"],
            ),
            tool_registry=tool_registry,
            settings=test_settings,
        )

    # Scoped dynamic agent binds strictly to its task & becomes unresolvable if task is deleted
    from atlas.tasks.models import Task

    task_a = Task(
        id=uuid.uuid4(),
        user_id=user.id,
        title="Task A",
        objective="Task A objective",
        execution_preferences_json={},
    )
    task_b = Task(
        id=uuid.uuid4(),
        user_id=user.id,
        title="Task B",
        objective="Task B objective",
        execution_preferences_json={},
    )
    db_session.add_all([task_a, task_b])
    await db_session.commit()

    scoped_dyn, _ = await AgentRegistryService.create_dynamic_agent(
        db_session,
        user_id=user.id,
        payload=CreateDynamicAgentRequest(
            task_id=task_a.id,
            slug="dyn-bound-task-a",
            name="Bound Dynamic Agent",
            description="Only permitted for Task A.",
            instructions="Run Task A CSV analysis.",
            capabilities=["csv_processing"],
            allowed_tools=["data.csv_analyze"],
        ),
        tool_registry=tool_registry,
        settings=test_settings,
        caller_permissions=perms,
    )
    assert scoped_dyn.is_task_scoped is True
    assert scoped_dyn.scoped_task_id == task_a.id

    assert (
        await AgentRegistryService.resolve_accessible_agent_version(
            db_session, user_id=user.id, agent_slug=scoped_dyn.slug, task_id=task_a.id
        )
    ) is not None
    assert (
        await AgentRegistryService.resolve_accessible_agent_version(
            db_session, user_id=user.id, agent_slug=scoped_dyn.slug, task_id=task_b.id
        )
    ) is None
    assert (
        await AgentRegistryService.resolve_accessible_agent_version(
            db_session, user_id=user.id, agent_slug=scoped_dyn.slug, task_id=None
        )
    ) is None

    # Deleting Task A keeps dynamic agent safely via ON DELETE SET NULL without unlocking it
    await db_session.execute(sa.text("PRAGMA foreign_keys=ON"))
    await db_session.execute(sa.delete(Task).where(Task.id == task_a.id))
    await db_session.commit()
    await db_session.refresh(scoped_dyn)
    assert scoped_dyn.is_task_scoped is True
    assert scoped_dyn.scoped_task_id is None
    assert (
        await AgentRegistryService.resolve_accessible_agent_version(
            db_session, user_id=user.id, agent_slug=scoped_dyn.slug, task_id=task_b.id
        )
    ) is None
