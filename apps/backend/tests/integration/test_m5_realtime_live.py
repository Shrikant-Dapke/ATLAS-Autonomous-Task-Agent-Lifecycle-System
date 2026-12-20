"""Live PostgreSQL 17 + Redis 7 integration tests for M5 Wave 2 realtime streaming."""

from __future__ import annotations

import asyncio
import json
import socket
import uuid
from pathlib import Path
from typing import Any

import httpx
import pytest
import sqlalchemy as sa
import uvicorn
import websockets
from redis.asyncio import Redis
from websockets.exceptions import ConnectionClosed

from atlas.auth.security import DESKTOP_TRANSPORT_HEADER, DESKTOP_TRANSPORT_VALUE
from atlas.core.config import Settings
from atlas.db.session import create_engine, create_session_factory, get_db_session
from atlas.main import create_app
from atlas.realtime.tickets import RealtimeConnectionRegistry
from atlas.tasks.events import TaskEventRecorder
from atlas.tasks.models import Task

pytestmark = pytest.mark.integration

TEST_ORIGIN = "http://localhost:3000"


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


@pytest.mark.asyncio
async def test_live_pg17_redis7_ticket_single_use_and_task_event_stream(
    tmp_path: Path,
) -> None:
    base = Settings()
    cfg = base.model_copy(
        update={
            "app_env": "test",
            "app_debug": True,
            "log_level": "WARNING",
            "cors_origins": [TEST_ORIGIN],
            "realtime_require_wss": False,
            "realtime_reconcile_interval_seconds": 5.0,
            "realtime_empty_wakeup_recheck_ms": 150,
            "artifacts_dir": str(tmp_path / "artifacts"),
            "execution_input_encryption_key": "live-m5-rt-encryption-key-material-32bytes!",
        }
    )

    engine = create_engine(cfg.database_url)
    factory = create_session_factory(engine)
    redis = Redis.from_url(cfg.redis_url, decode_responses=True)
    try:
        await redis.ping()
    except Exception as exc:
        await redis.aclose()
        await engine.dispose()
        pytest.skip(f"Live Redis unavailable: {exc}")

    app = create_app(cfg)

    async def _override_db() -> Any:
        async with factory() as session:
            yield session

    app.dependency_overrides[get_db_session] = _override_db
    app.state.settings = cfg
    app.state.db_engine = engine
    app.state.session_factory = factory
    app.state.redis = redis
    app.state.realtime_registry = RealtimeConnectionRegistry()

    port = _free_port()
    uv_config = uvicorn.Config(app, host="127.0.0.1", port=port, log_level="warning")
    server = uvicorn.Server(uv_config)
    server_task = asyncio.create_task(server.serve())

    try:
        for _ in range(50):
            if server.started:
                break
            await asyncio.sleep(0.05)
        assert server.started, "Uvicorn test server failed to start"

        base_http = f"http://127.0.0.1:{port}"
        base_ws = f"ws://127.0.0.1:{port}"
        email = f"m5-live-rt-{uuid.uuid4().hex[:8]}@example.com"

        async with httpx.AsyncClient(base_url=base_http, timeout=10.0) as http:
            reg = await http.post(
                "/api/v1/auth/desktop/register",
                json={"email": email, "password": "StrongPassword123!", "device_name": "LiveBox"},
                headers={DESKTOP_TRANSPORT_HEADER: DESKTOP_TRANSPORT_VALUE},
            )
            assert reg.status_code == 201, reg.text
            auth_data = reg.json()
            user_id = uuid.UUID(auth_data["user"]["id"])
            hdr = {
                "Authorization": f"Bearer {auth_data['access_token']}",
                DESKTOP_TRANSPORT_HEADER: DESKTOP_TRANSPORT_VALUE,
            }

            t_res = await http.post(
                "/api/v1/tasks",
                headers=hdr,
                json={"objective": "Live PostgreSQL and Redis task event stream test"},
            )
            assert t_res.status_code == 201, t_res.text
            task_id = uuid.UUID(t_res.json()["id"])

            # Record initial event (sequence=1) before WS connects
            async with factory() as db:
                await db.execute(
                    sa.update(Task).where(Task.id == task_id).values(status="running")
                )
                await TaskEventRecorder.record(
                    db,
                    task_id=task_id,
                    user_id=user_id,
                    event_type="task.started",
                    payload={"step": "init"},
                    redis=redis,
                )
                await db.commit()

            # Issue real Redis-backed ticket
            tk1_res = await http.post(
                "/api/v1/realtime/tickets",
                headers=hdr,
                json={"task_id": str(task_id)},
            )
            assert tk1_res.status_code == 201, tk1_res.text
            tk1 = tk1_res.json()["ticket"]

            ws_url = f"{base_ws}/api/v1/ws/tasks/{task_id}"
            async with websockets.connect(ws_url, origin=TEST_ORIGIN) as ws:
                await ws.send(
                    json.dumps({"type": "auth", "ticket": tk1, "after_sequence": 0})
                )
                ready = json.loads(await asyncio.wait_for(ws.recv(), timeout=5.0))
                assert ready["type"] == "ready"
                assert ready["task_id"] == str(task_id)
                assert ready["latest_sequence"] >= 1

                received_seqs: list[int] = []
                # Drain initial events (task.created seq=1, task.started seq=2, etc.)
                while len(received_seqs) < ready["latest_sequence"]:
                    msg = json.loads(await asyncio.wait_for(ws.recv(), timeout=5.0))
                    assert msg["type"] == "event"
                    received_seqs.append(msg["event"]["sequence"])

                assert received_seqs == sorted(set(received_seqs))
                last_seq = received_seqs[-1]

                # Emit a live event via TaskEventRecorder + real Redis pub/sub while connected
                async with factory() as db:
                    await TaskEventRecorder.record(
                        db,
                        task_id=task_id,
                        user_id=user_id,
                        event_type="step.completed",
                        payload={"live": True},
                        redis=redis,
                    )
                    await db.commit()

                live_msg = json.loads(await asyncio.wait_for(ws.recv(), timeout=3.0))
                assert live_msg["type"] == "event"
                assert live_msg["event"]["sequence"] == last_seq + 1
                assert live_msg["event"]["event_type"] == "step.completed"
                last_seq = live_msg["event"]["sequence"]

                # Transition to completed + final event -> auto-close 1000
                async with factory() as db:
                    await db.execute(
                        sa.update(Task).where(Task.id == task_id).values(status="completed")
                    )
                    await TaskEventRecorder.record(
                        db,
                        task_id=task_id,
                        user_id=user_id,
                        event_type="task.completed",
                        payload={"done": True},
                        redis=redis,
                    )
                    await db.commit()

                done_msg = json.loads(await asyncio.wait_for(ws.recv(), timeout=3.0))
                assert done_msg["type"] == "event"
                assert done_msg["event"]["sequence"] == last_seq + 1
                assert done_msg["event"]["event_type"] == "task.completed"

                with pytest.raises(ConnectionClosed) as exc_info:
                    await asyncio.wait_for(ws.recv(), timeout=3.0)
                assert exc_info.value.rcvd is not None
                assert exc_info.value.rcvd.code == 1000

            # Real Redis GETDEL replay must be rejected with 4401
            async with websockets.connect(ws_url, origin=TEST_ORIGIN) as ws_replay:
                await ws_replay.send(
                    json.dumps({"type": "auth", "ticket": tk1, "after_sequence": 0})
                )
                err = json.loads(await asyncio.wait_for(ws_replay.recv(), timeout=5.0))
                assert err["type"] == "error"
                assert err["code"] == "INVALID_TICKET"
                with pytest.raises(ConnectionClosed) as replay_exc:
                    await asyncio.wait_for(ws_replay.recv(), timeout=5.0)
                assert replay_exc.value.rcvd is not None
                assert replay_exc.value.rcvd.code == 4401

            # Cleanup test user row (cascades tasks/events/sessions)
            async with factory() as db:
                await db.execute(
                    sa.text("DELETE FROM users WHERE id = :uid"), {"uid": user_id}
                )
                await db.commit()
    finally:
        server.should_exit = True
        with pytest.MonkeyPatch.context():
            try:
                await asyncio.wait_for(server_task, timeout=5.0)
            except TimeoutError:
                server_task.cancel()
        await redis.aclose()
        await engine.dispose()
