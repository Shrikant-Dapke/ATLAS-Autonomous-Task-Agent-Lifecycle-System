"""Unit tests for deterministic PlanValidator (DAG cycles, schemas, RBAC, agent tools)."""

from __future__ import annotations

import json
import uuid

import pytest
import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from atlas.agents.schemas import CreateAgentRequest
from atlas.agents.service import AgentRegistryService
from atlas.api.deps import AuthContext
from atlas.auth.models import User
from atlas.bridge.models import Device, UserWorkspace
from atlas.core.config import Settings
from atlas.planning.schemas import LLMProposedExecutionPlan, LLMProposedPlanStep
from atlas.planning.validator import PlanValidator
from atlas.rbac.service import RBACService
from atlas.tools.enums import DataClassification
from atlas.tools.models import ToolDefinitionRecord
from atlas.tools.registry import ToolRegistry


async def _make_auth(db: AsyncSession, email: str) -> AuthContext:
    user = User(id=uuid.uuid4(), email=email)
    db.add(user)
    await db.flush()
    await RBACService.ensure_seeded(db)
    await RBACService.assign_default_user_role(db, user.id)
    await db.commit()
    roles, perms = await RBACService.get_user_roles_and_permissions(db, user.id)
    return AuthContext(user=user, session=None, roles=roles, permissions=perms)


@pytest.mark.asyncio
async def test_plan_validator_accepts_valid_multi_step_dag_and_orders_topologically(
    db_session: AsyncSession, test_settings: Settings
) -> None:
    tool_registry = ToolRegistry()
    await tool_registry.sync_to_db(db_session)
    await AgentRegistryService.ensure_builtin_agents_seeded(
        db_session, tool_registry=tool_registry
    )
    await db_session.commit()
    auth = await _make_auth(db_session, "plan-ok@example.com")

    # Propose report step FIRST in list even though it depends on analyze (tests topological sort)
    proposal = LLMProposedExecutionPlan(
        summary="Analyze sales CSV then generate HTML summary",
        verification_strategy="Verify both CSV stats and generated HTML artifact exist.",
        steps=[
            LLMProposedPlanStep(
                step_key="report",
                title="Generate HTML Report",
                description="Generate HTML report artifact.",
                agent_slug="document",
                tool_name="doc.generate",
                dependencies=["analyze"],
                arguments_json=json.dumps(
                    {
                        "title": "Sales Summary",
                        "format": "html",
                        "filename": "sales.html",
                        "sections": [{"heading": "Overview", "body": "Q1 OK"}],
                    }
                ),
                expected_output="sales.html",
                verification_criteria="HTML file generated",
            ),
            LLMProposedPlanStep(
                step_key="analyze",
                title="Analyze CSV",
                description="Run CSV analyzer on dataset.",
                agent_slug="data-analyst",
                tool_name="data.csv_analyze",
                dependencies=[],
                arguments_json=json.dumps({"csv_content": "region,sales\nNA,100\n"}),
                expected_output="Numeric stats",
                verification_criteria="row_count == 1",
            ),
        ],
    )

    ok, validated, issues = await PlanValidator.validate(
        db_session,
        proposal=proposal,
        auth=auth,
        tool_registry=tool_registry,
        settings=test_settings,
    )
    assert ok is True, issues
    assert validated is not None
    assert [s.step_key for s in validated.steps] == ["analyze", "report"]
    assert validated.graph_json["edges"] == [{"from": "analyze", "to": "report"}]
    assert len(validated.plan_hash) == 64


@pytest.mark.asyncio
async def test_plan_validator_rejects_cycles_self_deps_and_unknown_deps(
    db_session: AsyncSession, test_settings: Settings
) -> None:
    tool_registry = ToolRegistry()
    await AgentRegistryService.ensure_builtin_agents_seeded(
        db_session, tool_registry=tool_registry
    )
    await db_session.commit()
    auth = await _make_auth(db_session, "plan-cycle@example.com")

    valid_csv_args = json.dumps({"csv_content": "a,b\n1,2\n"})

    cycle_plan = LLMProposedExecutionPlan(
        summary="Cycle test",
        verification_strategy="Should fail",
        steps=[
            LLMProposedPlanStep(
                step_key="step-a",
                title="Step A",
                description="Step A depending on B",
                agent_slug="data-analyst",
                tool_name="data.csv_analyze",
                dependencies=["step-b"],
                arguments_json=valid_csv_args,
                expected_output="Output A",
                verification_criteria="Criteria A",
            ),
            LLMProposedPlanStep(
                step_key="step-b",
                title="Step B",
                description="Step B depending on A",
                agent_slug="data-analyst",
                tool_name="data.csv_analyze",
                dependencies=["step-a"],
                arguments_json=valid_csv_args,
                expected_output="Output B",
                verification_criteria="Criteria B",
            ),
        ],
    )
    ok, _, issues = await PlanValidator.validate(
        db_session,
        proposal=cycle_plan,
        auth=auth,
        tool_registry=tool_registry,
        settings=test_settings,
    )
    assert ok is False
    assert any(i.code == "PLAN_CYCLE_DETECTED" for i in issues)

    self_dep = LLMProposedExecutionPlan(
        summary="Self + unknown dep",
        verification_strategy="Should fail",
        steps=[
            LLMProposedPlanStep(
                step_key="step-1",
                title="S1 step",
                description="Depends on self and ghost",
                agent_slug="data-analyst",
                tool_name="data.csv_analyze",
                dependencies=["step-1", "ghost-step"],
                arguments_json=valid_csv_args,
                expected_output="Output S1",
                verification_criteria="Criteria S1",
            )
        ],
    )
    ok2, _, issues2 = await PlanValidator.validate(
        db_session,
        proposal=self_dep,
        auth=auth,
        tool_registry=tool_registry,
        settings=test_settings,
    )
    assert ok2 is False
    codes2 = {i.code for i in issues2}
    assert {"PLAN_SELF_DEPENDENCY", "PLAN_UNKNOWN_DEPENDENCY"}.issubset(codes2)


@pytest.mark.asyncio
async def test_plan_validator_enforces_agent_tools_rbac_schemas_and_privacy(
    db_session: AsyncSession, test_settings: Settings
) -> None:
    tool_registry = ToolRegistry()
    await AgentRegistryService.ensure_builtin_agents_seeded(
        db_session, tool_registry=tool_registry
    )
    await db_session.commit()
    auth = await _make_auth(db_session, "plan-sec@example.com")
    other_auth = await _make_auth(db_session, "plan-other@example.com")

    # Other user creates a private agent
    await AgentRegistryService.create_custom_agent(
        db_session,
        user_id=other_auth.user.id,
        payload=CreateAgentRequest(
            slug="secret-private-agent",
            name="Private Agent",
            description="Only other_auth can use this agent.",
            instructions="Do private work.",
            capabilities=["data"],
            allowed_tools=["data.csv_analyze"],
        ),
        tool_registry=tool_registry,
        settings=test_settings,
        caller_permissions=other_auth.permissions,
    )

    # 1. Cross-user private agent rejected + disallowed tool for builtin agent rejected
    bad_agent_and_tool = LLMProposedExecutionPlan(
        summary="Security checks",
        verification_strategy="Fail closed",
        steps=[
            LLMProposedPlanStep(
                step_key="cross-user",
                title="Cross user agent",
                description="References other user agent.",
                agent_slug="secret-private-agent",
                tool_name="data.csv_analyze",
                dependencies=[],
                arguments_json=json.dumps({"csv_content": "a\n1\n"}),
                expected_output="output ok",
                verification_criteria="verified ok",
            ),
            LLMProposedPlanStep(
                step_key="tool-escape",
                title="Disallowed tool",
                description="Document agent trying terminal.execute.",
                agent_slug="document",
                tool_name="terminal.execute",
                dependencies=[],
                arguments_json=json.dumps({"command": "whoami"}),
                expected_output="output ok",
                verification_criteria="verified ok",
            ),
        ],
    )
    ok, _, issues = await PlanValidator.validate(
        db_session,
        proposal=bad_agent_and_tool,
        auth=auth,
        tool_registry=tool_registry,
        settings=test_settings,
    )
    assert ok is False
    codes = {i.code for i in issues}
    assert "PLAN_AGENT_NOT_ACCESSIBLE" in codes
    assert "AGENT_TOOL_NOT_ALLOWED" in codes

    # 2. LOCAL_PRIVATE forbids remote/sandbox execution targets
    cloud_on_private = LLMProposedExecutionPlan(
        summary="Local private cloud leak test",
        verification_strategy="Reject non-local",
        steps=[
            LLMProposedPlanStep(
                step_key="cloud-step",
                title="Analyze",
                description="Runs sandbox_python on local_private data.",
                agent_slug="data-analyst",
                tool_name="data.csv_analyze",
                execution_target="sandbox_python",
                dependencies=[],
                arguments_json=json.dumps({"csv_content": "a\n1\n"}),
                expected_output="output ok",
                verification_criteria="verified ok",
            )
        ],
    )
    ok_priv, _, issues_priv = await PlanValidator.validate(
        db_session,
        proposal=cloud_on_private,
        auth=auth,
        tool_registry=tool_registry,
        settings=test_settings,
        data_classification=DataClassification.LOCAL_PRIVATE,
    )
    assert ok_priv is False
    assert any(i.code == "LOCAL_PRIVATE_DATA_CANNOT_LEAVE_DEVICE" for i in issues_priv)

    # 3. Read-only workspace blocks fs.write during planning
    dev = Device(
        user_id=auth.user.id,
        name="Laptop",
        platform="windows",
        public_key="pk-1",
        key_fingerprint="fp-1",
    )
    db_session.add(dev)
    await db_session.flush()
    ws = UserWorkspace(
        user_id=auth.user.id,
        device_id=dev.id,
        label="ReadOnly",
        root_path_hash="r" * 64,
        display_path="D:/RO",
        access_mode="read_only",
    )
    db_session.add(ws)
    await db_session.commit()

    write_plan = LLMProposedExecutionPlan(
        summary="Attempt fs.write in read_only workspace",
        verification_strategy="Reject",
        steps=[
            LLMProposedPlanStep(
                step_key="write-step",
                title="Write",
                description="Overwrite README.md.",
                agent_slug="developer",
                tool_name="fs.write",
                dependencies=[],
                arguments_json=json.dumps(
                    {"relative_path": "README.md", "content": "hi", "mode": "overwrite"}
                ),
                expected_output="ok",
                verification_criteria="ok",
            )
        ],
    )
    ok_ro, _, issues_ro = await PlanValidator.validate(
        db_session,
        proposal=write_plan,
        auth=auth,
        tool_registry=tool_registry,
        settings=test_settings,
        device=dev,
        workspace=ws,
    )
    assert ok_ro is False
    assert any(i.code == "WORKSPACE_READ_ONLY" for i in issues_ro)


@pytest.mark.asyncio
async def test_plan_validator_rejects_db_disabled_tool(
    db_session: AsyncSession, test_settings: Settings
) -> None:
    tool_registry = ToolRegistry()
    await tool_registry.sync_to_db(db_session)
    await AgentRegistryService.ensure_builtin_agents_seeded(
        db_session, tool_registry=tool_registry
    )
    await db_session.execute(
        sa.update(ToolDefinitionRecord)
        .where(ToolDefinitionRecord.name == "data.csv_analyze")
        .values(is_enabled=False)
    )
    await db_session.commit()
    auth = await _make_auth(db_session, "disabled-tool@example.com")

    proposal = LLMProposedExecutionPlan(
        summary="Use disabled tool",
        verification_strategy="Should be rejected as PLAN_TOOL_DISABLED",
        steps=[
            LLMProposedPlanStep(
                step_key="disabled-step",
                title="Disabled CSV",
                description="Attempt to use DB-disabled tool.",
                agent_slug="data-analyst",
                tool_name="data.csv_analyze",
                dependencies=[],
                arguments_json=json.dumps({"csv_content": "a\n1\n"}),
                expected_output="ok",
                verification_criteria="ok",
            )
        ],
    )
    ok, _, issues = await PlanValidator.validate(
        db_session,
        proposal=proposal,
        auth=auth,
        tool_registry=tool_registry,
        settings=test_settings,
    )
    assert ok is False
    assert any(i.code == "PLAN_TOOL_DISABLED" for i in issues)


@pytest.mark.asyncio
async def test_plan_validator_enforces_dynamic_agent_task_scope(
    db_session: AsyncSession, test_settings: Settings
) -> None:
    from atlas.agents.schemas import CreateDynamicAgentRequest
    from atlas.tasks.models import Task

    tool_registry = ToolRegistry()
    await AgentRegistryService.ensure_builtin_agents_seeded(
        db_session, tool_registry=tool_registry
    )
    auth = await _make_auth(db_session, "dyn-scope@example.com")

    task_a = Task(
        id=uuid.uuid4(),
        user_id=auth.user.id,
        title="Task A",
        objective="Task A objective",
        execution_preferences_json={},
    )
    task_b = Task(
        id=uuid.uuid4(),
        user_id=auth.user.id,
        title="Task B",
        objective="Task B objective",
        execution_preferences_json={},
    )
    db_session.add_all([task_a, task_b])
    await db_session.commit()

    dyn, _ = await AgentRegistryService.create_dynamic_agent(
        db_session,
        user_id=auth.user.id,
        payload=CreateDynamicAgentRequest(
            task_id=task_a.id,
            slug="scoped-task-a-agent",
            name="Task A Specialist",
            description="Only permitted inside Task A.",
            instructions="Analyze Task A CSV cleanly.",
            capabilities=["csv_processing"],
            allowed_tools=["data.csv_analyze"],
        ),
        tool_registry=tool_registry,
        settings=test_settings,
        caller_permissions=auth.permissions,
    )

    proposal = LLMProposedExecutionPlan(
        summary="Use dynamic agent",
        verification_strategy="Allowed only on matching task_id",
        steps=[
            LLMProposedPlanStep(
                step_key="dyn-step",
                title="Analyze CSV",
                description="Run data.csv_analyze using Task A dynamic agent.",
                agent_slug=dyn.slug,
                tool_name="data.csv_analyze",
                dependencies=[],
                arguments_json=json.dumps({"csv_content": "k,v\na,1\n"}),
                expected_output="stats",
                verification_criteria="rows == 1",
            )
        ],
    )

    # Matching task_id succeeds
    ok_a, _, issues_a = await PlanValidator.validate(
        db_session,
        proposal=proposal,
        auth=auth,
        tool_registry=tool_registry,
        settings=test_settings,
        task_id=task_a.id,
    )
    assert ok_a is True and not issues_a

    # Different task_id or None rejects
    for wrong_task_id in (task_b.id, None):
        ok_wrong, _, issues_wrong = await PlanValidator.validate(
            db_session,
            proposal=proposal,
            auth=auth,
            tool_registry=tool_registry,
            settings=test_settings,
            task_id=wrong_task_id,
        )
        assert ok_wrong is False
        assert any(i.code == "PLAN_AGENT_NOT_ACCESSIBLE" for i in issues_wrong)
