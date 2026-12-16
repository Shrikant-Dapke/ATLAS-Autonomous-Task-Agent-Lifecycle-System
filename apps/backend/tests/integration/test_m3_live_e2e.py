"""Live end-to-end M3 integration tests against PostgreSQL 17, Redis, ARQ, WS bridge, and Docker."""

from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import shutil
import socket
import subprocess
import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from pathlib import Path

import httpx
import pytest
import sqlalchemy as sa
import uvicorn
import websockets
from arq import create_pool
from arq.jobs import Job
from arq.worker import Worker
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from redis.asyncio import Redis
from sqlalchemy.ext.asyncio import AsyncSession

from atlas.api.deps import AuthContext
from atlas.approvals.models import Approval
from atlas.audit.models import AuditLog
from atlas.auth.models import User
from atlas.auth.security import DESKTOP_TRANSPORT_HEADER, DESKTOP_TRANSPORT_VALUE
from atlas.bridge.manager import BRIDGE_ONLINE_PREFIX, BridgeConnectionManager
from atlas.bridge.models import Device
from atlas.bridge.service import build_bridge_auth_message
from atlas.core.config import Settings
from atlas.db.session import create_engine, create_session_factory, get_db_session
from atlas.email.mock_provider import InMemoryEmailProvider
from atlas.execution.artifacts import ArtifactStore
from atlas.execution.models import Execution, ExecutionArtifact, ToolInvocation
from atlas.execution.schemas import CreateExecutionRequest
from atlas.execution.service import ExecutionRuntimeService
from atlas.main import create_app
from atlas.rbac.service import RBACService
from atlas.sandbox.docker_driver import DockerSandboxDriver
from atlas.tools.enums import DataClassification
from atlas.tools.registry import ToolRegistry
from atlas.workers.jobs import execute_tool_job, expire_approvals_job
from atlas.workers.settings import build_redis_settings

pytestmark = pytest.mark.integration


def _require_docker_with_image(image_name: str) -> None:
    if shutil.which("docker") is None:
        pytest.skip("Docker CLI is not installed on this host.")
    probe = subprocess.run(["docker", "info"], capture_output=True, text=True, timeout=10)
    if probe.returncode != 0:
        pytest.skip(f"Docker daemon unavailable: {probe.stderr.strip()}")
    inspect_img = subprocess.run(
        ["docker", "image", "inspect", image_name], capture_output=True, text=True, timeout=10
    )
    if inspect_img.returncode != 0:
        pytest.skip(f"Required sandbox image '{image_name}' is not built locally.")


def _managed_container_count() -> int:
    out = subprocess.run(
        ["docker", "ps", "-aq", "--filter", "label=atlas.managed=true"],
        capture_output=True,
        text=True,
        timeout=10,
        check=True,
    )
    return len([line.strip() for line in out.stdout.splitlines() if line.strip()])


@pytest.mark.asyncio
async def test_live_arq_execute_tool_job_docker_sandbox_and_artifact_integrity(
    tmp_path: Path,
) -> None:
    base = Settings()
    _require_docker_with_image(base.sandbox_python_image)
    test_settings = base.model_copy(
        update={
            "app_env": "test",
            "sandbox_driver": "docker",
            "artifacts_dir": str(tmp_path / "artifacts"),
            "execution_input_encryption_key": "live-e2e-encryption-key-material-32bytes!",
        }
    )

    engine = create_engine(test_settings.database_url)
    factory = create_session_factory(engine)
    redis = Redis.from_url(test_settings.redis_url, decode_responses=True)
    redis_settings = build_redis_settings(test_settings.redis_url)
    queue_name = f"atlas:test:m3:exec:{uuid.uuid4().hex[:8]}"
    pool = await create_pool(redis_settings, default_queue_name=queue_name)

    bridge_mgr = BridgeConnectionManager(presence_ttl_seconds=45)
    docker_driver = DockerSandboxDriver(test_settings)
    registry = ToolRegistry(sandbox_driver=docker_driver, bridge_manager=bridge_mgr)
    artifact_store = ArtifactStore(
        test_settings.artifacts_dir, max_bytes=test_settings.artifact_max_bytes
    )

    user_id = uuid.uuid4()
    enqueued_ids: list[uuid.UUID] = []
    job_id = f"m3-exec-{uuid.uuid4().hex[:8]}"

    try:
        async with factory() as db:
            user = User(id=user_id, email=f"live-arq-{user_id.hex[:8]}@example.com")
            db.add(user)
            await db.flush()
            await RBACService.assign_default_user_role(db, user.id)
            await registry.sync_to_db(db)
            await db.commit()

            roles, perms = await RBACService.get_user_roles_and_permissions(db, user.id)
            auth = AuthContext(user=user, session=None, roles=roles, permissions=perms)

            async def _enqueue(exec_id: uuid.UUID) -> None:
                enqueued_ids.append(exec_id)
                job = await pool.enqueue_job(
                    "execute_tool_job",
                    str(exec_id),
                    _job_id=job_id,
                    _queue_name=queue_name,
                )
                assert job is not None

            execution = await ExecutionRuntimeService.submit_execution(
                db,
                auth=auth,
                payload=CreateExecutionRequest(
                    tool_name="doc.generate",
                    tool_version="1.0.0",
                    arguments={
                        "title": "Live ARQ M3 Report",
                        "format": "html",
                        "filename": "live-m3-report.html",
                        "sections": [{"heading": "Summary", "body": "Docker + ARQ verified."}],
                    },
                    autonomy_level="assisted",
                    data_classification=DataClassification.INTERNAL,
                ),
                settings=test_settings,
                registry=registry,
                bridge_manager=bridge_mgr,
                redis=redis,
                enqueue_fn=_enqueue,
            )
            assert execution.status == "queued"
            assert execution.input_ciphertext is not None
            assert execution.input_purged_at is None
            assert enqueued_ids == [execution.id]
            exec_id = execution.id

        # Run a real burst ARQ Worker holding live PG17/Redis/Docker dependencies
        async def _worker_startup(ctx: dict[str, object]) -> None:
            ctx["settings"] = test_settings
            ctx["session_factory"] = factory
            ctx["redis"] = redis
            ctx["bridge_manager"] = bridge_mgr
            ctx["tool_registry"] = registry
            ctx["artifact_store"] = artifact_store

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

        finished_job = Job(job_id=job_id, redis=pool, _queue_name=queue_name)
        worker_result = await finished_job.result(timeout=5)
        assert worker_result == {"execution_id": str(exec_id), "status": "completed"}

        async with factory() as verify_db:
            persisted = await verify_db.scalar(
                sa.select(Execution).where(Execution.id == exec_id)
            )
            assert persisted is not None
            assert persisted.status == "completed"
            assert persisted.input_ciphertext is None
            assert persisted.input_purged_at is not None
            assert persisted.execution_location == "sandbox_python"
            assert persisted.output_json is not None
            assert persisted.output_json.get("filename") == "live-m3-report.html"

            inv = await verify_db.scalar(
                sa.select(ToolInvocation).where(ToolInvocation.execution_id == exec_id)
            )
            assert inv is not None
            assert inv.status == "completed"
            assert inv.exit_code == 0
            assert inv.execution_location == "sandbox_python"

            artifact = await verify_db.scalar(
                sa.select(ExecutionArtifact).where(ExecutionArtifact.execution_id == exec_id)
            )
            assert artifact is not None
            assert artifact.filename == "live-m3-report.html"
            raw_bytes = artifact_store.read_artifact_bytes(artifact)
            assert hashlib.sha256(raw_bytes).hexdigest() == artifact.sha256
            assert b"Live ARQ M3 Report" in raw_bytes

        assert _managed_container_count() == 0
    finally:
        async with factory() as cleanup:
            await cleanup.execute(sa.delete(AuditLog).where(AuditLog.user_id == user_id))
            await cleanup.execute(sa.delete(User).where(User.id == user_id))
            await cleanup.commit()
        await pool.delete(queue_name, f"{queue_name}:health", f"arq:result:{job_id}")
        await pool.aclose()
        await redis.aclose()
        await engine.dispose()


@pytest.mark.asyncio
async def test_live_arq_expire_approvals_job_transitions_overdue_records() -> None:
    base = Settings()
    test_settings = base.model_copy(
        update={
            "app_env": "test",
            "execution_input_encryption_key": "live-e2e-encryption-key-material-32bytes!",
        }
    )
    engine = create_engine(test_settings.database_url)
    factory = create_session_factory(engine)
    redis = Redis.from_url(test_settings.redis_url, decode_responses=True)
    redis_settings = build_redis_settings(test_settings.redis_url)
    queue_name = f"atlas:test:m3:exp:{uuid.uuid4().hex[:8]}"
    pool = await create_pool(redis_settings, default_queue_name=queue_name)

    bridge_mgr = BridgeConnectionManager()
    registry = ToolRegistry(bridge_manager=bridge_mgr)
    user_id = uuid.uuid4()
    job_id = f"m3-exp-{uuid.uuid4().hex[:8]}"

    try:
        async with factory() as db:
            user = User(id=user_id, email=f"live-exp-{user_id.hex[:8]}@example.com")
            db.add(user)
            await db.flush()
            await RBACService.assign_default_user_role(db, user.id)
            await registry.sync_to_db(db)
            await db.commit()

            roles, perms = await RBACService.get_user_roles_and_permissions(db, user.id)
            auth = AuthContext(user=user, session=None, roles=roles, permissions=perms)

            execution = await ExecutionRuntimeService.submit_execution(
                db,
                auth=auth,
                payload=CreateExecutionRequest(
                    tool_name="terminal.execute",
                    tool_version="1.0.0",
                    arguments={"command": "echo expiry-test"},
                    autonomy_level="assisted",
                    data_classification=DataClassification.INTERNAL,
                ),
                settings=test_settings,
                registry=registry,
                bridge_manager=bridge_mgr,
                redis=redis,
                enqueue_fn=None,
            )
            assert execution.status == "awaiting_approval"
            exec_id = execution.id

            approval = await db.scalar(
                sa.select(Approval).where(Approval.execution_id == exec_id)
            )
            assert approval is not None
            approval.expires_at = datetime.now(UTC) - timedelta(minutes=5)
            await db.commit()
            approval_id = approval.id

        async def _worker_startup(ctx: dict[str, object]) -> None:
            ctx["session_factory"] = factory

        worker = Worker(
            functions=[expire_approvals_job],
            redis_pool=pool,
            queue_name=queue_name,
            burst=True,
            handle_signals=False,
            on_startup=_worker_startup,
            health_check_key=f"{queue_name}:health",
        )
        job = await pool.enqueue_job(
            "expire_approvals_job",
            _job_id=job_id,
            _queue_name=queue_name,
        )
        assert job is not None
        await worker.async_run()
        res = await job.result(timeout=5)
        assert res["expired_count"] >= 1

        async with factory() as verify_db:
            appv = await verify_db.scalar(sa.select(Approval).where(Approval.id == approval_id))
            ex = await verify_db.scalar(sa.select(Execution).where(Execution.id == exec_id))
            audit = await verify_db.scalar(
                sa.select(AuditLog).where(
                    AuditLog.resource_id == approval_id,
                    AuditLog.action == "approval.expired",
                )
            )
            assert appv is not None and appv.status == "expired"
            assert ex is not None and ex.status == "expired"
            assert audit is not None
    finally:
        async with factory() as cleanup:
            await cleanup.execute(sa.delete(AuditLog).where(AuditLog.user_id == user_id))
            await cleanup.execute(sa.delete(User).where(User.id == user_id))
            await cleanup.commit()
        await pool.delete(queue_name, f"{queue_name}:health", f"arq:result:{job_id}")
        await pool.aclose()
        await redis.aclose()
        await engine.dispose()


@pytest.mark.asyncio
async def test_live_ws_bridge_cross_instance_redis_pubsub_and_offline_fail_closed(
    tmp_path: Path,
) -> None:
    base = Settings()
    test_settings = base.model_copy(
        update={
            "app_env": "test",
            "log_level": "WARNING",
            "email_provider": "mock",
            "rate_limit_enabled": False,
            "bridge_require_wss": False,
            "artifacts_dir": str(tmp_path / "artifacts"),
            "execution_input_encryption_key": "live-e2e-encryption-key-material-32bytes!",
        }
    )

    engine = create_engine(test_settings.database_url)
    factory = create_session_factory(engine)
    redis = Redis.from_url(test_settings.redis_url, decode_responses=True)
    redis_settings = build_redis_settings(test_settings.redis_url)
    queue_name = f"atlas:test:m3:bridge:{uuid.uuid4().hex[:8]}"
    pool = await create_pool(redis_settings, default_queue_name=queue_name)

    ws_bridge_manager = BridgeConnectionManager(presence_ttl_seconds=45)
    worker_bridge_manager = BridgeConnectionManager(presence_ttl_seconds=45)
    worker_registry = ToolRegistry(bridge_manager=worker_bridge_manager)
    artifact_store = ArtifactStore(
        test_settings.artifacts_dir, max_bytes=test_settings.artifact_max_bytes
    )

    app = create_app(test_settings)
    app.state.settings = test_settings
    app.state.db_engine = engine
    app.state.session_factory = factory
    app.state.redis = redis
    app.state.email_provider = InMemoryEmailProvider()
    app.state.bridge_manager = ws_bridge_manager
    app.state.tool_registry = ToolRegistry(bridge_manager=ws_bridge_manager)
    app.state.artifact_store = artifact_store

    async def _override_db() -> AsyncIterator[AsyncSession]:
        async with factory() as session:
            yield session

    app.dependency_overrides[get_db_session] = _override_db

    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.bind(("127.0.0.1", 0))
    sock.listen(128)
    port = int(sock.getsockname()[1])

    config = uvicorn.Config(app, host="127.0.0.1", port=port, log_level="warning")
    server = uvicorn.Server(config)
    server_task = asyncio.create_task(server.serve(sockets=[sock]))

    created_user_id: uuid.UUID | None = None
    device_uuid: uuid.UUID | None = None
    job_ids: list[str] = []

    try:
        # Wait until live HTTP server accepts connections
        async with httpx.AsyncClient(
            base_url=f"http://127.0.0.1:{port}", trust_env=False
        ) as client:
            for _ in range(50):
                try:
                    h = await client.get("/api/v1/health")
                    if h.status_code == 200:
                        break
                except httpx.HTTPError:
                    await asyncio.sleep(0.05)

            desk_headers = {DESKTOP_TRANSPORT_HEADER: DESKTOP_TRANSPORT_VALUE}
            email = f"live-ws-{uuid.uuid4().hex[:8]}@example.com"
            reg = await client.post(
                "/api/v1/auth/desktop/register",
                headers=desk_headers,
                json={"email": email, "password": "BridgeUser123!", "device_name": "E2EBox"},
            )
            assert reg.status_code == 201, reg.text
            created_user_id = uuid.UUID(reg.json()["user"]["id"])
            auth_headers = {
                **desk_headers,
                "Authorization": f"Bearer {reg.json()['access_token']}",
            }

            priv_key = Ed25519PrivateKey.generate()
            pub_b64 = base64.b64encode(
                priv_key.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)
            ).decode("ascii")

            dev_res = await client.post(
                "/api/v1/devices",
                headers=auth_headers,
                json={"name": "LiveE2E-Desktop", "platform": "windows", "public_key": pub_b64},
            )
            assert dev_res.status_code == 201, dev_res.text
            device_id_str = dev_res.json()["id"]
            device_uuid = uuid.UUID(device_id_str)

            root_hash = hashlib.sha256(b"D:/ATLAS/LiveWorkspace").hexdigest()
            ws_reg = await client.post(
                "/api/v1/workspaces",
                headers=auth_headers,
                json={
                    "device_id": device_id_str,
                    "label": "LiveWS",
                    "root_path_hash": root_hash,
                    "display_path": "D:/ATLAS/LiveWorkspace",
                    "access_mode": "read_only",
                },
            )
            assert ws_reg.status_code == 201, ws_reg.text
            workspace_id_str = ws_reg.json()["id"]

            ticket_res = await client.post(
                "/api/v1/bridge/ticket",
                headers=auth_headers,
                json={"device_id": device_id_str},
            )
            assert ticket_res.status_code == 200, ticket_res.text
            ticket = ticket_res.json()["ticket"]
            ticket_hash = hashlib.sha256(ticket.encode("utf-8")).hexdigest()

            ws_url = f"ws://127.0.0.1:{port}/api/v1/ws/bridge"
            async with websockets.connect(ws_url, proxy=None) as ws:
                corr = str(uuid.uuid4())
                await ws.send(
                    json.dumps(
                        {
                            "protocol_version": 1,
                            "message_id": str(uuid.uuid4()),
                            "correlation_id": corr,
                            "type": "auth.init",
                            "timestamp": datetime.now(UTC).isoformat(),
                            "payload": {"ticket": ticket},
                        }
                    )
                )
                challenge_raw = await asyncio.wait_for(ws.recv(), timeout=5)
                challenge = json.loads(challenge_raw)
                assert challenge["type"] == "auth.challenge"
                nonce = challenge["payload"]["nonce"]

                sig_msg = build_bridge_auth_message(
                    nonce=nonce, device_id=device_uuid, ticket_hash=ticket_hash
                )
                sig_b64 = base64.b64encode(priv_key.sign(sig_msg)).decode("ascii")
                await ws.send(
                    json.dumps(
                        {
                            "protocol_version": 1,
                            "message_id": str(uuid.uuid4()),
                            "correlation_id": corr,
                            "type": "auth.response",
                            "timestamp": datetime.now(UTC).isoformat(),
                            "payload": {"signature": sig_b64},
                        }
                    )
                )
                ok_raw = await asyncio.wait_for(ws.recv(), timeout=5)
                ok_frame = json.loads(ok_raw)
                assert ok_frame["type"] == "auth.ok"

                # Verify online state in PG17 and Redis
                async with factory() as check_db:
                    dev_row = await check_db.scalar(
                        sa.select(Device).where(Device.id == device_uuid)
                    )
                    assert dev_row is not None and dev_row.status == "online"
                assert await redis.exists(f"{BRIDGE_ONLINE_PREFIX}{device_uuid}") == 1

                # Cross-process pub/sub: worker_bridge_manager has NO local socket connections!
                assert worker_bridge_manager._connections == {}

                exec_submit = await client.post(
                    "/api/v1/executions",
                    headers=auth_headers,
                    json={
                        "tool_name": "fs.read",
                        "arguments": {"operation": "read_file", "relative_path": "README.md"},
                        "device_id": device_id_str,
                        "workspace_id": workspace_id_str,
                        "autonomy_level": "autonomous",
                        "data_classification": "local_private",
                    },
                )
                assert exec_submit.status_code == 201, exec_submit.text
                exec_id_1 = exec_submit.json()["id"]
                assert exec_submit.json()["status"] == "queued"

                async def _ws_respond_once() -> None:
                    while True:
                        raw_msg = await asyncio.wait_for(ws.recv(), timeout=10)
                        frame = json.loads(raw_msg)
                        if frame["type"] == "heartbeat.ping":
                            continue
                        assert frame["type"] == "exec.request"
                        assert frame["payload"]["tool_name"] == "fs.read"
                        assert frame["payload"]["root_path_hash"] == root_hash
                        await ws.send(
                            json.dumps(
                                {
                                    "protocol_version": 1,
                                    "message_id": str(uuid.uuid4()),
                                    "correlation_id": frame["correlation_id"],
                                    "type": "exec.result",
                                    "timestamp": datetime.now(UTC).isoformat(),
                                    "payload": {
                                        "execution_id": exec_id_1,
                                        "output": {
                                            "operation": "read_file",
                                            "relative_path": "README.md",
                                            "content": "# ATLAS Live Bridge README",
                                            "truncated": False,
                                        },
                                    },
                                }
                            )
                        )
                        return

                async def _worker_startup(ctx: dict[str, object]) -> None:
                    ctx["settings"] = test_settings
                    ctx["session_factory"] = factory
                    ctx["redis"] = redis
                    ctx["bridge_manager"] = worker_bridge_manager
                    ctx["tool_registry"] = worker_registry
                    ctx["artifact_store"] = artifact_store

                j1 = f"m3-bridge-ok-{uuid.uuid4().hex[:8]}"
                job_ids.append(j1)
                job1 = await pool.enqueue_job(
                    "execute_tool_job", exec_id_1, _job_id=j1, _queue_name=queue_name
                )
                assert job1 is not None

                worker = Worker(
                    functions=[execute_tool_job],
                    redis_pool=pool,
                    queue_name=queue_name,
                    burst=True,
                    handle_signals=False,
                    on_startup=_worker_startup,
                    health_check_key=f"{queue_name}:health",
                )
                await asyncio.gather(_ws_respond_once(), worker.async_run())
                w1_res = await job1.result(timeout=5)
                assert w1_res == {"execution_id": exec_id_1, "status": "completed"}

                detail_res = await client.get(
                    f"/api/v1/executions/{exec_id_1}", headers=auth_headers
                )
                assert detail_res.status_code == 200
                detail = detail_res.json()
                assert detail["execution"]["status"] == "completed"
                assert detail["execution"]["execution_location"] == "local_desktop"
                assert (
                    detail["execution"]["output_json"]["content"]
                    == "# ATLAS Live Bridge README"
                )

            # After WS exit, verify Device transitions to offline and Redis presence clears
            for _ in range(30):
                async with factory() as check_db:
                    dev_row = await check_db.scalar(
                        sa.select(Device).where(Device.id == device_uuid)
                    )
                    if (
                        dev_row is not None
                        and dev_row.status == "offline"
                        and await redis.exists(f"{BRIDGE_ONLINE_PREFIX}{device_uuid}") == 0
                    ):
                        break
                await asyncio.sleep(0.05)
            assert dev_row is not None and dev_row.status == "offline"
            assert await redis.exists(f"{BRIDGE_ONLINE_PREFIX}{device_uuid}") == 0

            # Subsequent local execution with device offline MUST fail closed (no fallback)
            offline_submit = await client.post(
                "/api/v1/executions",
                headers=auth_headers,
                json={
                    "tool_name": "fs.read",
                    "arguments": {"operation": "list_dir", "relative_path": "."},
                    "device_id": device_id_str,
                    "workspace_id": workspace_id_str,
                    "autonomy_level": "autonomous",
                    "data_classification": "local_private",
                },
            )
            assert offline_submit.status_code == 201, offline_submit.text
            exec_id_2 = offline_submit.json()["id"]

            j2 = f"m3-bridge-off-{uuid.uuid4().hex[:8]}"
            job_ids.append(j2)
            job2 = await pool.enqueue_job(
                "execute_tool_job", exec_id_2, _job_id=j2, _queue_name=queue_name
            )
            assert job2 is not None
            worker2 = Worker(
                functions=[execute_tool_job],
                redis_pool=pool,
                queue_name=queue_name,
                burst=True,
                handle_signals=False,
                on_startup=_worker_startup,
                health_check_key=f"{queue_name}:health",
            )
            await worker2.async_run()
            w2_res = await job2.result(timeout=5)
            assert w2_res == {"execution_id": exec_id_2, "status": "failed"}

            off_detail_res = await client.get(
                f"/api/v1/executions/{exec_id_2}", headers=auth_headers
            )
            assert off_detail_res.status_code == 200
            off_detail = off_detail_res.json()
            assert off_detail["execution"]["status"] == "failed"
            assert off_detail["execution"]["execution_location"] == "local_desktop"
            assert off_detail["execution"]["error_json"]["code"] == "LOCAL_DEVICE_OFFLINE"
    finally:
        server.should_exit = True
        try:
            await asyncio.wait_for(server_task, timeout=5)
        except Exception:
            server_task.cancel()
        if device_uuid is not None:
            await redis.delete(f"{BRIDGE_ONLINE_PREFIX}{device_uuid}")
        if created_user_id is not None:
            async with factory() as cleanup:
                await cleanup.execute(
                    sa.delete(AuditLog).where(AuditLog.user_id == created_user_id)
                )
                await cleanup.execute(sa.delete(User).where(User.id == created_user_id))
                await cleanup.commit()
        del_keys = [queue_name, f"{queue_name}:health", *[f"arq:result:{j}" for j in job_ids]]
        await pool.delete(*del_keys)
        await pool.aclose()
        await redis.aclose()
        await engine.dispose()
