"""End-to-end API, RBAC, WebSocket bridge, and ARQ job tests for ATLAS M3."""

from __future__ import annotations

import asyncio
import base64
import hashlib
import uuid
from pathlib import Path
from typing import Any

import fakeredis.aioredis
import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncEngine
from starlette.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from atlas.bridge.manager import BridgeConnectionManager
from atlas.bridge.service import build_bridge_auth_message
from atlas.core.config import Settings
from atlas.db.models import Base
from atlas.db.session import create_engine, create_session_factory, get_db_session
from atlas.execution.artifacts import ArtifactStore
from atlas.main import create_app
from atlas.rbac.permissions import RoleName
from atlas.rbac.service import RBACService
from atlas.sandbox.driver import FakeSandboxDriver
from atlas.sandbox.models import SandboxArtifact, SandboxResult
from atlas.tools.registry import ToolRegistry
from atlas.workers.jobs import execute_tool_job, expire_approvals_job


async def _desktop_auth_headers(
    client: AsyncClient,
    email: str,
    *,
    password: str = "StrongPass123!",
) -> tuple[str, dict[str, str]]:
    reg = await client.post(
        "/api/v1/auth/desktop/register",
        json={"email": email, "password": password, "device_name": "TestDesktop"},
        headers={"X-ATLAS-Desktop-Client": "electron-ipc"},
    )
    assert reg.status_code == 201, reg.text
    data = reg.json()
    return data["user"]["id"], {
        "Authorization": f"Bearer {data['access_token']}",
        "X-ATLAS-Desktop-Client": "electron-ipc",
    }


@pytest.mark.asyncio
async def test_m3_rest_tools_executions_approvals_artifacts_and_rbac(
    app_client: AsyncClient,
    test_engine: AsyncEngine,
    fake_redis: fakeredis.aioredis.FakeRedis,
    test_settings: Settings,
) -> None:
    user_id, owner_headers = await _desktop_auth_headers(app_client, "m3owner@example.com")
    _, other_headers = await _desktop_auth_headers(app_client, "m3other@example.com")
    super_id, super_headers = await _desktop_auth_headers(app_client, "m3super@example.com")

    # Promote super_id to SUPER_ADMIN in DB
    factory = create_session_factory(test_engine)
    async with factory() as db:
        await RBACService.set_user_roles(
            db,
            actor_id=None,
            target_user_id=uuid.UUID(super_id),
            role_names=[RoleName.SUPER_ADMIN],
        )
        await db.commit()

    # Configure app.state with FakeSandboxDriver for deterministic doc.generate execution
    # Note: Test transport wraps ASGI `app`; override registry via app dependency/state:
    app_inst = app_client._transport.app  # type: ignore[attr-defined]
    artifact_bytes = b"<h1>Hello ATLAS</h1>"
    fake_sbx = FakeSandboxDriver(
        test_settings,
        handler=lambda _spec: SandboxResult(
            exit_code=0,
            stdout="",
            stderr="",
            structured_result={
                "filename": "report.html",
                "format": "html",
                "size_bytes": len(artifact_bytes),
                "artifacts": ["report.html"],
            },
            artifacts=[
                SandboxArtifact(
                    filename="report.html",
                    media_type="text/html",
                    content_bytes=artifact_bytes,
                    sha256=hashlib.sha256(artifact_bytes).hexdigest(),
                )
            ],
        ),
    )
    bridge_mgr = BridgeConnectionManager()
    registry = ToolRegistry(sandbox_driver=fake_sbx, bridge_manager=bridge_mgr)
    artifact_store = ArtifactStore(
        test_settings.artifacts_dir, max_bytes=test_settings.artifact_max_bytes
    )
    app_inst.state.bridge_manager = bridge_mgr
    app_inst.state.tool_registry = registry
    app_inst.state.artifact_store = artifact_store

    # 1. Discovery + admin toggle RBAC
    list_res = await app_client.get("/api/v1/tools", headers=owner_headers)
    assert list_res.status_code == 200
    assert list_res.json()["total"] == 10

    forbidden_toggle = await app_client.patch(
        "/api/v1/tools/web.search/1.0.0",
        json={"is_enabled": False},
        headers=owner_headers,
    )
    assert forbidden_toggle.status_code == 403

    # 2. Submit allowed low-risk doc.generate execution -> queued -> ARQ worker job completes
    exec_res = await app_client.post(
        "/api/v1/executions",
        json={
            "tool_name": "doc.generate",
            "arguments": {
                "title": "Weekly Report",
                "format": "html",
                "sections": [{"heading": "Intro", "body": "All systems nominal."}],
            },
            "autonomy_level": "assisted",
            "idempotency_key": "api-doc-1",
        },
        headers=owner_headers,
    )
    assert exec_res.status_code == 201, exec_res.text
    exec_id = exec_res.json()["id"]
    assert exec_res.json()["status"] == "queued"

    arq_ctx = {
        "settings": test_settings,
        "session_factory": factory,
        "redis": fake_redis,
        "bridge_manager": bridge_mgr,
        "tool_registry": registry,
        "artifact_store": artifact_store,
    }
    job_res = await execute_tool_job(arq_ctx, exec_id)
    assert job_res["status"] == "completed"

    detail = await app_client.get(f"/api/v1/executions/{exec_id}", headers=owner_headers)
    assert detail.status_code == 200
    detail_json = detail.json()
    assert detail_json["execution"]["status"] == "completed"
    assert len(detail_json["artifacts"]) == 1
    art_id = detail_json["artifacts"][0]["id"]

    # Artifact download succeeds for owner with nosniff and fails 403 for other user
    dl_owner = await app_client.get(
        f"/api/v1/executions/{exec_id}/artifacts/{art_id}", headers=owner_headers
    )
    assert dl_owner.status_code == 200
    assert dl_owner.content == artifact_bytes
    assert dl_owner.headers["x-content-type-options"] == "nosniff"

    dl_other = await app_client.get(
        f"/api/v1/executions/{exec_id}/artifacts/{art_id}", headers=other_headers
    )
    assert dl_other.status_code == 403

    # Artifact listing is strictly owner-only (even SUPER_ADMIN cannot list another user's files)
    list_art_owner = await app_client.get(
        f"/api/v1/executions/{exec_id}/artifacts", headers=owner_headers
    )
    assert list_art_owner.status_code == 200
    assert len(list_art_owner.json()) == 1

    list_art_super = await app_client.get(
        f"/api/v1/executions/{exec_id}/artifacts", headers=super_headers
    )
    assert list_art_super.status_code == 403

    # 3. High-risk execution triggers approval; D4 prevents SUPER_ADMIN approve, allows cancel
    term_res = await app_client.post(
        "/api/v1/executions",
        json={
            "tool_name": "terminal.execute",
            "arguments": {"command": "echo hi"},
            "autonomy_level": "autonomous",
        },
        headers=owner_headers,
    )
    assert term_res.status_code == 201
    assert term_res.json()["status"] == "awaiting_approval"
    term_exec_id = term_res.json()["id"]

    approvals_res = await app_client.get("/api/v1/approvals?status=pending", headers=owner_headers)
    assert approvals_res.status_code == 200
    appv_item = next(
        item for item in approvals_res.json()["items"] if item["execution_id"] == term_exec_id
    )
    appv_id = appv_item["id"]

    # SUPER_ADMIN cannot approve another user's pending approval (D4)
    super_approve = await app_client.post(
        f"/api/v1/approvals/{appv_id}/approve", headers=super_headers
    )
    assert super_approve.status_code == 403

    # SUPER_ADMIN CAN cancel pending approval
    super_cancel = await app_client.post(
        f"/api/v1/approvals/{appv_id}/cancel",
        json={"reason": "Emergency admin halt"},
        headers=super_headers,
    )
    assert super_cancel.status_code == 200
    assert super_cancel.json()["status"] == "cancelled"

    # Sweeper job executes cleanly with 0 errors
    sweep_res = await expire_approvals_job(arq_ctx)
    assert sweep_res["expired_count"] >= 0


def test_ws_bridge_handshake_origin_rejection_and_live_dispatch(tmp_path: Path) -> None:
    db_file = tmp_path / "ws_bridge.db"
    cfg = Settings(
        app_env="test",
        app_debug=True,
        log_level="WARNING",
        database_url=f"sqlite+aiosqlite:///{db_file.as_posix()}",
        redis_url="redis://localhost:6379/15",
        jwt_secret_key="ws-bridge-test-jwt-secret-at-least-32-bytes",
        rate_limit_enabled=False,
        email_provider="mock",
        artifacts_dir=str(tmp_path / "artifacts"),
    )
    engine = create_engine(cfg.database_url)
    asyncio.run(_create_all_tables(engine))
    factory = create_session_factory(engine)
    fake_redis = fakeredis.aioredis.FakeRedis(decode_responses=True)

    app = create_app(cfg)

    async def _override_db() -> Any:
        async with factory() as session:
            yield session

    app.dependency_overrides[get_db_session] = _override_db

    try:
        with TestClient(app) as client:
            app.state.settings = cfg
            app.state.db_engine = engine
            app.state.session_factory = factory
            app.state.redis = fake_redis
            app.state.bridge_manager = BridgeConnectionManager()

            reg = client.post(
                "/api/v1/auth/desktop/register",
                json={
                    "email": "wsuser@example.com",
                    "password": "StrongPass123!",
                    "device_name": "BridgeDesktop",
                },
                headers={"X-ATLAS-Desktop-Client": "electron-ipc"},
            )
            assert reg.status_code == 201
            token = reg.json()["access_token"]
            headers = {
                "Authorization": f"Bearer {token}",
                "X-ATLAS-Desktop-Client": "electron-ipc",
            }

            priv = Ed25519PrivateKey.generate()
            pub_b64 = base64.b64encode(
                priv.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)
            ).decode("ascii")
            dev_res = client.post(
                "/api/v1/devices",
                json={"name": "Workstation", "platform": "windows", "public_key": pub_b64},
                headers=headers,
            )
            assert dev_res.status_code == 201
            device_id = dev_res.json()["id"]

            ws_res = client.post(
                "/api/v1/workspaces",
                json={
                    "device_id": device_id,
                    "label": "Repo",
                    "root_path_hash": "a" * 64,
                    "display_path": "D:/work/repo",
                    "access_mode": "read_only",
                },
                headers=headers,
            )
            assert ws_res.status_code == 201

            # 1. Browser Origin header MUST be rejected immediately
            with pytest.raises(WebSocketDisconnect) as origin_exc, client.websocket_connect(
                "/api/v1/ws/bridge", headers={"Origin": "https://evil.example"}
            ):
                pass
            assert origin_exc.value.code == 4003

            # 2. Issue single-use ticket and authenticate via Ed25519 challenge-response
            ticket_res = client.post(
                "/api/v1/bridge/ticket",
                json={"device_id": device_id},
                headers=headers,
            )
            assert ticket_res.status_code == 200
            raw_ticket = ticket_res.json()["ticket"]
            ticket_hash = hashlib.sha256(raw_ticket.encode("utf-8")).hexdigest()

            with client.websocket_connect("/api/v1/ws/bridge") as ws:
                corr_id = str(uuid.uuid4())
                ws.send_json(
                    {
                        "protocol_version": 1,
                        "message_id": str(uuid.uuid4()),
                        "correlation_id": corr_id,
                        "type": "auth.init",
                        "timestamp": "2026-12-16T00:00:00Z",
                        "payload": {"ticket": raw_ticket},
                    }
                )
                challenge = ws.receive_json()
                assert challenge["type"] == "auth.challenge"
                nonce = challenge["payload"]["nonce"]
                msg = build_bridge_auth_message(
                    nonce=nonce,
                    device_id=uuid.UUID(device_id),
                    ticket_hash=ticket_hash,
                )
                sig_b64 = base64.b64encode(priv.sign(msg)).decode("ascii")
                ws.send_json(
                    {
                        "protocol_version": 1,
                        "message_id": str(uuid.uuid4()),
                        "correlation_id": corr_id,
                        "type": "auth.response",
                        "timestamp": "2026-12-16T00:00:01Z",
                        "payload": {"signature": sig_b64},
                    }
                )
                ok = ws.receive_json()
                assert ok["type"] == "auth.ok"

                # Device now shows ONLINE in REST listing
                dev_list = client.get("/api/v1/devices", headers=headers)
                assert dev_list.status_code == 200
                assert dev_list.json()[0]["status"] == "online"

            # After WS disconnect, device status transitions back to offline
            dev_list_after = client.get("/api/v1/devices", headers=headers)
            assert dev_list_after.json()[0]["status"] == "offline"

            # 3. Bad Ed25519 signature closes handshake with 4401
            bad_ticket_res = client.post(
                "/api/v1/bridge/ticket",
                json={"device_id": device_id},
                headers=headers,
            )
            assert bad_ticket_res.status_code == 200
            bad_ticket = bad_ticket_res.json()["ticket"]
            with client.websocket_connect("/api/v1/ws/bridge") as bad_ws:
                bad_corr = str(uuid.uuid4())
                bad_ws.send_json(
                    {
                        "protocol_version": 1,
                        "message_id": str(uuid.uuid4()),
                        "correlation_id": bad_corr,
                        "type": "auth.init",
                        "timestamp": "2026-12-16T00:00:00Z",
                        "payload": {"ticket": bad_ticket},
                    }
                )
                _ = bad_ws.receive_json()
                bad_ws.send_json(
                    {
                        "protocol_version": 1,
                        "message_id": str(uuid.uuid4()),
                        "correlation_id": bad_corr,
                        "type": "auth.response",
                        "timestamp": "2026-12-16T00:00:01Z",
                        "payload": {"signature": base64.b64encode(b"0" * 64).decode("ascii")},
                    }
                )
                with pytest.raises(WebSocketDisconnect) as sig_exc:
                    bad_ws.receive_json()
                assert sig_exc.value.code == 4401
    finally:
        asyncio.run(fake_redis.aclose())
        asyncio.run(engine.dispose())


async def _create_all_tables(engine: AsyncEngine) -> None:
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
