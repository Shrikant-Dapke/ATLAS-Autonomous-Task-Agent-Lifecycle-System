"""Live PostgreSQL 17, Redis/ARQ, Docker Sandbox & Gemini goal-to-plan integration tests."""

from __future__ import annotations

import asyncio
import hashlib
import json
import os
import shutil
import subprocess
import uuid
from pathlib import Path

import pytest
import sqlalchemy as sa
from arq import create_pool
from arq.worker import Worker
from redis.asyncio import Redis
from sqlalchemy.exc import IntegrityError

from atlas.agents.builtins import builtin_agent_version_uuid
from atlas.agents.schemas import CreateDynamicAgentRequest
from atlas.agents.service import AgentRegistryService
from atlas.api.deps import AuthContext
from atlas.audit.models import AuditLog
from atlas.auth.models import User
from atlas.bridge.manager import BridgeConnectionManager
from atlas.core.config import Settings
from atlas.db.session import create_engine, create_session_factory
from atlas.execution.artifacts import ArtifactStore
from atlas.execution.models import Execution, ExecutionArtifact
from atlas.planning.schemas import ExtractedIntent, LLMProposedExecutionPlan, LLMProposedPlanStep
from atlas.providers.gemini import GeminiAdapter
from atlas.providers.registry import ProviderRegistry
from atlas.rbac.service import RBACService
from atlas.sandbox.docker_driver import DockerSandboxDriver
from atlas.tasks.models import Task, TaskEvent, TaskPlan, TaskStep
from atlas.tasks.schemas import CreateTaskRequest
from atlas.tasks.service import TaskOrchestratorService
from atlas.tools.registry import ToolRegistry
from atlas.workers.jobs import execute_tool_job
from atlas.workers.settings import build_redis_settings

pytestmark = pytest.mark.integration


def _require_docker_image(image_name: str) -> None:
    if shutil.which("docker") is None:
        pytest.skip("Docker CLI is not installed.")
    probe = subprocess.run(["docker", "info"], capture_output=True, text=True, timeout=10)
    if probe.returncode != 0:
        pytest.skip(f"Docker daemon unavailable: {probe.stderr.strip()}")
    img = subprocess.run(
        ["docker", "image", "inspect", image_name], capture_output=True, text=True, timeout=10
    )
    if img.returncode != 0:
        pytest.skip(f"Sandbox image '{image_name}' not built.")


@pytest.mark.asyncio
async def test_pg17_planning_composite_ownership_and_restart_survival() -> None:
    settings = Settings()
    engine = create_engine(settings.database_url)
    factory = create_session_factory(engine)
    user_a_id = uuid.uuid4()
    user_b_id = uuid.uuid4()
    task_a_id = uuid.uuid4()
    plan_a_id = uuid.uuid4()
    step_a_id = uuid.uuid4()
    tool_registry = ToolRegistry()

    try:
        async with factory() as db:
            await tool_registry.sync_to_db(db)
            await AgentRegistryService.ensure_builtin_agents_seeded(
                db, tool_registry=tool_registry
            )
            db.add_all(
                [
                    User(id=user_a_id, email=f"pg-plan-a-{user_a_id.hex[:8]}@example.com"),
                    User(id=user_b_id, email=f"pg-plan-b-{user_b_id.hex[:8]}@example.com"),
                ]
            )
            await db.flush()
            ver_id = builtin_agent_version_uuid("document", 1)
            db.add(
                Task(
                    id=task_a_id,
                    user_id=user_a_id,
                    title="Persisted Task",
                    objective="Survive backend restart",
                    status="ready",
                    execution_preferences_json={},
                )
            )
            await db.flush()
            db.add(
                TaskPlan(
                    id=plan_a_id,
                    task_id=task_a_id,
                    user_id=user_a_id,
                    revision=1,
                    status="validated",
                    planner_provider="mock",
                    planner_model="mock-v1",
                    graph_json={"nodes": ["s1"]},
                    plan_hash="a" * 64,
                )
            )
            await db.flush()
            db.add(
                TaskStep(
                    id=step_a_id,
                    plan_id=plan_a_id,
                    task_id=task_a_id,
                    user_id=user_a_id,
                    step_key="s1",
                    step_order=0,
                    title="Step 1",
                    description="Step 1",
                    agent_version_id=ver_id,
                    tool_name="doc.generate",
                    tool_version="1.0.0",
                    dependencies=[],
                    expected_output="out",
                    verification_criteria={},
                    constraints_json={},
                    input_hash="a" * 64,
                    input_ciphertext=b"0" * 32,
                    input_key_version="v1",
                    input_redacted_json={},
                )
            )
            await db.commit()

        # Cross-user child records MUST be rejected by composite ownership FKs in PostgreSQL 17
        for bad_row in (
            TaskPlan(
                task_id=task_a_id,
                user_id=user_b_id,
                revision=2,
                status="validated",
                planner_provider="mock",
                planner_model="mock-v1",
                graph_json={},
                plan_hash="b" * 64,
            ),
            TaskStep(
                plan_id=plan_a_id,
                task_id=task_a_id,
                user_id=user_b_id,
                step_key="bad-step",
                step_order=1,
                title="Bad",
                description="Cross user",
                agent_version_id=builtin_agent_version_uuid("document", 1),
                tool_name="doc.generate",
                tool_version="1.0.0",
                dependencies=[],
                expected_output="x",
                verification_criteria={},
                constraints_json={},
                input_hash="b" * 64,
                input_ciphertext=b"0" * 32,
                input_key_version="v1",
                input_redacted_json={},
            ),
            TaskEvent(
                task_id=task_a_id,
                user_id=user_b_id,
                sequence=1,
                event_type="task.hijack",
                payload={},
            ),
        ):
            async with factory() as db:
                db.add(bad_row)
                with pytest.raises(IntegrityError):
                    await db.commit()
                await db.rollback()
    finally:
        await engine.dispose()

    # Simulate backend restart with a completely fresh SQLAlchemy engine
    restarted_engine = create_engine(settings.database_url)
    restarted_factory = create_session_factory(restarted_engine)
    try:
        async with restarted_factory() as db:
            persisted = await db.scalar(sa.select(Task).where(Task.id == task_a_id))
            assert persisted is not None
            assert persisted.status == "ready"
            step = await db.scalar(sa.select(TaskStep).where(TaskStep.id == step_a_id))
            assert step is not None and step.step_key == "s1"

            # Verify FK ON DELETE SET NULL on PostgreSQL 17 keeps task-scoped agent unresolvable
            await RBACService.ensure_seeded(db)
            await RBACService.assign_default_user_role(db, user_a_id)
            await db.commit()
            _, perms_a = await RBACService.get_user_roles_and_permissions(db, user_a_id)
            dyn_pg, _ = await AgentRegistryService.create_dynamic_agent(
                db,
                user_id=user_a_id,
                payload=CreateDynamicAgentRequest(
                    task_id=task_a_id,
                    slug=f"pg-dyn-{user_a_id.hex[:8]}",
                    name="PG Scoped Dynamic",
                    description="Verify PG17 SET NULL fk_agents_scoped_task.",
                    instructions="Analyze CSV safely.",
                    capabilities=["csv_processing"],
                    allowed_tools=["data.csv_analyze"],
                ),
                tool_registry=tool_registry,
                settings=settings,
                caller_permissions=perms_a,
            )
            await db.execute(sa.delete(Task).where(Task.id == task_a_id))
            await db.commit()
            await db.refresh(dyn_pg)
            assert dyn_pg.is_task_scoped is True
            assert dyn_pg.scoped_task_id is None
            assert (
                await AgentRegistryService.resolve_accessible_agent_version(
                    db, user_id=user_a_id, agent_slug=dyn_pg.slug, task_id=None
                )
            ) is None

        async with restarted_factory() as cleanup:
            await cleanup.execute(
                sa.delete(User).where(User.id.in_([user_a_id, user_b_id]))
            )
            await cleanup.commit()
    finally:
        await restarted_engine.dispose()


@pytest.mark.asyncio
async def test_live_arq_docker_multi_step_task_dag_execution(tmp_path: Path) -> None:
    from atlas.providers.base import (
        EmbeddingResponse,
        LLMProvider,
        LLMRequest,
        LLMResponse,
        ProviderHealth,
        SchemaT,
    )

    class _MockPlanProvider(LLMProvider):
        provider_name = "mock"
        deployment_scope = "test"

        def __init__(self, items: list[object]) -> None:
            self._items = list(items)

        async def generate(self, request: LLMRequest) -> LLMResponse:
            raise NotImplementedError

        async def generate_structured(
            self, request: LLMRequest, schema: type[SchemaT]
        ) -> LLMResponse:
            item = self._items.pop(0)
            return LLMResponse(
                provider=self.provider_name,
                model="mock-dag-v1",
                content=item.model_dump_json(),  # type: ignore[attr-defined]
                structured_output=item,
            )

        async def embed(self, texts: list[str], model: str | None = None) -> EmbeddingResponse:
            raise NotImplementedError

        async def health_check(self) -> ProviderHealth:
            return ProviderHealth(provider=self.provider_name, healthy=True)

    base = Settings()
    _require_docker_image(base.sandbox_python_image)
    test_settings = base.model_copy(
        update={
            "app_env": "test",
            "sandbox_driver": "docker",
            "artifacts_dir": str(tmp_path / "artifacts"),
            "execution_input_encryption_key": "live-planning-dag-encryption-key-32bytes!",
        }
    )

    engine = create_engine(test_settings.database_url)
    factory = create_session_factory(engine)
    redis = Redis.from_url(test_settings.redis_url, decode_responses=True)
    queue_name = f"atlas:test:plan-dag:{uuid.uuid4().hex[:8]}"
    pool = await create_pool(
        build_redis_settings(test_settings.redis_url), default_queue_name=queue_name
    )

    bridge_mgr = BridgeConnectionManager()
    tool_registry = ToolRegistry(
        sandbox_driver=DockerSandboxDriver(test_settings), bridge_manager=bridge_mgr
    )
    artifact_store = ArtifactStore(
        test_settings.artifacts_dir, max_bytes=test_settings.artifact_max_bytes
    )

    intent = ExtractedIntent(
        goal_summary="Analyze CSV inside Docker and generate HTML report inside Docker",
        task_category="data_analysis",
        required_capabilities=["csv_processing", "report_formatting"],
        recommended_agent_slug="data-analyst",
        preferred_location="remote",
        requires_workspace=False,
        complexity="moderate",
    )
    plan_proposal = LLMProposedExecutionPlan(
        summary="2-step live Docker DAG",
        verification_strategy="Both sandbox steps succeed and report artifact passes SHA-256.",
        steps=[
            LLMProposedPlanStep(
                step_key="analyze-csv",
                title="Analyze Sales CSV",
                description="Analyze sample sales CSV inside isolated Python container.",
                agent_slug="data-analyst",
                tool_name="data.csv_analyze",
                dependencies=[],
                arguments_json=json.dumps({"csv_content": "region,rev\nUS,42\nEU,58\n"}),
                expected_output="Stats",
                verification_criteria="row_count == 2",
            ),
            LLMProposedPlanStep(
                step_key="generate-report",
                title="Generate HTML Report",
                description="Generate HTML report after CSV analysis completes.",
                agent_slug="document",
                tool_name="doc.generate",
                dependencies=["analyze-csv"],
                arguments_json=json.dumps(
                    {
                        "title": "Live DAG Report",
                        "format": "html",
                        "filename": "dag-report.html",
                        "sections": [
                            {"heading": "Metrics", "body": "Verified Docker DAG execution."}
                        ],
                    }
                ),
                expected_output="dag-report.html",
                verification_criteria="Artifact saved",
            ),
        ],
    )
    prov_reg = ProviderRegistry()
    prov_reg.register(_MockPlanProvider([intent, plan_proposal]))

    user_id = uuid.uuid4()
    try:
        async with factory() as db:
            user = User(id=user_id, email=f"live-dag-{user_id.hex[:8]}@example.com")
            db.add(user)
            await db.flush()
            await RBACService.assign_default_user_role(db, user.id)
            await db.commit()

            roles, perms = await RBACService.get_user_roles_and_permissions(db, user.id)
            auth = AuthContext(user=user, session=None, roles=roles, permissions=perms)

            task = await TaskOrchestratorService.create_task(
                db,
                auth=auth,
                payload=CreateTaskRequest(
                    objective="Analyze CSV and build HTML report",
                    autonomy_level="assisted",
                    execution_preferences={"provider": "mock"},
                ),
                settings=test_settings,
                redis=redis,
            )
            await TaskOrchestratorService.plan_task(
                db,
                task_id=task.id,
                auth=auth,
                settings=test_settings,
                provider_registry=prov_reg,
                tool_registry=tool_registry,
                bridge_manager=bridge_mgr,
                redis=redis,
            )

            async def _enqueue(exec_id: uuid.UUID) -> None:
                job = await pool.enqueue_job(
                    "execute_tool_job", str(exec_id), _queue_name=queue_name
                )
                assert job is not None

            _, _, steps = await TaskOrchestratorService.advance_task(
                db,
                task_id=task.id,
                auth=auth,
                settings=test_settings,
                tool_registry=tool_registry,
                bridge_manager=bridge_mgr,
                redis=redis,
                enqueue_fn=_enqueue,
            )
            assert steps[0].status == "running"
            assert steps[1].status == "pending"
            task_id = task.id

        async def _worker_startup(ctx: dict[str, object]) -> None:
            ctx["settings"] = test_settings
            ctx["session_factory"] = factory
            ctx["redis"] = redis
            ctx["arq_pool"] = pool
            ctx["queue_name"] = queue_name
            ctx["bridge_manager"] = bridge_mgr
            ctx["tool_registry"] = tool_registry
            ctx["artifact_store"] = artifact_store

        # Burst worker executes Step 1, sync_execution_result enqueues Step 2 on same queue,
        # and worker finishes Step 2 + deterministic verification before exiting!
        worker = Worker(
            functions=[execute_tool_job],
            redis_pool=pool,
            queue_name=queue_name,
            burst=True,
            handle_signals=False,
            on_startup=_worker_startup,
            health_check_key=f"{queue_name}:health",
        )
        await worker.async_run()

        async with factory() as verify_db:
            finished_task = await verify_db.scalar(sa.select(Task).where(Task.id == task_id))
            assert finished_task is not None
            assert finished_task.status == "completed"
            assert finished_task.result_json is not None
            assert finished_task.result_json["steps_completed"] == 2

            exec_rows = list(
                (
                    await verify_db.scalars(
                        sa.select(Execution).where(Execution.task_id == task_id)
                    )
                ).all()
            )
            assert len(exec_rows) == 2
            assert all(ex.input_purged_at is not None for ex in exec_rows)

            step_rows = list(
                (
                    await verify_db.scalars(
                        sa.select(TaskStep).where(TaskStep.task_id == task_id)
                    )
                ).all()
            )
            assert len(step_rows) == 2
            assert all(
                s.input_ciphertext is None and s.input_purged_at is not None
                for s in step_rows
            )

            art = await verify_db.scalar(
                sa.select(ExecutionArtifact).where(ExecutionArtifact.user_id == user_id)
            )
            assert art is not None and art.filename == "dag-report.html"
            raw = artifact_store.read_artifact_bytes(art)
            assert hashlib.sha256(raw).hexdigest() == art.sha256

        containers = subprocess.run(
            ["docker", "ps", "-aq", "--filter", "label=atlas.managed=true"],
            capture_output=True,
            text=True,
            timeout=10,
            check=True,
        )
        assert containers.stdout.strip() == ""
    finally:
        async with factory() as cleanup:
            await cleanup.execute(sa.delete(AuditLog).where(AuditLog.user_id == user_id))
            await cleanup.execute(sa.delete(User).where(User.id == user_id))
            await cleanup.commit()
        await pool.delete(queue_name, f"{queue_name}:health")
        await pool.aclose()
        await redis.aclose()
        await engine.dispose()


@pytest.mark.live_llm
@pytest.mark.asyncio
async def test_gemini_live_goal_to_validated_plan() -> None:
    settings = Settings()
    api_key = os.getenv("GEMINI_API_KEY", "").strip() or settings.gemini_api_key.strip()
    if not api_key:
        pytest.skip("GEMINI_API_KEY not set; skipping live Gemini planning test")

    engine = create_engine(settings.database_url)
    factory = create_session_factory(engine)
    redis = Redis.from_url(settings.redis_url, decode_responses=True)
    prov_reg = ProviderRegistry()
    prov_reg.register(
        GeminiAdapter(api_key=api_key, default_model=settings.gemini_default_model)
    )
    tool_registry = ToolRegistry()
    bridge_mgr = BridgeConnectionManager()
    user_id = uuid.uuid4()

    try:
        async with factory() as db:
            user = User(id=user_id, email=f"live-gemini-plan-{user_id.hex[:8]}@example.com")
            db.add(user)
            await db.flush()
            await RBACService.assign_default_user_role(db, user.id)
            await db.commit()

            roles, perms = await RBACService.get_user_roles_and_permissions(db, user.id)
            auth = AuthContext(user=user, session=None, roles=roles, permissions=perms)

            task = await TaskOrchestratorService.create_task(
                db,
                auth=auth,
                payload=CreateTaskRequest(
                    objective=(
                        "Generate a short HTML summary document titled 'Q4 ATLAS Status' "
                        "using the doc.generate tool with one section describing milestone "
                        "completion."
                    ),
                    autonomy_level="assisted",
                    execution_preferences={"provider": "gemini"},
                ),
                settings=settings,
                redis=redis,
            )
            planned_task, plan, steps = await TaskOrchestratorService.plan_task(
                db,
                task_id=task.id,
                auth=auth,
                settings=settings,
                provider_registry=prov_reg,
                tool_registry=tool_registry,
                bridge_manager=bridge_mgr,
                redis=redis,
            )
            assert planned_task.status == "ready"
            assert planned_task.intent_json is not None
            assert plan.status == "validated"
            assert plan.planner_provider == "gemini"
            assert len(steps) >= 1
            assert any(s.tool_name == "doc.generate" for s in steps)
    finally:
        async with factory() as cleanup:
            await cleanup.execute(sa.delete(AuditLog).where(AuditLog.user_id == user_id))
            await cleanup.execute(sa.delete(User).where(User.id == user_id))
            await cleanup.commit()
        await redis.aclose()


@pytest.mark.asyncio
async def test_pg17_concurrent_advance_task_claims_each_step_once() -> None:
    from atlas.providers.base import (
        EmbeddingResponse,
        LLMProvider,
        LLMRequest,
        LLMResponse,
        ProviderHealth,
        SchemaT,
    )

    class _ConcurrentPlanProvider(LLMProvider):
        provider_name = "mock"
        deployment_scope = "test"

        def __init__(self, items: list[object]) -> None:
            self._items = list(items)

        async def generate(self, request: LLMRequest) -> LLMResponse:
            raise NotImplementedError

        async def generate_structured(
            self, request: LLMRequest, schema: type[SchemaT]
        ) -> LLMResponse:
            item = self._items.pop(0)
            return LLMResponse(
                provider=self.provider_name,
                model="mock-concurrent-v1",
                content=item.model_dump_json(),  # type: ignore[attr-defined]
                structured_output=item,
            )

        async def embed(self, texts: list[str], model: str | None = None) -> EmbeddingResponse:
            raise NotImplementedError

        async def health_check(self) -> ProviderHealth:
            return ProviderHealth(provider=self.provider_name, healthy=True)

    settings = Settings()
    test_settings = settings.model_copy(
        update={
            "app_env": "test",
            "execution_input_encryption_key": "concurrent-advance-key-32bytes!!!!",
        }
    )
    engine = create_engine(test_settings.database_url)
    factory = create_session_factory(engine)
    redis = Redis.from_url(test_settings.redis_url, decode_responses=True)
    tool_registry = ToolRegistry()
    bridge_mgr = BridgeConnectionManager()

    intent = ExtractedIntent(
        goal_summary="Single step CSV analysis",
        task_category="data_analysis",
        required_capabilities=["csv_processing"],
        recommended_agent_slug="data-analyst",
        preferred_location="remote",
        requires_workspace=False,
        complexity="simple",
    )
    plan = LLMProposedExecutionPlan(
        summary="Concurrent claim test plan",
        verification_strategy="Single step",
        steps=[
            LLMProposedPlanStep(
                step_key="solo-step",
                title="Analyze CSV",
                description="Analyze CSV once.",
                agent_slug="data-analyst",
                tool_name="data.csv_analyze",
                dependencies=[],
                arguments_json=json.dumps({"csv_content": "k,v\na,1\n"}),
                expected_output="stats",
                verification_criteria="rows == 1",
            )
        ],
    )
    prov_reg = ProviderRegistry()
    prov_reg.register(_ConcurrentPlanProvider([intent, plan]))

    user_id = uuid.uuid4()
    enqueued: list[uuid.UUID] = []

    async def _noop_enqueue(exec_id: uuid.UUID) -> None:
        enqueued.append(exec_id)

    try:
        async with factory() as db:
            user = User(id=user_id, email=f"pg-conc-{user_id.hex[:8]}@example.com")
            db.add(user)
            await db.flush()
            await RBACService.assign_default_user_role(db, user.id)
            await db.commit()
            roles, perms = await RBACService.get_user_roles_and_permissions(db, user.id)
            auth = AuthContext(user=user, session=None, roles=roles, permissions=perms)

            task = await TaskOrchestratorService.create_task(
                db,
                auth=auth,
                payload=CreateTaskRequest(
                    objective="Concurrent dispatch check",
                    autonomy_level="assisted",
                    execution_preferences={"provider": "mock"},
                ),
                settings=test_settings,
                redis=redis,
            )
            await TaskOrchestratorService.plan_task(
                db,
                task_id=task.id,
                auth=auth,
                settings=test_settings,
                provider_registry=prov_reg,
                tool_registry=tool_registry,
                bridge_manager=bridge_mgr,
                redis=redis,
            )
            task_id = task.id

        async def _worker_call() -> None:
            async with factory() as wdb:
                u = await wdb.scalar(sa.select(User).where(User.id == user_id))
                assert u is not None
                r, p = await RBACService.get_user_roles_and_permissions(wdb, u.id)
                wauth = AuthContext(user=u, session=None, roles=r, permissions=p)
                await TaskOrchestratorService.advance_task(
                    wdb,
                    task_id=task_id,
                    auth=wauth,
                    settings=test_settings,
                    tool_registry=tool_registry,
                    bridge_manager=bridge_mgr,
                    redis=redis,
                    enqueue_fn=_noop_enqueue,
                )

        await asyncio.gather(_worker_call(), _worker_call())

        async with factory() as verify_db:
            exec_rows = list(
                (
                    await verify_db.scalars(
                        sa.select(Execution).where(Execution.task_id == task_id)
                    )
                ).all()
            )
            assert len(exec_rows) == 1
            assert len(enqueued) == 1
            step = await verify_db.scalar(
                sa.select(TaskStep).where(TaskStep.task_id == task_id)
            )
            assert step is not None and step.attempt == 1
    finally:
        async with factory() as cleanup:
            await cleanup.execute(sa.delete(AuditLog).where(AuditLog.user_id == user_id))
            await cleanup.execute(sa.delete(User).where(User.id == user_id))
            await cleanup.commit()
        await redis.aclose()
        await engine.dispose()


@pytest.mark.asyncio
async def test_live_pg17_redis_background_worker_r2_no_lost_sync(tmp_path: Path) -> None:
    """R2 live test: background ARQ worker already polling Redis sees committed step linkage."""
    import contextlib

    from atlas.providers.base import (
        EmbeddingResponse,
        LLMProvider,
        LLMRequest,
        LLMResponse,
        ProviderHealth,
        SchemaT,
    )

    class _BgWorkerPlanProvider(LLMProvider):
        provider_name = "mock"
        deployment_scope = "test"

        def __init__(self, items: list[object]) -> None:
            self._items = list(items)

        async def generate(self, request: LLMRequest) -> LLMResponse:
            raise NotImplementedError

        async def generate_structured(
            self, request: LLMRequest, schema: type[SchemaT]
        ) -> LLMResponse:
            item = self._items.pop(0)
            return LLMResponse(
                provider=self.provider_name,
                model="mock-bg-r2-v1",
                content=item.model_dump_json(),  # type: ignore[attr-defined]
                structured_output=item,
            )

        async def embed(self, texts: list[str], model: str | None = None) -> EmbeddingResponse:
            raise NotImplementedError

        async def health_check(self) -> ProviderHealth:
            return ProviderHealth(provider=self.provider_name, healthy=True)

    base = Settings()
    _require_docker_image(base.sandbox_python_image)
    test_settings = base.model_copy(
        update={
            "app_env": "test",
            "sandbox_driver": "docker",
            "artifacts_dir": str(tmp_path / "artifacts_r2"),
            "execution_input_encryption_key": "live-r2-bg-worker-encryption-key!!",
        }
    )

    engine = create_engine(test_settings.database_url)
    factory = create_session_factory(engine)
    redis = Redis.from_url(test_settings.redis_url, decode_responses=True)
    queue_name = f"atlas:test:r2-bg:{uuid.uuid4().hex[:8]}"
    pool = await create_pool(
        build_redis_settings(test_settings.redis_url), default_queue_name=queue_name
    )

    bridge_mgr = BridgeConnectionManager()
    tool_registry = ToolRegistry(
        sandbox_driver=DockerSandboxDriver(test_settings), bridge_manager=bridge_mgr
    )
    artifact_store = ArtifactStore(
        test_settings.artifacts_dir, max_bytes=test_settings.artifact_max_bytes
    )

    intent = ExtractedIntent(
        goal_summary="Run 2-step DAG with pre-started ARQ worker",
        task_category="data_analysis",
        required_capabilities=["csv_processing", "report_formatting"],
        recommended_agent_slug="data-analyst",
        preferred_location="remote",
        requires_workspace=False,
        complexity="moderate",
    )
    plan_proposal = LLMProposedExecutionPlan(
        summary="Background worker R2 live DAG",
        verification_strategy="Both steps complete and artifact verified",
        steps=[
            LLMProposedPlanStep(
                step_key="bg-csv",
                title="Analyze CSV",
                description="Analyze CSV inside live container.",
                agent_slug="data-analyst",
                tool_name="data.csv_analyze",
                dependencies=[],
                arguments_json=json.dumps({"csv_content": "k,v\nx,10\ny,20\n"}),
                expected_output="Stats",
                verification_criteria="row_count == 2",
            ),
            LLMProposedPlanStep(
                step_key="bg-report",
                title="Generate Report",
                description="Generate HTML artifact after CSV step.",
                agent_slug="document",
                tool_name="doc.generate",
                dependencies=["bg-csv"],
                arguments_json=json.dumps(
                    {
                        "title": "R2 Live Report",
                        "format": "html",
                        "filename": "r2-report.html",
                        "sections": [{"heading": "Result", "body": "Live worker OK."}],
                    }
                ),
                expected_output="r2-report.html",
                verification_criteria="Artifact saved",
            ),
        ],
    )
    prov_reg = ProviderRegistry()
    prov_reg.register(_BgWorkerPlanProvider([intent, plan_proposal]))

    user_id = uuid.uuid4()
    worker_task: asyncio.Task[None] | None = None
    worker: Worker | None = None

    async def _worker_startup(ctx: dict[str, object]) -> None:
        ctx["settings"] = test_settings
        ctx["session_factory"] = factory
        ctx["redis"] = redis
        ctx["arq_pool"] = pool
        ctx["queue_name"] = queue_name
        ctx["bridge_manager"] = bridge_mgr
        ctx["tool_registry"] = tool_registry
        ctx["artifact_store"] = artifact_store

    try:
        worker = Worker(
            functions=[execute_tool_job],
            redis_pool=pool,
            queue_name=queue_name,
            burst=False,
            poll_delay=0.05,
            handle_signals=False,
            on_startup=_worker_startup,
            health_check_key=f"{queue_name}:health",
        )
        worker_task = asyncio.create_task(worker.async_run())
        await asyncio.sleep(0.2)

        async with factory() as db:
            user = User(id=user_id, email=f"live-r2-{user_id.hex[:8]}@example.com")
            db.add(user)
            await db.flush()
            await RBACService.assign_default_user_role(db, user.id)
            await db.commit()

            roles, perms = await RBACService.get_user_roles_and_permissions(db, user.id)
            auth = AuthContext(user=user, session=None, roles=roles, permissions=perms)
            task = await TaskOrchestratorService.create_task(
                db,
                auth=auth,
                payload=CreateTaskRequest(
                    objective="Run R2 live background worker test",
                    autonomy_level="assisted",
                    execution_preferences={"provider": "mock"},
                ),
                settings=test_settings,
                redis=redis,
            )
            await TaskOrchestratorService.plan_task(
                db,
                task_id=task.id,
                auth=auth,
                settings=test_settings,
                provider_registry=prov_reg,
                tool_registry=tool_registry,
                bridge_manager=bridge_mgr,
                redis=redis,
            )

            async def _enqueue(exec_id: uuid.UUID) -> None:
                job = await pool.enqueue_job(
                    "execute_tool_job", str(exec_id), _queue_name=queue_name
                )
                assert job is not None

            await TaskOrchestratorService.advance_task(
                db,
                task_id=task.id,
                auth=auth,
                settings=test_settings,
                tool_registry=tool_registry,
                bridge_manager=bridge_mgr,
                redis=redis,
                enqueue_fn=_enqueue,
            )
            task_id = task.id

        deadline = asyncio.get_running_loop().time() + 45.0
        final_task: Task | None = None
        while asyncio.get_running_loop().time() < deadline:
            async with factory() as poll_db:
                row = await poll_db.scalar(
                    sa.select(Task)
                    .where(Task.id == task_id)
                    .execution_options(populate_existing=True)
                )
                if row is not None and row.status in ("completed", "failed", "cancelled"):
                    final_task = row
                    break
            await asyncio.sleep(0.2)

        assert final_task is not None and final_task.status == "completed"
        async with factory() as verify_db:
            steps = list(
                (
                    await verify_db.scalars(
                        sa.select(TaskStep).where(TaskStep.task_id == task_id)
                    )
                ).all()
            )
            assert len(steps) == 2
            assert all(s.status == "completed" and s.input_purged_at is not None for s in steps)
            execs = list(
                (
                    await verify_db.scalars(
                        sa.select(Execution).where(Execution.task_id == task_id)
                    )
                ).all()
            )
            assert len(execs) == 2 and all(e.status == "completed" for e in execs)
            art = await verify_db.scalar(
                sa.select(ExecutionArtifact).where(ExecutionArtifact.user_id == user_id)
            )
            assert art is not None and art.filename == "r2-report.html"
            assert hashlib.sha256(artifact_store.read_artifact_bytes(art)).hexdigest() == art.sha256

        containers = subprocess.run(
            ["docker", "ps", "-aq", "--filter", "label=atlas.managed=true"],
            capture_output=True,
            text=True,
            timeout=10,
            check=True,
        )
        assert containers.stdout.strip() == ""
    finally:
        if worker is not None:
            with contextlib.suppress(Exception):
                await worker.close()
        if worker_task is not None and not worker_task.done():
            worker_task.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await worker_task
        async with factory() as cleanup:
            await cleanup.execute(sa.delete(AuditLog).where(AuditLog.user_id == user_id))
            await cleanup.execute(sa.delete(User).where(User.id == user_id))
            await cleanup.commit()
        await pool.delete(queue_name, f"{queue_name}:health")
        await pool.aclose()
        await redis.aclose()
        await engine.dispose()
