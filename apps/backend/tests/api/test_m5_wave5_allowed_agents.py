"""Tests for M5 Wave 5b (D-M5-3 Option B) execution_preferences.allowed_agent_ids."""

from __future__ import annotations

import uuid

import pytest
import sqlalchemy as sa
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncEngine

from atlas.agents.models import Agent
from atlas.agents.service import AgentRegistryService
from atlas.api.deps import AuthContext
from atlas.auth.models import User
from atlas.core.config import Settings
from atlas.db.session import create_session_factory
from atlas.planning.schemas import LLMProposedExecutionPlan, LLMProposedPlanStep
from atlas.planning.validator import PlanValidator
from atlas.rbac.service import RBACService
from atlas.tools.enums import DataClassification
from atlas.tools.registry import ToolRegistry


async def _register_user(client: AsyncClient, email: str) -> tuple[str, dict[str, str]]:
    res = await client.post(
        "/api/v1/auth/desktop/register",
        json={"email": email, "password": "StrongPassword123!", "device_name": "W5Box"},
        headers={"X-ATLAS-Desktop-Client": "electron-ipc"},
    )
    assert res.status_code == 201, res.text
    data = res.json()
    return data["user"]["id"], {
        "Authorization": f"Bearer {data['access_token']}",
        "X-ATLAS-Desktop-Client": "electron-ipc",
    }


async def _create_custom_agent(
    client: AsyncClient,
    headers: dict[str, str],
    slug: str,
    name: str,
    tool_name: str,
) -> dict:
    res = await client.post(
        "/api/v1/agents",
        headers=headers,
        json={
            "slug": slug,
            "name": name,
            "description": f"Custom agent {slug}",
            "instructions": "Run safe bounded operations.",
            "capabilities": ["coding"],
            "allowed_tools": [tool_name],
        },
    )
    assert res.status_code == 201, res.text
    return res.json()


@pytest.mark.asyncio
async def test_allowed_agent_ids_validation_and_enforcement(
    app_client: AsyncClient, test_engine: AsyncEngine
) -> None:
    user_a_id, hdr_a = await _register_user(app_client, "w5-owner-a@example.com")
    _user_b_id, hdr_b = await _register_user(app_client, "w5-owner-b@example.com")

    agents_res = await app_client.get("/api/v1/agents", headers=hdr_a)
    assert agents_res.status_code == 200
    builtins = agents_res.json()
    assert len(builtins) >= 2
    builtin_a = builtins[0]
    builtin_b = next(
        a for a in builtins if a["id"] != builtin_a["id"]
    )

    registered_tool = builtin_a["latest_version"]["allowed_tools"][0]
    custom_a = await _create_custom_agent(
        app_client, hdr_a, "w5-custom-a", "Custom A", registered_tool
    )
    custom_b = await _create_custom_agent(
        app_client, hdr_b, "w5-custom-b", "Custom B", registered_tool
    )

    # 1. Valid active built-in and owned custom agents accepted on create_task
    ok_create = await app_client.post(
        "/api/v1/tasks",
        headers=hdr_a,
        json={
            "objective": "Run scoped allowed-agent task",
            "execution_preferences": {
                "allowed_agent_ids": [custom_a["id"], builtin_a["id"]],
            },
        },
    )
    assert ok_create.status_code == 201, ok_create.text
    task_id = ok_create.json()["id"]

    # 2. Reject empty list
    empty_res = await app_client.post(
        "/api/v1/tasks",
        headers=hdr_a,
        json={
            "objective": "Empty allowed agents",
            "execution_preferences": {"allowed_agent_ids": []},
        },
    )
    assert empty_res.status_code == 422

    # 3. Reject >20 items
    too_many_res = await app_client.post(
        "/api/v1/tasks",
        headers=hdr_a,
        json={
            "objective": "Too many allowed agents",
            "execution_preferences": {
                "allowed_agent_ids": [str(uuid.uuid4()) for _ in range(21)],
            },
        },
    )
    assert too_many_res.status_code == 422

    # 4. Reject invalid UUID
    bad_uuid_res = await app_client.post(
        "/api/v1/tasks",
        headers=hdr_a,
        json={
            "objective": "Invalid UUID allowed agents",
            "execution_preferences": {"allowed_agent_ids": ["not-a-uuid"]},
        },
    )
    assert bad_uuid_res.status_code == 422

    # 5. Reject foreign user's custom agent
    foreign_res = await app_client.post(
        "/api/v1/tasks",
        headers=hdr_a,
        json={
            "objective": "Foreign custom agent",
            "execution_preferences": {"allowed_agent_ids": [custom_b["id"]]},
        },
    )
    assert foreign_res.status_code == 422
    assert foreign_res.json()["error"]["code"] == "INVALID_ALLOWED_AGENTS"

    # 6. Reject cross-task dynamic agent
    other_task_res = await app_client.post(
        "/api/v1/tasks",
        headers=hdr_a,
        json={"objective": "Host task for dynamic agent"},
    )
    assert other_task_res.status_code == 201
    dyn_res = await app_client.post(
        "/api/v1/agents/dynamic",
        headers=hdr_a,
        json={
            "task_id": other_task_res.json()["id"],
            "name": "Scoped Dynamic",
            "description": "Task-scoped agent",
            "instructions": "Bounded helper.",
            "capabilities": ["coding"],
            "allowed_tools": [registered_tool],
        },
    )
    assert dyn_res.status_code == 201, dyn_res.text
    cross_task_res = await app_client.post(
        "/api/v1/tasks",
        headers=hdr_a,
        json={
            "objective": "Cross-task dynamic agent reference",
            "execution_preferences": {"allowed_agent_ids": [dyn_res.json()["id"]]},
        },
    )
    assert cross_task_res.status_code == 422
    assert cross_task_res.json()["error"]["code"] == "INVALID_ALLOWED_AGENTS"

    # 7. update_task enforces allowed_agent_ids validation too
    bad_patch = await app_client.patch(
        f"/api/v1/tasks/{task_id}",
        headers=hdr_a,
        json={"execution_preferences": {"allowed_agent_ids": [custom_b["id"]]}},
    )
    assert bad_patch.status_code == 422
    assert bad_patch.json()["error"]["code"] == "INVALID_ALLOWED_AGENTS"

    ok_patch = await app_client.patch(
        f"/api/v1/tasks/{task_id}",
        headers=hdr_a,
        json={"execution_preferences": {"allowed_agent_ids": [custom_a["id"]]}},
    )
    assert ok_patch.status_code == 200, ok_patch.text

    # 8. PlanValidator rejects accessible agent outside allowed_agent_ids
    factory = create_session_factory(test_engine)
    async with factory() as db:
        await AgentRegistryService.ensure_builtin_agents_seeded(
            db, tool_registry=ToolRegistry()
        )
        user = await db.scalar(sa.select(User).where(User.id == uuid.UUID(user_a_id)))
        assert user is not None
        roles, perms = await RBACService.get_user_roles_and_permissions(db, user.id)
        auth = AuthContext(user=user, session=None, roles=roles, permissions=perms)
        proposal = LLMProposedExecutionPlan(
            summary="Disallowed agent plan",
            verification_strategy="Check output",
            steps=[
                LLMProposedPlanStep(
                    step_key="step_1",
                    title="Run with disallowed agent",
                    description="Uses builtin_b outside allow-list",
                    agent_slug=builtin_b["slug"],
                    tool_name=(builtin_b["latest_version"]["allowed_tools"][0]),
                    arguments_json="{}",
                    expected_output="result",
                    verification_criteria="non-empty",
                )
            ],
        )
        ok, validated, issues = await PlanValidator.validate(
            db,
            proposal=proposal,
            auth=auth,
            tool_registry=ToolRegistry(),
            settings=Settings(app_env="test"),
            data_classification=DataClassification.INTERNAL,
            allowed_agent_ids={uuid.UUID(custom_a["id"])},
        )
        assert ok is False
        assert validated is None
        assert any(i.code == "PLAN_AGENT_NOT_PERMITTED_BY_TASK" for i in issues)

    # 9. Archiving the sole allowed agent causes create_task rejection and plan_task fail-closed
    async with factory() as db:
        ag = await db.scalar(sa.select(Agent).where(Agent.id == uuid.UUID(custom_a["id"])))
        assert ag is not None
        ag.status = "archived"
        await db.commit()

    archived_create = await app_client.post(
        "/api/v1/tasks",
        headers=hdr_a,
        json={
            "objective": "Archived agent task",
            "execution_preferences": {"allowed_agent_ids": [custom_a["id"]]},
        },
    )
    assert archived_create.status_code == 422
    assert archived_create.json()["error"]["code"] == "INVALID_ALLOWED_AGENTS"

    plan_res = await app_client.post(f"/api/v1/tasks/{task_id}/plan", headers=hdr_a)
    assert plan_res.status_code == 502, plan_res.text
    assert plan_res.json()["error"]["code"] == "PLAN_NO_ALLOWED_AGENTS_AVAILABLE"

    detail_res = await app_client.get(f"/api/v1/tasks/{task_id}", headers=hdr_a)
    assert detail_res.status_code == 200
    assert detail_res.json()["task"]["status"] == "failed"
    assert (
        detail_res.json()["task"]["error_json"]["code"]
        == "PLAN_NO_ALLOWED_AGENTS_AVAILABLE"
    )
