"""API contract, RBAC, M3 execution, approval & DAG tests for Intelligence & Planning."""

from __future__ import annotations

import asyncio
import json
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
import sqlalchemy as sa
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncEngine

from atlas.approvals.models import Approval
from atlas.bridge.manager import BridgeConnectionManager
from atlas.core.config import Settings
from atlas.db.session import create_session_factory
from atlas.execution.artifacts import ArtifactStore
from atlas.planning.schemas import ExtractedIntent, LLMProposedExecutionPlan, LLMProposedPlanStep
from atlas.providers.base import (
    EmbeddingResponse,
    LLMProvider,
    LLMRequest,
    LLMResponse,
    ProviderHealth,
    SchemaT,
    TokenUsage,
)
from atlas.providers.registry import ProviderRegistry
from atlas.rbac.models import Permission, Role, RolePermission, UserRole
from atlas.rbac.permissions import RoleName
from atlas.rbac.service import RBACService
from atlas.sandbox.driver import FakeSandboxDriver
from atlas.sandbox.models import SandboxResult
from atlas.tasks.models import TaskStep
from atlas.tools.registry import ToolRegistry
from atlas.workers.jobs import execute_tool_job, expire_approvals_job


class _ScriptedPlannerProvider(LLMProvider):
    provider_name = "mock"
    deployment_scope = "test"

    def __init__(self, script: list[Any]) -> None:
        self._script = list(script)

    async def generate(self, request: LLMRequest) -> LLMResponse:
        raise NotImplementedError

    async def generate_structured(
        self, request: LLMRequest, schema: type[SchemaT]
    ) -> LLMResponse:
        item = self._script.pop(0)
        if isinstance(item, Exception):
            raise item
        return LLMResponse(
            provider=self.provider_name,
            model="mock-planner-v1",
            content=item.model_dump_json(),
            structured_output=item,
            usage=TokenUsage(prompt_tokens=20, completion_tokens=25, total_tokens=45),
        )

    async def embed(self, texts: list[str], model: str | None = None) -> EmbeddingResponse:
        raise NotImplementedError

    async def health_check(self) -> ProviderHealth:
        return ProviderHealth(provider=self.provider_name, healthy=True)


async def _register_desktop_user(
    client: AsyncClient, email: str
) -> tuple[str, dict[str, str]]:
    res = await client.post(
        "/api/v1/auth/desktop/register",
        json={"email": email, "password": "StrongPassword123!", "device_name": "PlannerBox"},
        headers={"X-ATLAS-Desktop-Client": "electron-ipc"},
    )
    assert res.status_code == 201, res.text
    data = res.json()
    return data["user"]["id"], {
        "Authorization": f"Bearer {data['access_token']}",
        "X-ATLAS-Desktop-Client": "electron-ipc",
    }


@pytest.mark.asyncio
async def test_agents_api_lifecycle_versioning_validation_and_rbac(
    app_client: AsyncClient,
) -> None:
    _, owner_hdr = await _register_desktop_user(app_client, "agent-api-owner@example.com")
    _, other_hdr = await _register_desktop_user(app_client, "agent-api-other@example.com")

    # 1. Built-ins auto-seeded and discoverable
    list_res = await app_client.get("/api/v1/agents", headers=owner_hdr)
    assert list_res.status_code == 200
    slugs = {item["slug"] for item in list_res.json()}
    assert {"research", "developer", "data-analyst", "document"}.issubset(slugs)

    # 2. Create custom agent + immutable v2
    create_res = await app_client.post(
        "/api/v1/agents",
        headers=owner_hdr,
        json={
            "slug": "ops-reporter",
            "name": "Ops Reporter",
            "description": "Generates weekly operations reports.",
            "instructions": "Compile metrics into Markdown.",
            "capabilities": ["report_formatting"],
            "allowed_tools": ["doc.generate"],
        },
    )
    assert create_res.status_code == 201, create_res.text
    agent_id = create_res.json()["id"]
    assert create_res.json()["latest_version"]["version"] == 1

    # Reject unknown fields (extra='forbid')
    mass_res = await app_client.patch(
        f"/api/v1/agents/{agent_id}",
        headers=owner_hdr,
        json={"name": "New Name", "owner_id": str(uuid.uuid4())},
    )
    assert mass_res.status_code == 422

    v2_res = await app_client.post(
        f"/api/v1/agents/{agent_id}/versions",
        headers=owner_hdr,
        json={
            "instructions": "Compile metrics into HTML and CSV summaries.",
            "capabilities": ["report_formatting", "csv_processing"],
            "allowed_tools": ["doc.generate", "data.csv_analyze"],
        },
    )
    assert v2_res.status_code == 201, v2_res.text
    assert v2_res.json()["version"] == 2

    val_res = await app_client.post(
        f"/api/v1/agents/{agent_id}/validate",
        headers=owner_hdr,
        json={
            "instructions": "Test validation",
            "capabilities": ["report_formatting"],
            "allowed_tools": ["nonexistent.tool"],
        },
    )
    assert val_res.status_code == 200
    assert val_res.json()["valid"] is False

    # 3. Dynamic temporary agent creation
    dyn_res = await app_client.post(
        "/api/v1/agents/dynamic",
        headers=owner_hdr,
        json={
            "name": "Temp CSV Helper",
            "description": "Temporary analysis helper.",
            "instructions": "Run one-off CSV stats.",
            "capabilities": ["csv_processing"],
            "allowed_tools": ["data.csv_analyze"],
        },
    )
    assert dyn_res.status_code == 201
    assert dyn_res.json()["agent_type"] == "dynamic"

    # 4. Cross-user isolation
    assert (
        await app_client.get(f"/api/v1/agents/{agent_id}", headers=other_hdr)
    ).status_code == 403
    assert (
        await app_client.patch(
            f"/api/v1/agents/{agent_id}", headers=other_hdr, json={"name": "Steal"}
        )
    ).status_code == 403


@pytest.mark.asyncio
async def test_tasks_api_plan_dag_execute_m3_approval_and_events(
    app_client: AsyncClient,
    test_engine: AsyncEngine,
    fake_redis: Any,
    test_settings: Settings,
) -> None:
    owner_id, owner_hdr = await _register_desktop_user(app_client, "task-owner@example.com")
    _, other_hdr = await _register_desktop_user(app_client, "task-other@example.com")
    admin_id, admin_hdr = await _register_desktop_user(app_client, "task-admin@example.com")

    factory = create_session_factory(test_engine)
    async with factory() as db:
        await RBACService.set_user_roles(
            db,
            actor_id=None,
            target_user_id=uuid.UUID(admin_id),
            role_names=[RoleName.ADMIN],
        )
        await db.commit()

    def _sandbox_handler(spec: Any) -> SandboxResult:
        cmd_str = " ".join(spec.command)
        if "python_runner.py" in cmd_str:
            return SandboxResult(
                exit_code=0,
                stdout="",
                stderr="",
                structured_result={
                    "row_count": 2,
                    "column_count": 2,
                    "columns": ["item", "qty"],
                    "null_counts": {"item": 0, "qty": 0},
                    "numeric_summary": {"qty": {"min": 5, "max": 10}},
                    "artifacts": [],
                },
            )
        return SandboxResult(
            exit_code=0,
            stdout="verified-terminal-ok\n",
            stderr="",
        )

    fake_sbx = FakeSandboxDriver(test_settings, handler=_sandbox_handler)
    bridge_mgr = BridgeConnectionManager()
    tool_registry = ToolRegistry(sandbox_driver=fake_sbx, bridge_manager=bridge_mgr)
    artifact_store = ArtifactStore(
        test_settings.artifacts_dir, max_bytes=test_settings.artifact_max_bytes
    )

    intent = ExtractedIntent(
        goal_summary="Analyze CSV then run terminal check",
        task_category="data_analysis",
        required_capabilities=["csv_processing", "script_execution"],
        recommended_agent_slug="data-analyst",
        preferred_location="remote",
        requires_workspace=False,
        complexity="moderate",
    )
    two_step_plan = LLMProposedExecutionPlan(
        summary="Analyze dataset then verify via sandbox terminal",
        verification_strategy="Both steps complete with exit code 0.",
        steps=[
            LLMProposedPlanStep(
                step_key="analyze-csv",
                title="Analyze CSV",
                description="Compute summary metrics via data.csv_analyze.",
                agent_slug="data-analyst",
                tool_name="data.csv_analyze",
                dependencies=[],
                arguments_json=json.dumps({"csv_content": "item,qty\na,5\nb,10\n"}),
                expected_output="Stats",
                verification_criteria="row_count == 2",
            ),
            LLMProposedPlanStep(
                step_key="verify-shell",
                title="Run sandbox diagnostic",
                description="Run high-risk terminal verification after analysis.",
                agent_slug="developer",
                tool_name="terminal.execute",
                dependencies=["analyze-csv"],
                arguments_json=json.dumps({"command": "echo verified-terminal-ok"}),
                expected_output="stdout verified",
                verification_criteria="exit_code == 0",
            ),
        ],
    )
    invalid_cycle_plan = LLMProposedExecutionPlan(
        summary="Invalid cycle",
        verification_strategy="N/A",
        steps=[
            LLMProposedPlanStep(
                step_key="a",
                title="Step A",
                description="Cyclic step A",
                agent_slug="data-analyst",
                tool_name="data.csv_analyze",
                dependencies=["b"],
                arguments_json=json.dumps({"csv_content": "x\n1\n"}),
                expected_output="output a",
                verification_criteria="verified a",
            ),
            LLMProposedPlanStep(
                step_key="b",
                title="Step B",
                description="Cyclic step B",
                agent_slug="data-analyst",
                tool_name="data.csv_analyze",
                dependencies=["a"],
                arguments_json=json.dumps({"csv_content": "x\n1\n"}),
                expected_output="output b",
                verification_criteria="verified b",
            ),
        ],
    )

    prov_reg = ProviderRegistry()
    prov_reg.register(
        _ScriptedPlannerProvider(
            [
                # Task 1: valid 2-step DAG
                intent,
                two_step_plan,
                # Task 2: invalid cycle plan + 1 repair attempt (both cyclic -> rejected!)
                intent,
                invalid_cycle_plan,
                invalid_cycle_plan,
            ]
        )
    )

    app_inst = app_client._transport.app  # type: ignore[attr-defined]
    app_inst.state.bridge_manager = bridge_mgr
    app_inst.state.tool_registry = tool_registry
    app_inst.state.artifact_store = artifact_store
    app_inst.state.provider_registry = prov_reg

    # 1. Create task with idempotency
    create_res = await app_client.post(
        "/api/v1/tasks",
        headers=owner_hdr,
        json={
            "objective": "Analyze sales CSV and run sandbox verification",
            "autonomy_level": "assisted",
            "execution_preferences": {"provider": "mock"},
            "idempotency_key": "task-idem-1",
        },
    )
    assert create_res.status_code == 201, create_res.text
    task_id = create_res.json()["id"]
    dup_res = await app_client.post(
        "/api/v1/tasks",
        headers=owner_hdr,
        json={
            "objective": "  Analyze sales CSV and run sandbox verification  ",
            "autonomy_level": "assisted",
            "execution_preferences": {"provider": "mock"},
            "idempotency_key": "task-idem-1",
        },
    )
    assert dup_res.status_code == 201 and dup_res.json()["id"] == task_id

    # D-M5-9: reusing an idempotency key with changed parameters must fail closed (409).
    mismatch_res = await app_client.post(
        "/api/v1/tasks",
        headers=owner_hdr,
        json={
            "objective": "Analyze sales CSV and run sandbox verification",
            "idempotency_key": "task-idem-1",
        },
    )
    assert mismatch_res.status_code == 409
    assert mismatch_res.json()["error"]["code"] == "IDEMPOTENCY_KEY_CONFLICT"

    # 2. Plan & Validate 2-step DAG
    plan_res = await app_client.post(
        f"/api/v1/tasks/{task_id}/plan", headers=owner_hdr, json={}
    )
    assert plan_res.status_code == 200, plan_res.text
    detail = plan_res.json()
    assert detail["task"]["status"] == "ready"
    assert len(detail["plans"]) == 1 and detail["plans"][0]["status"] == "validated"
    assert [s["step_key"] for s in detail["steps"]] == ["analyze-csv", "verify-shell"]

    # 3. Execute Task -> Step 1 dispatched (low risk -> queued)
    exec_res = await app_client.post(f"/api/v1/tasks/{task_id}/execute", headers=owner_hdr)
    assert exec_res.status_code == 200, exec_res.text
    exec_detail = exec_res.json()
    assert exec_detail["task"]["status"] == "running"
    step1 = exec_detail["steps"][0]
    assert step1["status"] == "running"
    step1_exec_id = step1["latest_execution_id"]
    assert step1_exec_id is not None

    # Execute Step 1 via worker job -> completes Step 1 and automatically advances to Step 2
    worker_ctx = {
        "settings": test_settings,
        "session_factory": factory,
        "redis": fake_redis,
        "bridge_manager": bridge_mgr,
        "tool_registry": tool_registry,
        "artifact_store": artifact_store,
    }
    res1 = await execute_tool_job(worker_ctx, step1_exec_id)
    assert res1["status"] == "completed"

    # Verify Step 2 (terminal.execute, high risk) paused for M3 Human Approval!
    mid_res = await app_client.get(f"/api/v1/tasks/{task_id}", headers=owner_hdr)
    assert mid_res.status_code == 200
    mid = mid_res.json()
    assert mid["task"]["status"] == "awaiting_approval"
    assert mid["steps"][0]["status"] == "completed"
    assert mid["steps"][1]["status"] == "awaiting_approval"
    step2_exec_id = mid["steps"][1]["latest_execution_id"]

    # Fetch pending M3 approval for Step 2; verify non-owner cannot approve or read task
    assert (await app_client.get(f"/api/v1/tasks/{task_id}", headers=other_hdr)).status_code == 403
    assert (await app_client.get(f"/api/v1/tasks/{task_id}", headers=admin_hdr)).status_code == 200
    assert (
        await app_client.post(f"/api/v1/tasks/{task_id}/cancel", headers=admin_hdr, json={})
    ).status_code == 403

    appv_list = await app_client.get("/api/v1/approvals?status=pending", headers=owner_hdr)
    assert appv_list.status_code == 200
    matching_appvs = [
        a for a in appv_list.json()["items"] if a["execution_id"] == step2_exec_id
    ]
    assert len(matching_appvs) == 1
    approval_id = matching_appvs[0]["id"]

    # Owner approves Step 2 via M3 Approvals API -> re-queues Step 2
    approve_res = await app_client.post(
        f"/api/v1/approvals/{approval_id}/approve", headers=owner_hdr, json={}
    )
    assert approve_res.status_code == 200, approve_res.text

    # Worker finishes Step 2 -> triggers deterministic Task verification & completion!
    res2 = await execute_tool_job(worker_ctx, step2_exec_id)
    assert res2["status"] == "completed"

    done_res = await app_client.get(f"/api/v1/tasks/{task_id}", headers=owner_hdr)
    assert done_res.status_code == 200
    done = done_res.json()
    assert done["task"]["status"] == "completed"
    assert done["plans"][0]["status"] == "completed"
    assert done["task"]["result_json"]["steps_completed"] == 2
    assert done["steps"][1]["status"] == "completed"
    assert "input_json" not in done["steps"][0]
    assert "input_ciphertext" not in done["steps"][0]
    assert done["steps"][0]["input_purged_at"] is not None
    assert done["steps"][1]["input_purged_at"] is not None

    # Verify M3 Execution retained task_id / step_id / agent_version_id provenance
    m3_exec = await app_client.get(f"/api/v1/executions/{step2_exec_id}", headers=owner_hdr)
    assert m3_exec.status_code == 200
    assert m3_exec.json()["execution"]["task_id"] == task_id
    assert m3_exec.json()["execution"]["step_id"] == mid["steps"][1]["id"]
    assert m3_exec.json()["execution"]["agent_version_id"] == mid["steps"][1]["agent_version_id"]

    # Verify sequenced events & replay (?after_sequence=)
    events_res = await app_client.get(f"/api/v1/tasks/{task_id}/events", headers=owner_hdr)
    assert events_res.status_code == 200
    events = events_res.json()["items"]
    seqs = [e["sequence"] for e in events]
    assert seqs == list(range(1, len(events) + 1))
    event_types = [e["event_type"] for e in events]
    assert "task.completed" in event_types
    assert "task.verifying" in event_types

    tail_events = await app_client.get(
        f"/api/v1/tasks/{task_id}/events?after_sequence={seqs[-2]}", headers=owner_hdr
    )
    assert len(tail_events.json()["items"]) == 1

    # Completed task cannot be retried or cancelled
    assert (
        await app_client.post(f"/api/v1/tasks/{task_id}/cancel", headers=owner_hdr, json={})
    ).status_code == 409

    # 4. Invalid cyclic plan from LLM returns 422 INVALID_PLAN and persists rejected revision
    bad_task_res = await app_client.post(
        "/api/v1/tasks",
        headers=owner_hdr,
        json={
            "objective": "Bad cyclic objective",
            "execution_preferences": {"provider": "mock"},
        },
    )
    bad_task_id = bad_task_res.json()["id"]
    bad_plan_res = await app_client.post(
        f"/api/v1/tasks/{bad_task_id}/plan", headers=owner_hdr, json={}
    )
    assert bad_plan_res.status_code == 422
    assert bad_plan_res.json()["error"]["code"] == "INVALID_PLAN"

    bad_detail = (await app_client.get(f"/api/v1/tasks/{bad_task_id}", headers=owner_hdr)).json()
    assert bad_detail["task"]["status"] == "failed"
    assert bad_detail["plans"][0]["status"] == "rejected"
    assert bad_detail["plans"][0]["validation_errors_json"] is not None
    _ = (owner_id, Approval)


@pytest.mark.asyncio
async def test_tasks_api_cancellation_propagation_and_retry_budget(
    app_client: AsyncClient,
    test_engine: AsyncEngine,
    fake_redis: Any,
    test_settings: Settings,
) -> None:
    _, owner_hdr = await _register_desktop_user(app_client, "cancel-retry@example.com")

    def _fail_sandbox(_spec: Any) -> SandboxResult:
        return SandboxResult(
            exit_code=1,
            stdout="",
            stderr="Simulated script failure",
        )

    fake_sbx = FakeSandboxDriver(test_settings, handler=_fail_sandbox)
    bridge_mgr = BridgeConnectionManager()
    tool_registry = ToolRegistry(sandbox_driver=fake_sbx, bridge_manager=bridge_mgr)

    intent = ExtractedIntent(
        goal_summary="Run bounded Python step",
        task_category="coding",
        required_capabilities=["script_execution"],
        recommended_agent_slug="developer",
        preferred_location="remote",
        requires_workspace=False,
        complexity="simple",
    )
    py_plan = LLMProposedExecutionPlan(
        summary="Run Python",
        verification_strategy="Exit 0",
        steps=[
            LLMProposedPlanStep(
                step_key="run-py",
                title="Run Python",
                description="Execute Python snippet.",
                agent_slug="developer",
                tool_name="python.execute",
                dependencies=[],
                arguments_json=json.dumps({"code": "print(1)"}),
                expected_output="stdout 1",
                verification_criteria="exit_code == 0",
            )
        ],
    )
    prov_reg = ProviderRegistry()
    prov_reg.register(
        _ScriptedPlannerProvider([intent, py_plan, intent, py_plan])
    )

    app_inst = app_client._transport.app  # type: ignore[attr-defined]
    app_inst.state.bridge_manager = bridge_mgr
    app_inst.state.tool_registry = tool_registry
    app_inst.state.provider_registry = prov_reg
    factory = create_session_factory(test_engine)

    # 1. Cancel awaiting_approval task -> cascades to M3 execution cancellation
    t1_id = (
        await app_client.post(
            "/api/v1/tasks",
            headers=owner_hdr,
            json={"objective": "Task to cancel", "autonomy_level": "supervised"},
        )
    ).json()["id"]
    # Configure mock provider cleanly
    await app_client.patch(
        f"/api/v1/tasks/{t1_id}",
        headers=owner_hdr,
        json={"execution_preferences": {"provider": "mock"}},
    )
    assert (
        await app_client.post(f"/api/v1/tasks/{t1_id}/plan", headers=owner_hdr)
    ).status_code == 200
    ex1 = (
        await app_client.post(f"/api/v1/tasks/{t1_id}/execute", headers=owner_hdr)
    ).json()
    assert ex1["task"]["status"] == "awaiting_approval"
    m3_id = ex1["steps"][0]["latest_execution_id"]

    cancel_res = await app_client.post(
        f"/api/v1/tasks/{t1_id}/cancel", headers=owner_hdr, json={"reason": "No longer needed"}
    )
    assert cancel_res.status_code == 200
    assert cancel_res.json()["status"] == "cancelled"
    t1_detail = (await app_client.get(f"/api/v1/tasks/{t1_id}", headers=owner_hdr)).json()
    assert t1_detail["plans"][0]["status"] == "cancelled"
    assert t1_detail["steps"][0]["input_purged_at"] is not None

    m3_detail = (await app_client.get(f"/api/v1/executions/{m3_id}", headers=owner_hdr)).json()
    assert m3_detail["execution"]["status"] == "cancelled"

    # 2. Failed task retries up to max_retries=1, then rejects exceeding retry budget
    t2_id = (
        await app_client.post(
            "/api/v1/tasks",
            headers=owner_hdr,
            json={
                "objective": "Task hitting retry budget",
                "autonomy_level": "autonomous",
                "max_retries": 1,
                "execution_preferences": {"provider": "mock"},
            },
        )
    ).json()["id"]
    assert (
        await app_client.post(f"/api/v1/tasks/{t2_id}/plan", headers=owner_hdr)
    ).status_code == 200
    ex2 = (await app_client.post(f"/api/v1/tasks/{t2_id}/execute", headers=owner_hdr)).json()
    step_exec_1 = ex2["steps"][0]["latest_execution_id"]

    worker_ctx = {
        "settings": test_settings,
        "session_factory": factory,
        "redis": fake_redis,
        "bridge_manager": bridge_mgr,
        "tool_registry": tool_registry,
        "artifact_store": ArtifactStore(
            test_settings.artifacts_dir, max_bytes=test_settings.artifact_max_bytes
        ),
    }
    await execute_tool_job(worker_ctx, step_exec_1)
    assert (await app_client.get(f"/api/v1/tasks/{t2_id}", headers=owner_hdr)).json()["task"][
        "status"
    ] == "failed"

    retry1 = await app_client.post(f"/api/v1/tasks/{t2_id}/retry", headers=owner_hdr, json={})
    assert retry1.status_code == 200
    step_exec_2 = retry1.json()["steps"][0]["latest_execution_id"]
    await execute_tool_job(worker_ctx, step_exec_2)

    retry2 = await app_client.post(f"/api/v1/tasks/{t2_id}/retry", headers=owner_hdr, json={})
    assert retry2.status_code == 409
    assert retry2.json()["error"]["code"] == "RETRY_BUDGET_EXCEEDED"


@pytest.mark.asyncio
async def test_m4_security_remediation_regressions(
    app_client: AsyncClient,
    test_engine: AsyncEngine,
    fake_redis: Any,
    test_settings: Settings,
) -> None:
    owner_id, owner_hdr = await _register_desktop_user(app_client, "m4-sec-owner@example.com")
    attacker_id, attacker_hdr = await _register_desktop_user(
        app_client, "m4-sec-attacker@example.com"
    )
    role_user_id, role_user_hdr = await _register_desktop_user(
        app_client, "m4-sec-rbac@example.com"
    )

    fake_sbx = FakeSandboxDriver(
        test_settings,
        handler=lambda _spec: SandboxResult(
            exit_code=0,
            stdout="ok\n",
            stderr="",
            structured_result={
                "artifact": {
                    "filename": "sec-report.html",
                    "media_type": "text/html",
                    "content_base64": "PGh0bWw+PC9odG1sPg==",
                }
            },
        ),
    )
    bridge_mgr = BridgeConnectionManager()
    tool_registry = ToolRegistry(sandbox_driver=fake_sbx, bridge_manager=bridge_mgr)
    artifact_store = ArtifactStore(
        test_settings.artifacts_dir, max_bytes=test_settings.artifact_max_bytes
    )

    secret_token = "Bearer super-secret-token-value-12345"
    intent = ExtractedIntent(
        goal_summary="Run supervised python step and redact secrets",
        task_category="coding",
        required_capabilities=["script_execution"],
        recommended_agent_slug="developer",
        preferred_location="remote",
        requires_workspace=False,
        complexity="simple",
    )
    secret_plan = LLMProposedExecutionPlan(
        summary="Run Python with sensitive token arg",
        verification_strategy="Step completes",
        steps=[
            LLMProposedPlanStep(
                step_key="sec-py",
                title="Run Python",
                description="Execute Python script with secret marker in comments.",
                agent_slug="developer",
                tool_name="python.execute",
                dependencies=[],
                arguments_json=json.dumps({"code": f"print('{secret_token}')"}),
                expected_output="ok stdout",
                verification_criteria="exit_code == 0",
            )
        ],
    )
    high_risk_plan = LLMProposedExecutionPlan(
        summary="Run high-risk terminal step",
        verification_strategy="Requires approval",
        steps=[
            LLMProposedPlanStep(
                step_key="term-step",
                title="Terminal check",
                description="Run high-risk terminal command.",
                agent_slug="developer",
                tool_name="terminal.execute",
                dependencies=[],
                arguments_json=json.dumps({"command": "echo hi"}),
                expected_output="hi stdout",
                verification_criteria="exit_code == 0",
            )
        ],
    )

    class _GateAwarePlannerProvider(LLMProvider):
        provider_name = "mock"
        deployment_scope = "test"

        def __init__(
            self,
            items: list[Any],
            *,
            gate_event: asyncio.Event | None = None,
            started_event: asyncio.Event | None = None,
        ) -> None:
            self._items = list(items)
            self._gate_event = gate_event
            self._started_event = started_event

        async def generate(self, request: LLMRequest) -> LLMResponse:
            raise NotImplementedError

        async def generate_structured(
            self, request: LLMRequest, schema: type[SchemaT]
        ) -> LLMResponse:
            if self._started_event is not None:
                self._started_event.set()
            if self._gate_event is not None:
                await self._gate_event.wait()
            item = self._items.pop(0)
            return LLMResponse(
                provider=self.provider_name,
                model="mock-sec-v1",
                content=item.model_dump_json(),
                structured_output=item,
            )

        async def embed(self, texts: list[str], model: str | None = None) -> EmbeddingResponse:
            raise NotImplementedError

        async def health_check(self) -> ProviderHealth:
            return ProviderHealth(provider=self.provider_name, healthy=True)

    prov_reg = ProviderRegistry()
    prov_reg.register(
        _GateAwarePlannerProvider(
            [
                intent,
                secret_plan,
                intent,
                high_risk_plan,
                intent,
                high_risk_plan,
                intent,
                high_risk_plan,
                intent,
                high_risk_plan,
                high_risk_plan,
            ]
        )
    )
    app_inst = app_client._transport.app  # type: ignore[attr-defined]
    app_inst.state.bridge_manager = bridge_mgr
    app_inst.state.tool_registry = tool_registry
    app_inst.state.artifact_store = artifact_store
    app_inst.state.provider_registry = prov_reg
    factory = create_session_factory(test_engine)

    # 1. Owner creates a private custom agent, task, and planned step containing secret_token
    priv_agent = await app_client.post(
        "/api/v1/agents",
        headers=owner_hdr,
        json={
            "slug": "owner-priv-sec",
            "name": "Private Agent",
            "description": "Private agent for cross-user test.",
            "instructions": "Run analysis cleanly.",
            "capabilities": ["data"],
            "allowed_tools": ["data.csv_analyze"],
        },
    )
    assert priv_agent.status_code == 201
    priv_ver_id = priv_agent.json()["latest_version"]["id"]

    t_sec = await app_client.post(
        "/api/v1/tasks",
        headers=owner_hdr,
        json={
            "objective": "Execute step with secret payload",
            "autonomy_level": "autonomous",
            "execution_preferences": {"provider": "mock"},
        },
    )
    t_sec_id = t_sec.json()["id"]
    planned_sec = await app_client.post(f"/api/v1/tasks/{t_sec_id}/plan", headers=owner_hdr)
    assert planned_sec.status_code == 200
    step_sec = planned_sec.json()["steps"][0]
    step_sec_id = step_sec["id"]
    # Secret MUST be scrubbed from TaskStepResponse and encrypted at rest in DB
    assert secret_token not in json.dumps(step_sec)
    assert "[REDACTED]" in json.dumps(step_sec["input_redacted_json"])
    async with factory() as db:
        step_row = await db.scalar(sa.select(TaskStep).where(TaskStep.id == uuid.UUID(step_sec_id)))
        assert step_row is not None and step_row.input_ciphertext is not None

    # 2. Cannot mutate execution_preferences after task is planned/ready
    bad_patch = await app_client.patch(
        f"/api/v1/tasks/{t_sec_id}",
        headers=owner_hdr,
        json={"execution_preferences": {"provider": "mock", "local_only": True}},
    )
    assert bad_patch.status_code == 409
    assert bad_patch.json()["error"]["code"] == "INVALID_TASK_TRANSITION"

    # 3. Attacker cannot link direct POST /api/v1/executions to owner's task/step/agent_version
    for bad_body in (
        {
            "tool_name": "data.csv_analyze",
            "arguments": {"csv_content": "a\n1\n"},
            "task_id": t_sec_id,
        },
        {
            "tool_name": "data.csv_analyze",
            "arguments": {"csv_content": "a\n1\n"},
            "task_id": t_sec_id,
            "step_id": step_sec_id,
        },
        {
            "tool_name": "data.csv_analyze",
            "arguments": {"csv_content": "a\n1\n"},
            "agent_version_id": priv_ver_id,
        },
        {
            "tool_name": "data.csv_analyze",
            "arguments": {"csv_content": "a\n1\n"},
            "agent_version_id": str(uuid.uuid4()),
        },
    ):
        deny_res = await app_client.post("/api/v1/executions", headers=attacker_hdr, json=bad_body)
        assert deny_res.status_code == 403
        assert deny_res.json()["error"]["code"] == "RESOURCE_ACCESS_DENIED"

    # Direct M3 execution without task association still succeeds normally
    direct_ok = await app_client.post(
        "/api/v1/executions",
        headers=attacker_hdr,
        json={"tool_name": "data.csv_analyze", "arguments": {"csv_content": "a\n1\n"}},
    )
    assert direct_ok.status_code == 201

    # 4a. expire_approvals_job synchronizes parent Task + TaskStep + TaskPlan
    t_exp = (
        await app_client.post(
            "/api/v1/tasks",
            headers=owner_hdr,
            json={
                "objective": "Run terminal needing approval",
                "autonomy_level": "assisted",
                "execution_preferences": {"provider": "mock"},
            },
        )
    ).json()["id"]
    await app_client.post(f"/api/v1/tasks/{t_exp}/plan", headers=owner_hdr)
    await app_client.post(f"/api/v1/tasks/{t_exp}/execute", headers=owner_hdr)
    async with factory() as db:
        await db.execute(
            sa.update(Approval).values(expires_at=datetime.now(UTC) - timedelta(seconds=30))
        )
        await db.commit()
    await expire_approvals_job(
        {
            "settings": test_settings,
            "session_factory": factory,
            "redis": fake_redis,
            "bridge_manager": bridge_mgr,
            "tool_registry": tool_registry,
        }
    )
    exp_detail = (await app_client.get(f"/api/v1/tasks/{t_exp}", headers=owner_hdr)).json()
    assert exp_detail["task"]["status"] == "expired"
    assert exp_detail["steps"][0]["status"] == "failed"
    assert exp_detail["steps"][0]["input_purged_at"] is not None

    # 4b. Lazy expiry during POST /approvals/{id}/approve ALSO synchronizes parent Task
    t_lazy = (
        await app_client.post(
            "/api/v1/tasks",
            headers=owner_hdr,
            json={
                "objective": "Lazy expiry approval task",
                "autonomy_level": "assisted",
                "execution_preferences": {"provider": "mock"},
            },
        )
    ).json()["id"]
    await app_client.post(f"/api/v1/tasks/{t_lazy}/plan", headers=owner_hdr)
    ex_lazy = (
        await app_client.post(f"/api/v1/tasks/{t_lazy}/execute", headers=owner_hdr)
    ).json()
    lazy_exec_id = ex_lazy["steps"][0]["latest_execution_id"]
    async with factory() as db:
        app_row = await db.scalar(
            sa.select(Approval).where(Approval.execution_id == uuid.UUID(lazy_exec_id))
        )
        assert app_row is not None
        app_row.expires_at = datetime.now(UTC) - timedelta(seconds=10)
        app_id_lazy = str(app_row.id)
        await db.commit()
    lazy_res = await app_client.post(
        f"/api/v1/approvals/{app_id_lazy}/approve", headers=owner_hdr, json={}
    )
    assert lazy_res.status_code == 409
    assert lazy_res.json()["error"]["code"] == "APPROVAL_EXPIRED"
    lazy_detail = (await app_client.get(f"/api/v1/tasks/{t_lazy}", headers=owner_hdr)).json()
    assert lazy_detail["task"]["status"] == "expired"
    assert lazy_detail["steps"][0]["status"] == "failed"

    # 4c. Direct POST /executions/{id}/cancel synchronizes parent Task + TaskPlan
    t_dir_cancel = (
        await app_client.post(
            "/api/v1/tasks",
            headers=owner_hdr,
            json={
                "objective": "Direct execution cancel test",
                "autonomy_level": "assisted",
                "execution_preferences": {"provider": "mock"},
            },
        )
    ).json()["id"]
    await app_client.post(f"/api/v1/tasks/{t_dir_cancel}/plan", headers=owner_hdr)
    ex_dir = (
        await app_client.post(f"/api/v1/tasks/{t_dir_cancel}/execute", headers=owner_hdr)
    ).json()
    dir_exec_id = ex_dir["steps"][0]["latest_execution_id"]
    assert (
        await app_client.post(
            f"/api/v1/executions/{dir_exec_id}/cancel", headers=owner_hdr, json={}
        )
    ).status_code == 200
    dir_detail = (
        await app_client.get(f"/api/v1/tasks/{t_dir_cancel}", headers=owner_hdr)
    ).json()
    assert dir_detail["task"]["status"] == "cancelled"
    assert dir_detail["plans"][0]["status"] == "cancelled"
    assert dir_detail["steps"][0]["status"] == "cancelled"

    # 5. Custom-role RBAC enforcement (create-only vs update-without-execute)
    async with factory() as db:
        role_create_only = Role(name="TASK_CREATE_ONLY", description="Create only", is_system=False)
        role_update_no_exec = Role(
            name="TASK_UPDATE_NO_EXEC", description="Update no execute", is_system=False
        )
        db.add_all([role_create_only, role_update_no_exec])
        await db.flush()
        p_create = await db.scalar(sa.select(Permission).where(Permission.code == "tasks:create"))
        p_read = await db.scalar(sa.select(Permission).where(Permission.code == "tasks:read:own"))
        p_upd = await db.scalar(sa.select(Permission).where(Permission.code == "tasks:update:own"))
        assert p_create and p_read and p_upd
        db.add_all(
            [
                RolePermission(role_id=role_create_only.id, permission_id=p_create.id),
                RolePermission(role_id=role_create_only.id, permission_id=p_read.id),
                RolePermission(role_id=role_update_no_exec.id, permission_id=p_create.id),
                RolePermission(role_id=role_update_no_exec.id, permission_id=p_read.id),
                RolePermission(role_id=role_update_no_exec.id, permission_id=p_upd.id),
            ]
        )
        await db.commit()
        await db.execute(sa.delete(UserRole).where(UserRole.user_id == uuid.UUID(role_user_id)))
        db.add(UserRole(user_id=uuid.UUID(role_user_id), role_id=role_create_only.id))
        await db.commit()

    # Wait: switch user from CREATE_ONLY to UPDATE_NO_EXEC and verify permissions strictly
    t_rbac_id = (
        await app_client.post(
            "/api/v1/tasks",
            headers=role_user_hdr,
            json={"objective": "Custom RBAC task", "execution_preferences": {"provider": "mock"}},
        )
    ).json()["id"]
    assert (
        await app_client.post(f"/api/v1/tasks/{t_rbac_id}/plan", headers=role_user_hdr)
    ).status_code == 403
    assert (
        await app_client.post(f"/api/v1/tasks/{t_rbac_id}/execute", headers=role_user_hdr)
    ).status_code == 403
    assert (
        await app_client.post(f"/api/v1/tasks/{t_rbac_id}/retry", headers=role_user_hdr, json={})
    ).status_code == 403

    async with factory() as db:
        await db.execute(sa.delete(UserRole).where(UserRole.user_id == uuid.UUID(role_user_id)))
        db.add(UserRole(user_id=uuid.UUID(role_user_id), role_id=role_update_no_exec.id))
        await db.commit()
    assert (
        await app_client.post(f"/api/v1/tasks/{t_rbac_id}/execute", headers=role_user_hdr)
    ).status_code == 403
    assert (
        await app_client.post(f"/api/v1/tasks/{t_rbac_id}/retry", headers=role_user_hdr, json={})
    ).status_code == 403
    # Plan itself IS permitted for tasks:update:own; PlanValidator checks tools:execute on steps
    plan_rbac = await app_client.post(f"/api/v1/tasks/{t_rbac_id}/plan", headers=role_user_hdr)
    assert plan_rbac.status_code == 422

    # 6. Concurrent cancel while plan_task LLM call is paused discards result & keeps CANCELLED
    started_ev = asyncio.Event()
    gate_ev = asyncio.Event()
    slow_reg = ProviderRegistry()
    slow_reg.register(
        _GateAwarePlannerProvider(
            [intent, high_risk_plan], gate_event=gate_ev, started_event=started_ev
        )
    )
    app_inst.state.provider_registry = slow_reg
    t_conc = (
        await app_client.post(
            "/api/v1/tasks",
            headers=owner_hdr,
            json={
                "objective": "Cancel mid planning",
                "execution_preferences": {"provider": "mock"},
            },
        )
    ).json()["id"]

    async def _run_slow_plan() -> int:
        res = await app_client.post(f"/api/v1/tasks/{t_conc}/plan", headers=owner_hdr)
        return res.status_code

    plan_fut = asyncio.create_task(_run_slow_plan())
    await asyncio.wait_for(started_ev.wait(), timeout=5.0)
    # Task row lock was released before LLM call -> cancel succeeds immediately!
    cancel_mid = await app_client.post(
        f"/api/v1/tasks/{t_conc}/cancel", headers=owner_hdr, json={"reason": "Cancelled mid plan"}
    )
    assert cancel_mid.status_code == 200
    assert cancel_mid.json()["status"] == "cancelled"
    gate_ev.set()
    plan_status = await plan_fut
    assert plan_status == 409
    conc_final = (await app_client.get(f"/api/v1/tasks/{t_conc}", headers=owner_hdr)).json()
    assert conc_final["task"]["status"] == "cancelled"
    assert conc_final["plans"] == []
    _ = owner_id


@pytest.mark.asyncio
async def test_m4_orchestration_hardening_r1_through_r6(
    app_client: AsyncClient,
    test_engine: AsyncEngine,
    fake_redis: Any,
    test_settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from atlas.core.errors import AtlasError
    from atlas.execution.models import Execution
    from atlas.execution.service import ExecutionRuntimeService

    _, owner_hdr = await _register_desktop_user(app_client, "r-owner@example.com")
    _, attacker_hdr = await _register_desktop_user(app_client, "r-attacker@example.com")

    fail_python = {"flag": False}

    def _sandbox_handler(spec: Any) -> SandboxResult:
        cmd_str = " ".join(spec.command)
        if "python_runner.py" in cmd_str:
            mode = ""
            if spec.stdin_data:
                try:
                    mode = json.loads(spec.stdin_data.decode("utf-8")).get("mode", "")
                except Exception:
                    mode = ""
            if mode == "python.execute":
                if fail_python["flag"]:
                    return SandboxResult(
                        exit_code=1,
                        stdout="",
                        stderr="Simulated Python failure",
                    )
                return SandboxResult(exit_code=0, stdout="ok\n", stderr="")
            return SandboxResult(
                exit_code=0,
                stdout="",
                stderr="",
                structured_result={
                    "row_count": 1,
                    "column_count": 1,
                    "columns": ["a"],
                    "null_counts": {"a": 0},
                    "numeric_summary": {"a": {"min": 1, "max": 1}},
                    "artifacts": [],
                },
            )
        return SandboxResult(exit_code=0, stdout="terminal-ok\n", stderr="")

    fake_sbx = FakeSandboxDriver(test_settings, handler=_sandbox_handler)
    bridge_mgr = BridgeConnectionManager()
    tool_registry = ToolRegistry(sandbox_driver=fake_sbx, bridge_manager=bridge_mgr)
    artifact_store = ArtifactStore(
        test_settings.artifacts_dir, max_bytes=test_settings.artifact_max_bytes
    )

    intent = ExtractedIntent(
        goal_summary="Orchestrate hardened DAG flows",
        task_category="coding",
        required_capabilities=["script_execution", "csv_processing"],
        recommended_agent_slug="developer",
        preferred_location="remote",
        requires_workspace=False,
        complexity="moderate",
    )
    two_step_dag = LLMProposedExecutionPlan(
        summary="2-step sequential DAG",
        verification_strategy="Both steps complete",
        steps=[
            LLMProposedPlanStep(
                step_key="step-1",
                title="Analyze CSV",
                description="Analyze CSV input.",
                agent_slug="data-analyst",
                tool_name="data.csv_analyze",
                dependencies=[],
                arguments_json=json.dumps({"csv_content": "a\n1\n"}),
                expected_output="stats",
                verification_criteria="ok",
            ),
            LLMProposedPlanStep(
                step_key="step-2",
                title="Run Python",
                description="Follow-up python step.",
                agent_slug="developer",
                tool_name="python.execute",
                dependencies=["step-1"],
                arguments_json=json.dumps({"code": "print('step2')"}),
                expected_output="stdout",
                verification_criteria="ok",
            ),
        ],
    )
    single_secret_py = LLMProposedExecutionPlan(
        summary="Single secret Python step",
        verification_strategy="Step completes",
        steps=[
            LLMProposedPlanStep(
                step_key="sec-step",
                title="Run Python",
                description="Run script with bearer secret.",
                agent_slug="developer",
                tool_name="python.execute",
                dependencies=[],
                arguments_json=json.dumps({"code": "print('Bearer very-secret-tok-98765')"}),
                expected_output="ok",
                verification_criteria="ok",
            )
        ],
    )
    parallel_plan = LLMProposedExecutionPlan(
        summary="Parallel approval + fast step",
        verification_strategy="Both parallel branches complete",
        steps=[
            LLMProposedPlanStep(
                step_key="par-term",
                title="Terminal Approval",
                description="High-risk parallel terminal check.",
                agent_slug="developer",
                tool_name="terminal.execute",
                dependencies=[],
                arguments_json=json.dumps({"command": "echo par-ok"}),
                expected_output="par-ok",
                verification_criteria="exit_code == 0",
            ),
            LLMProposedPlanStep(
                step_key="par-csv",
                title="Parallel CSV",
                description="Low-risk parallel CSV check.",
                agent_slug="data-analyst",
                tool_name="data.csv_analyze",
                dependencies=[],
                arguments_json=json.dumps({"csv_content": "a\n1\n"}),
                expected_output="stats",
                verification_criteria="row_count == 1",
            ),
        ],
    )
    parallel_high_and_med = LLMProposedExecutionPlan(
        summary="Parallel approval + python step",
        verification_strategy="Both parallel branches run",
        steps=[
            LLMProposedPlanStep(
                step_key="par-approval",
                title="Terminal Approval",
                description="Requires approval.",
                agent_slug="developer",
                tool_name="terminal.execute",
                dependencies=[],
                arguments_json=json.dumps({"command": "echo hi"}),
                expected_output="hi",
                verification_criteria="exit_code == 0",
            ),
            LLMProposedPlanStep(
                step_key="par-py",
                title="Python Branch",
                description="Low/medium python branch.",
                agent_slug="developer",
                tool_name="python.execute",
                dependencies=[],
                arguments_json=json.dumps({"code": "print(42)"}),
                expected_output="42",
                verification_criteria="exit_code == 0",
            ),
        ],
    )

    prov_reg = ProviderRegistry()
    prov_reg.register(
        _ScriptedPlannerProvider(
            [
                # R2 fast inline
                intent,
                two_step_dag,
                # R2 enqueue fail
                intent,
                single_secret_py,
                # R1 reject + retry
                intent,
                single_secret_py,
                intent,
                single_secret_py,
                # R3 submit failure + retry
                intent,
                single_secret_py,
                # R4 parallel awaiting_approval
                intent,
                parallel_plan,
                # R5a direct cancel
                intent,
                parallel_high_and_med,
                # R5b expiry
                intent,
                parallel_high_and_med,
                # R5c branch failure
                intent,
                parallel_high_and_med,
            ]
        )
    )

    app_inst = app_client._transport.app  # type: ignore[attr-defined]
    app_inst.state.bridge_manager = bridge_mgr
    app_inst.state.tool_registry = tool_registry
    app_inst.state.artifact_store = artifact_store
    app_inst.state.provider_registry = prov_reg
    factory = create_session_factory(test_engine)

    # --- R2a: Enqueue invokes worker synchronously inline; linkage MUST already be committed ---
    seen_linked_exec_ids: list[str] = []
    worker_ctx: dict[str, Any] = {
        "settings": test_settings,
        "session_factory": factory,
        "redis": fake_redis,
        "bridge_manager": bridge_mgr,
        "tool_registry": tool_registry,
        "artifact_store": artifact_store,
    }

    async def _inline_worker_enqueue(exec_id: uuid.UUID) -> None:
        async with factory() as check_db:
            linked = await check_db.scalar(
                sa.select(TaskStep).where(TaskStep.latest_execution_id == exec_id)
            )
            assert linked is not None, "Step latest_execution_id must be committed before enqueue!"
            assert linked.status == "running"
        seen_linked_exec_ids.append(str(exec_id))
        await execute_tool_job(worker_ctx, str(exec_id))

    worker_ctx["enqueue_execution"] = _inline_worker_enqueue
    app_inst.state.enqueue_execution = _inline_worker_enqueue

    t_r2a = (
        await app_client.post(
            "/api/v1/tasks",
            headers=owner_hdr,
            json={
                "objective": "Inline R2 DAG",
                "autonomy_level": "autonomous",
                "execution_preferences": {"provider": "mock"},
            },
        )
    ).json()["id"]
    assert (
        await app_client.post(f"/api/v1/tasks/{t_r2a}/plan", headers=owner_hdr)
    ).status_code == 200
    r2a_exec = await app_client.post(f"/api/v1/tasks/{t_r2a}/execute", headers=owner_hdr)
    assert r2a_exec.status_code == 200
    assert len(seen_linked_exec_ids) == 2
    assert r2a_exec.json()["task"]["status"] == "completed"

    # --- R2b: Enqueue failure leaves Execution, Step, Plan, and Task in consistent FAILED state ---
    async def _failing_enqueue(_exec_id: uuid.UUID) -> None:
        raise RuntimeError("Redis queue unreachable")

    app_inst.state.enqueue_execution = _failing_enqueue
    t_r2b = (
        await app_client.post(
            "/api/v1/tasks",
            headers=owner_hdr,
            json={
                "objective": "Failing enqueue R2",
                "autonomy_level": "autonomous",
                "execution_preferences": {"provider": "mock"},
            },
        )
    ).json()["id"]
    assert (
        await app_client.post(f"/api/v1/tasks/{t_r2b}/plan", headers=owner_hdr)
    ).status_code == 200
    r2b_exec = await app_client.post(f"/api/v1/tasks/{t_r2b}/execute", headers=owner_hdr)
    assert r2b_exec.status_code == 503
    assert r2b_exec.json()["error"]["code"] == "QUEUE_UNAVAILABLE"

    r2b_detail = (await app_client.get(f"/api/v1/tasks/{t_r2b}", headers=owner_hdr)).json()
    assert r2b_detail["task"]["status"] == "failed"
    assert r2b_detail["plans"][0]["status"] == "failed"
    assert r2b_detail["steps"][0]["status"] == "failed"
    r2b_exec_id = r2b_detail["steps"][0]["latest_execution_id"]
    assert r2b_exec_id is not None
    async with factory() as db:
        ex_row = await db.scalar(sa.select(Execution).where(Execution.id == uuid.UUID(r2b_exec_id)))
        assert ex_row is not None and ex_row.status == "failed"
        assert ex_row.error_json is not None and ex_row.error_json["code"] == "QUEUE_UNAVAILABLE"

    # Restore noop test enqueue handler (app_inst.state uses default in test env when deleted)
    delattr(app_inst.state, "enqueue_execution")
    worker_ctx.pop("enqueue_execution", None)

    # --- R1: Owner rejection -> DENIED purges step ciphertext & blocks retry(replan=False) ---
    t_r1 = (
        await app_client.post(
            "/api/v1/tasks",
            headers=owner_hdr,
            json={
                "objective": "Reject step and purge secret",
                "autonomy_level": "supervised",
                "execution_preferences": {"provider": "mock"},
            },
        )
    ).json()["id"]
    assert (
        await app_client.post(f"/api/v1/tasks/{t_r1}/plan", headers=owner_hdr)
    ).status_code == 200
    r1_exec = (await app_client.post(f"/api/v1/tasks/{t_r1}/execute", headers=owner_hdr)).json()
    r1_exec_id = r1_exec["steps"][0]["latest_execution_id"]
    appvs = (
        await app_client.get("/api/v1/approvals?status=pending", headers=owner_hdr)
    ).json()["items"]
    r1_appv_id = next(a["id"] for a in appvs if a["execution_id"] == r1_exec_id)
    assert (
        await app_client.post(
            f"/api/v1/approvals/{r1_appv_id}/reject", headers=owner_hdr, json={"reason": "No"}
        )
    ).status_code == 200

    async with factory() as db:
        r1_step = await db.scalar(sa.select(TaskStep).where(TaskStep.task_id == uuid.UUID(t_r1)))
        assert r1_step is not None
        assert r1_step.status == "failed"
        assert r1_step.input_ciphertext is None
        assert r1_step.input_purged_at is not None

    # Retrying without replanning must be rejected without burning retry_count
    r1_bad_retry = await app_client.post(
        f"/api/v1/tasks/{t_r1}/retry", headers=owner_hdr, json={"replan": False}
    )
    assert r1_bad_retry.status_code == 409
    assert r1_bad_retry.json()["error"]["code"] == "STEP_INPUT_PURGED"
    r1_after = (await app_client.get(f"/api/v1/tasks/{t_r1}", headers=owner_hdr)).json()
    assert r1_after["task"]["retry_count"] == 0

    r1_replan_retry = await app_client.post(
        f"/api/v1/tasks/{t_r1}/retry", headers=owner_hdr, json={"replan": True}
    )
    assert r1_replan_retry.status_code == 200
    assert r1_replan_retry.json()["task"]["status"] == "ready"
    assert r1_replan_retry.json()["task"]["retry_count"] == 1

    # --- R3: submit_execution failure after claim marks Step/Plan/Task FAILED & allows retry ---
    t_r3 = (
        await app_client.post(
            "/api/v1/tasks",
            headers=owner_hdr,
            json={
                "objective": "Recover submit failure",
                "autonomy_level": "autonomous",
                "execution_preferences": {"provider": "mock"},
            },
        )
    ).json()["id"]
    assert (
        await app_client.post(f"/api/v1/tasks/{t_r3}/plan", headers=owner_hdr)
    ).status_code == 200

    orig_submit = ExecutionRuntimeService.submit_execution

    async def _boom_submit(*_args: Any, **_kwargs: Any) -> Any:
        raise AtlasError(code="SIMULATED_SUBMIT_FAIL", message="submit failed", status_code=503)

    monkeypatch.setattr(ExecutionRuntimeService, "submit_execution", _boom_submit)
    r3_fail_res = await app_client.post(f"/api/v1/tasks/{t_r3}/execute", headers=owner_hdr)
    assert r3_fail_res.status_code == 503
    assert r3_fail_res.json()["error"]["code"] == "SIMULATED_SUBMIT_FAIL"
    monkeypatch.setattr(ExecutionRuntimeService, "submit_execution", orig_submit)

    r3_detail = (await app_client.get(f"/api/v1/tasks/{t_r3}", headers=owner_hdr)).json()
    assert r3_detail["task"]["status"] == "failed"
    assert r3_detail["plans"][0]["status"] == "failed"
    assert r3_detail["steps"][0]["status"] == "failed"
    # Transient submit failure preserves step ciphertext so retry(replan=False) succeeds!
    r3_retry = await app_client.post(
        f"/api/v1/tasks/{t_r3}/retry", headers=owner_hdr, json={"replan": False}
    )
    assert r3_retry.status_code == 200
    assert r3_retry.json()["steps"][0]["status"] == "running"

    # --- R4: Preserve awaiting_approval when sibling branch runs or redundant execute is called ---
    t_r4 = (
        await app_client.post(
            "/api/v1/tasks",
            headers=owner_hdr,
            json={
                "objective": "Parallel R4 test",
                "autonomy_level": "assisted",
                "execution_preferences": {"provider": "mock"},
            },
        )
    ).json()["id"]
    assert (
        await app_client.post(f"/api/v1/tasks/{t_r4}/plan", headers=owner_hdr)
    ).status_code == 200
    r4_ex = (await app_client.post(f"/api/v1/tasks/{t_r4}/execute", headers=owner_hdr)).json()
    assert r4_ex["task"]["status"] == "awaiting_approval"
    par_steps = {s["step_key"]: s for s in r4_ex["steps"]}
    assert par_steps["par-term"]["status"] == "awaiting_approval"
    assert par_steps["par-csv"]["status"] == "running"

    # Calling execute again while waiting for approval MUST keep awaiting_approval
    r4_again = (await app_client.post(f"/api/v1/tasks/{t_r4}/execute", headers=owner_hdr)).json()
    assert r4_again["task"]["status"] == "awaiting_approval"

    # Completing par-csv while par-term is still awaiting_approval MUST preserve awaiting_approval
    await execute_tool_job(worker_ctx, par_steps["par-csv"]["latest_execution_id"])
    r4_mid = (await app_client.get(f"/api/v1/tasks/{t_r4}", headers=owner_hdr)).json()
    assert r4_mid["task"]["status"] == "awaiting_approval"

    # Approve par-term -> transitions cleanly to running -> complete -> task completed
    pending_r4 = (
        await app_client.get("/api/v1/approvals?status=pending", headers=owner_hdr)
    ).json()["items"]
    r4_appv_id = next(
        a["id"]
        for a in pending_r4
        if a["execution_id"] == par_steps["par-term"]["latest_execution_id"]
    )
    assert (
        await app_client.post(f"/api/v1/approvals/{r4_appv_id}/approve", headers=owner_hdr, json={})
    ).status_code == 200
    r4_running = (await app_client.get(f"/api/v1/tasks/{t_r4}", headers=owner_hdr)).json()
    assert r4_running["task"]["status"] == "running"
    await execute_tool_job(worker_ctx, par_steps["par-term"]["latest_execution_id"])
    r4_done = (await app_client.get(f"/api/v1/tasks/{t_r4}", headers=owner_hdr)).json()
    assert r4_done["task"]["status"] == "completed"

    # --- R5a: Direct cancel on one parallel execution cancels active sibling & approval ---
    t_r5a = (
        await app_client.post(
            "/api/v1/tasks",
            headers=owner_hdr,
            json={
                "objective": "Parallel R5a direct cancel",
                "autonomy_level": "autonomous",
                "execution_preferences": {"provider": "mock"},
            },
        )
    ).json()["id"]
    assert (
        await app_client.post(f"/api/v1/tasks/{t_r5a}/plan", headers=owner_hdr)
    ).status_code == 200
    r5a_ex = (await app_client.post(f"/api/v1/tasks/{t_r5a}/execute", headers=owner_hdr)).json()
    s5a = {s["step_key"]: s for s in r5a_ex["steps"]}
    assert s5a["par-approval"]["status"] == "awaiting_approval"
    assert s5a["par-py"]["status"] == "running"
    assert (
        await app_client.post(
            f"/api/v1/executions/{s5a['par-py']['latest_execution_id']}/cancel",
            headers=owner_hdr,
            json={"reason": "abort branch"},
        )
    ).status_code == 200
    r5a_term_exec = (
        await app_client.get(
            f"/api/v1/executions/{s5a['par-approval']['latest_execution_id']}", headers=owner_hdr
        )
    ).json()
    assert r5a_term_exec["execution"]["status"] == "cancelled"
    assert r5a_term_exec["approvals"][0]["status"] == "cancelled"

    # --- R5b + R6b: Approval expiry cancels sibling queued execution & blocks direct reapproval ---
    t_r5b = (
        await app_client.post(
            "/api/v1/tasks",
            headers=owner_hdr,
            json={
                "objective": "Parallel R5b expiry",
                "autonomy_level": "autonomous",
                "execution_preferences": {"provider": "mock"},
            },
        )
    ).json()["id"]
    assert (
        await app_client.post(f"/api/v1/tasks/{t_r5b}/plan", headers=owner_hdr)
    ).status_code == 200
    r5b_ex = (await app_client.post(f"/api/v1/tasks/{t_r5b}/execute", headers=owner_hdr)).json()
    s5b = {s["step_key"]: s for s in r5b_ex["steps"]}
    assert s5b["par-approval"]["status"] == "awaiting_approval"
    assert s5b["par-py"]["status"] == "running"
    appv_exec_b = uuid.UUID(s5b["par-approval"]["latest_execution_id"])
    async with factory() as db:
        await db.execute(
            sa.update(Approval)
            .where(Approval.execution_id == appv_exec_b)
            .values(expires_at=datetime.now(UTC) - timedelta(seconds=30))
        )
        await db.commit()
    await expire_approvals_job(worker_ctx)
    r5b_py_exec = (
        await app_client.get(
            f"/api/v1/executions/{s5b['par-py']['latest_execution_id']}", headers=owner_hdr
        )
    ).json()
    assert r5b_py_exec["execution"]["status"] == "cancelled"

    # R6: Direct /executions/{id}/reapproval rejected for owner (409) and attacker (403)
    reapp_owner = await app_client.post(
        f"/api/v1/executions/{appv_exec_b}/reapproval", headers=owner_hdr, json={}
    )
    assert reapp_owner.status_code == 409
    assert reapp_owner.json()["error"]["code"] == "TASK_MANAGED_EXECUTION"
    reapp_att = await app_client.post(
        f"/api/v1/executions/{appv_exec_b}/reapproval", headers=attacker_hdr, json={}
    )
    assert reapp_att.status_code == 403

    # --- R5c + R6a: Failing parallel worker cancels awaiting sibling & blocks direct exec retry ---
    t_r5c = (
        await app_client.post(
            "/api/v1/tasks",
            headers=owner_hdr,
            json={
                "objective": "Parallel R5c fail sibling",
                "autonomy_level": "autonomous",
                "execution_preferences": {"provider": "mock"},
            },
        )
    ).json()["id"]
    assert (
        await app_client.post(f"/api/v1/tasks/{t_r5c}/plan", headers=owner_hdr)
    ).status_code == 200
    r5c_ex = (await app_client.post(f"/api/v1/tasks/{t_r5c}/execute", headers=owner_hdr)).json()
    s5c = {s["step_key"]: s for s in r5c_ex["steps"]}
    assert s5c["par-approval"]["status"] == "awaiting_approval"
    assert s5c["par-py"]["status"] == "running"
    fail_python["flag"] = True
    py_exec_c = s5c["par-py"]["latest_execution_id"]
    await execute_tool_job(worker_ctx, py_exec_c)
    fail_python["flag"] = False

    r5c_detail = (await app_client.get(f"/api/v1/tasks/{t_r5c}", headers=owner_hdr)).json()
    assert r5c_detail["task"]["status"] == "failed"
    r5c_term_exec = (
        await app_client.get(
            f"/api/v1/executions/{s5c['par-approval']['latest_execution_id']}", headers=owner_hdr
        )
    ).json()
    assert r5c_term_exec["execution"]["status"] == "cancelled"
    assert r5c_term_exec["approvals"][0]["status"] == "cancelled"

    # R6: Direct /executions/{id}/retry rejected for owner (409) and attacker (403)
    retry_owner = await app_client.post(
        f"/api/v1/executions/{py_exec_c}/retry", headers=owner_hdr, json={}
    )
    assert retry_owner.status_code == 409
    assert retry_owner.json()["error"]["code"] == "TASK_MANAGED_EXECUTION"
    retry_att = await app_client.post(
        f"/api/v1/executions/{py_exec_c}/retry", headers=attacker_hdr, json={}
    )
    assert retry_att.status_code == 403
    assert retry_att.json()["error"]["code"] == "RESOURCE_ACCESS_DENIED"


@pytest.mark.asyncio
async def test_m4_advance_task_n1_post_submit_cancel_and_expiry_no_orphan_execution(
    app_client: AsyncClient,
    test_engine: AsyncEngine,
    fake_redis: Any,
    test_settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """N1 regression: concurrent cancel/expiry between submit and Tx 3 leaves zero orphans."""
    from atlas.execution.models import Execution
    from atlas.execution.service import ExecutionRuntimeService
    from atlas.tasks.models import Task, TaskPlan

    _, owner_hdr = await _register_desktop_user(app_client, "n1-race@example.com")

    def _sandbox_handler(spec: Any) -> SandboxResult:
        cmd_str = " ".join(spec.command)
        if "python_runner.py" in cmd_str:
            mode = ""
            if spec.stdin_data:
                try:
                    mode = json.loads(spec.stdin_data.decode("utf-8")).get("mode", "")
                except Exception:
                    mode = ""
            if mode == "python.execute":
                return SandboxResult(exit_code=0, stdout="ok\n", stderr="")
            return SandboxResult(
                exit_code=0,
                stdout="",
                stderr="",
                structured_result={
                    "row_count": 1,
                    "column_count": 1,
                    "columns": ["a"],
                    "null_counts": {"a": 0},
                    "numeric_summary": {"a": {"min": 1, "max": 1}},
                    "artifacts": [],
                },
            )
        return SandboxResult(exit_code=0, stdout="terminal-ok\n", stderr="")

    fake_sbx = FakeSandboxDriver(test_settings, handler=_sandbox_handler)
    bridge_mgr = BridgeConnectionManager()
    tool_registry = ToolRegistry(sandbox_driver=fake_sbx, bridge_manager=bridge_mgr)
    artifact_store = ArtifactStore(
        test_settings.artifacts_dir, max_bytes=test_settings.artifact_max_bytes
    )

    intent = ExtractedIntent(
        goal_summary="Run deterministic N1 concurrency tests",
        task_category="coding",
        required_capabilities=["script_execution", "csv_processing"],
        recommended_agent_slug="developer",
        preferred_location="remote",
        requires_workspace=False,
        complexity="moderate",
    )
    single_csv = LLMProposedExecutionPlan(
        summary="Single CSV step",
        verification_strategy="CSV analyzed",
        steps=[
            LLMProposedPlanStep(
                step_key="csv-step",
                title="Analyze CSV",
                description="Analyze CSV dataset.",
                agent_slug="data-analyst",
                tool_name="data.csv_analyze",
                dependencies=[],
                arguments_json=json.dumps({"csv_content": "a\n1\n"}),
                expected_output="stats",
                verification_criteria="row_count == 1",
            )
        ],
    )
    parallel_plan = LLMProposedExecutionPlan(
        summary="Parallel approval and CSV step",
        verification_strategy="Both branches run",
        steps=[
            LLMProposedPlanStep(
                step_key="a-par-term",
                title="Terminal Approval",
                description="High-risk terminal check.",
                agent_slug="developer",
                tool_name="terminal.execute",
                dependencies=[],
                arguments_json=json.dumps({"command": "echo hi"}),
                expected_output="hi",
                verification_criteria="exit_code == 0",
            ),
            LLMProposedPlanStep(
                step_key="b-par-csv",
                title="Parallel CSV",
                description="Low-risk CSV check.",
                agent_slug="data-analyst",
                tool_name="data.csv_analyze",
                dependencies=[],
                arguments_json=json.dumps({"csv_content": "a\n1\n"}),
                expected_output="stats",
                verification_criteria="row_count == 1",
            ),
        ],
    )

    prov_reg = ProviderRegistry()
    prov_reg.register(
        _ScriptedPlannerProvider(
            [
                intent,
                single_csv,
                intent,
                parallel_plan,
                intent,
                single_csv,
            ]
        )
    )
    app_inst = app_client._transport.app  # type: ignore[attr-defined]
    app_inst.state.bridge_manager = bridge_mgr
    app_inst.state.tool_registry = tool_registry
    app_inst.state.artifact_store = artifact_store
    app_inst.state.provider_registry = prov_reg
    factory = create_session_factory(test_engine)

    worker_ctx: dict[str, Any] = {
        "settings": test_settings,
        "session_factory": factory,
        "redis": fake_redis,
        "bridge_manager": bridge_mgr,
        "tool_registry": tool_registry,
        "artifact_store": artifact_store,
    }
    enqueued_ids: list[uuid.UUID] = []

    async def _recording_enqueue(exec_id: uuid.UUID) -> None:
        enqueued_ids.append(exec_id)

    app_inst.state.enqueue_execution = _recording_enqueue

    # 1. Race: concurrent POST /cancel right after submit_execution commits, before Tx 3 locks Task
    t_cancel_id = (
        await app_client.post(
            "/api/v1/tasks",
            headers=owner_hdr,
            json={
                "objective": "Cancel between submit and Tx 3",
                "autonomy_level": "autonomous",
                "execution_preferences": {"provider": "mock"},
            },
        )
    ).json()["id"]
    assert (
        await app_client.post(f"/api/v1/tasks/{t_cancel_id}/plan", headers=owner_hdr)
    ).status_code == 200

    orig_submit = ExecutionRuntimeService.submit_execution
    created_cancel_exec_id: list[uuid.UUID] = []

    async def _submit_then_cancel(*args: Any, **kwargs: Any) -> Any:
        execution = await orig_submit(*args, **kwargs)
        created_cancel_exec_id.append(execution.id)
        cancel_res = await app_client.post(
            f"/api/v1/tasks/{t_cancel_id}/cancel",
            headers=owner_hdr,
            json={"reason": "concurrent user cancel"},
        )
        assert cancel_res.status_code == 200
        return execution

    monkeypatch.setattr(ExecutionRuntimeService, "submit_execution", _submit_then_cancel)
    res_cancel_race = await app_client.post(
        f"/api/v1/tasks/{t_cancel_id}/execute", headers=owner_hdr
    )
    monkeypatch.setattr(ExecutionRuntimeService, "submit_execution", orig_submit)

    assert res_cancel_race.status_code == 200
    assert enqueued_ids == []
    assert len(created_cancel_exec_id) == 1
    async with factory() as db:
        t_row = await db.scalar(sa.select(Task).where(Task.id == uuid.UUID(t_cancel_id)))
        p_row = await db.scalar(
            sa.select(TaskPlan).where(TaskPlan.task_id == uuid.UUID(t_cancel_id))
        )
        s_row = await db.scalar(
            sa.select(TaskStep).where(TaskStep.task_id == uuid.UUID(t_cancel_id))
        )
        e_row = await db.scalar(
            sa.select(Execution).where(Execution.id == created_cancel_exec_id[0])
        )
        assert t_row is not None and t_row.status == "cancelled"
        assert p_row is not None and p_row.status == "cancelled"
        assert s_row is not None and s_row.status == "cancelled"
        assert s_row.input_ciphertext is None and s_row.input_purged_at is not None
        assert e_row is not None and e_row.status == "cancelled"

    # 2. Race: parallel step 2 submits, then real expire_approvals_job expires step 1 before Tx 3
    t_exp_id = (
        await app_client.post(
            "/api/v1/tasks",
            headers=owner_hdr,
            json={
                "objective": "Expire between parallel step 2 submit and Tx 3",
                "autonomy_level": "autonomous",
                "execution_preferences": {"provider": "mock"},
            },
        )
    ).json()["id"]
    assert (
        await app_client.post(f"/api/v1/tasks/{t_exp_id}/plan", headers=owner_hdr)
    ).status_code == 200

    submit_calls: list[uuid.UUID] = []

    async def _submit_then_expire_on_second(*args: Any, **kwargs: Any) -> Any:
        execution = await orig_submit(*args, **kwargs)
        submit_calls.append(execution.id)
        if len(submit_calls) == 2:
            async with factory() as exp_db:
                await exp_db.execute(
                    sa.update(Approval)
                    .where(Approval.execution_id == submit_calls[0])
                    .values(expires_at=datetime.now(UTC) - timedelta(seconds=30))
                )
                await exp_db.commit()
            await expire_approvals_job(worker_ctx)
        return execution

    monkeypatch.setattr(
        ExecutionRuntimeService, "submit_execution", _submit_then_expire_on_second
    )
    res_exp_race = await app_client.post(f"/api/v1/tasks/{t_exp_id}/execute", headers=owner_hdr)
    monkeypatch.setattr(ExecutionRuntimeService, "submit_execution", orig_submit)

    assert res_exp_race.status_code == 200
    assert enqueued_ids == []
    assert len(submit_calls) == 2
    async with factory() as db:
        t_row = await db.scalar(sa.select(Task).where(Task.id == uuid.UUID(t_exp_id)))
        p_row = await db.scalar(
            sa.select(TaskPlan).where(TaskPlan.task_id == uuid.UUID(t_exp_id))
        )
        st_rows = list(
            (
                await db.scalars(
                    sa.select(TaskStep).where(TaskStep.task_id == uuid.UUID(t_exp_id))
                )
            ).all()
        )
        ex1 = await db.scalar(sa.select(Execution).where(Execution.id == submit_calls[0]))
        ex2 = await db.scalar(sa.select(Execution).where(Execution.id == submit_calls[1]))
        assert t_row is not None and t_row.status == "expired"
        assert p_row is not None and p_row.status == "failed"
        assert all(
            s.status in ("failed", "cancelled") and s.input_purged_at is not None
            for s in st_rows
        )
        assert ex1 is not None and ex1.status == "expired"
        assert ex2 is not None and ex2.status == "cancelled"

    # 3. Control: non-terminal task dispatch + fast inline R2 worker still completes cleanly
    inline_seen: list[uuid.UUID] = []

    async def _inline_worker_enqueue(exec_id: uuid.UUID) -> None:
        async with factory() as check_db:
            linked = await check_db.scalar(
                sa.select(TaskStep).where(TaskStep.latest_execution_id == exec_id)
            )
            assert linked is not None and linked.status == "running"
        inline_seen.append(exec_id)
        await execute_tool_job(worker_ctx, str(exec_id))

    worker_ctx["enqueue_execution"] = _inline_worker_enqueue
    app_inst.state.enqueue_execution = _inline_worker_enqueue

    t_ok_id = (
        await app_client.post(
            "/api/v1/tasks",
            headers=owner_hdr,
            json={
                "objective": "Normal control task dispatch",
                "autonomy_level": "autonomous",
                "execution_preferences": {"provider": "mock"},
            },
        )
    ).json()["id"]
    assert (
        await app_client.post(f"/api/v1/tasks/{t_ok_id}/plan", headers=owner_hdr)
    ).status_code == 200
    ok_res = await app_client.post(f"/api/v1/tasks/{t_ok_id}/execute", headers=owner_hdr)
    assert ok_res.status_code == 200
    assert len(inline_seen) == 1
    assert ok_res.json()["task"]["status"] == "completed"
