"""API and WebSocket security/resilience tests for M5 Wave 2."""

from __future__ import annotations

import asyncio
import json
import threading
import time
import uuid
from collections import deque
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
import sqlalchemy as sa
from fastapi.testclient import TestClient
from redis.exceptions import RedisError
from starlette.websockets import WebSocketDisconnect

from atlas.auth.models import User, UserSession
from atlas.bridge.manager import BridgeConnectionManager
from atlas.core.config import Settings
from atlas.db.models import Base
from atlas.db.session import create_engine, create_session_factory, get_db_session
from atlas.main import create_app
from atlas.rbac.models import Role, UserRole
from atlas.rbac.permissions import RoleName
from atlas.rbac.service import RBACService
from atlas.realtime.tickets import RealtimeConnectionRegistry
from atlas.tasks.events import TASK_EVENT_CHANNEL_PREFIX
from atlas.tasks.models import Task, TaskEvent

TEST_ORIGIN = "http://localhost:3000"
DESKTOP_HEADERS = {"X-ATLAS-Desktop-Client": "electron-ipc"}


class _ThreadSafeFakePubSub:
    """Thread-safe async pub/sub mock so Starlette TestClient threads stay loop-isolated."""

    def __init__(self, redis: ThreadSafeFakeRedis) -> None:
        self._redis = redis
        self._channels: set[str] = set()
        self._queue: deque[dict[str, Any]] = deque()
        self._lock = threading.Lock()
        self._closed = False

    async def subscribe(self, *channels: str) -> None:
        if self._redis.fail_pubsub:
            raise RedisError("simulated pubsub subscribe failure")
        with self._redis._lock:
            for ch in channels:
                self._channels.add(ch)
                self._redis._subscribers.setdefault(ch, set()).add(self)

    def _enqueue(self, channel: str, data: str) -> None:
        with self._lock:
            if not self._closed:
                self._queue.append({"type": "message", "channel": channel, "data": data})

    async def get_message(
        self,
        ignore_subscribe_messages: bool = True,
        timeout: float = 0.0,
    ) -> dict[str, Any] | None:
        del ignore_subscribe_messages
        if self._redis.fail_pubsub:
            raise RedisError("simulated pubsub read failure")
        deadline = time.monotonic() + max(0.0, timeout)
        while True:
            if self._redis.fail_pubsub:
                raise RedisError("simulated pubsub read failure")
            with self._lock:
                if self._queue:
                    return self._queue.popleft()
            if time.monotonic() >= deadline:
                return None
            await asyncio.sleep(0.01)

    async def unsubscribe(self, *channels: str) -> None:
        targets = channels or tuple(self._channels)
        with self._redis._lock:
            for ch in targets:
                subs = self._redis._subscribers.get(ch)
                if subs is not None:
                    subs.discard(self)
                    if not subs:
                        del self._redis._subscribers[ch]
                self._channels.discard(ch)

    async def aclose(self) -> None:
        with self._lock:
            self._closed = True
        await self.unsubscribe()


class _ThreadSafeFakePipeline:
    """Minimal async pipeline matching `RateLimiter`'s incr+expire usage."""

    def __init__(self, redis: ThreadSafeFakeRedis) -> None:
        self._redis = redis
        self._ops: list[tuple[str, tuple[Any, ...]]] = []

    def set(
        self, key: str, value: Any, ex: int | None = None, nx: bool = False
    ) -> _ThreadSafeFakePipeline:
        self._ops.append(("set", (key, str(value), ex, nx)))
        return self

    def incr(self, key: str) -> _ThreadSafeFakePipeline:
        self._ops.append(("incr", (key,)))
        return self

    def expire(self, key: str, seconds: int, nx: bool = False) -> _ThreadSafeFakePipeline:
        self._ops.append(("expire", (key, seconds, nx)))
        return self

    def ttl(self, key: str) -> _ThreadSafeFakePipeline:
        self._ops.append(("ttl", (key,)))
        return self

    async def execute(self) -> list[Any]:
        if self._redis.fail_ops:
            raise RedisError("simulated redis pipeline failure")
        results: list[Any] = []
        for op, args in self._ops:
            if op == "set":
                key, value, ex, nx = args
                with self._redis._lock:
                    self._redis._purge_expired_locked(key)
                    if nx and key in self._redis._store:
                        results.append(False)
                    else:
                        exp = time.monotonic() + ex if ex is not None else None
                        self._redis._store[key] = (value, exp)
                        results.append(True)
            elif op == "incr":
                results.append(await self._redis.incr(args[0]))
            elif op == "expire":
                key, seconds, nx = args
                with self._redis._lock:
                    entry = self._redis._store.get(key)
                    if entry is None or (nx and entry[1] is not None):
                        results.append(False)
                    else:
                        self._redis._store[key] = (entry[0], time.monotonic() + seconds)
                        results.append(True)
            elif op == "ttl":
                results.append(await self._redis.ttl(args[0]))
        self._ops.clear()
        return results

    async def __aenter__(self) -> _ThreadSafeFakePipeline:
        return self

    async def __aexit__(self, *args: Any) -> None:
        self._ops.clear()


class ThreadSafeFakeRedis:
    """Thread-safe async Redis subset covering SET/GETDEL/INCR/EXPIRE/PUBLISH/PUBSUB."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._store: dict[str, tuple[str, float | None]] = {}
        self._subscribers: dict[str, set[_ThreadSafeFakePubSub]] = {}
        self.fail_ops = False
        self.fail_pubsub = False

    def _purge_expired_locked(self, key: str) -> None:
        entry = self._store.get(key)
        if entry is not None and entry[1] is not None and time.monotonic() >= entry[1]:
            del self._store[key]

    async def set(self, key: str, value: str, ex: int | None = None) -> bool:
        if self.fail_ops:
            raise RedisError("simulated redis set failure")
        exp = time.monotonic() + ex if ex is not None else None
        with self._lock:
            self._store[key] = (str(value), exp)
        return True

    async def get(self, key: str) -> str | None:
        if self.fail_ops:
            raise RedisError("simulated redis get failure")
        with self._lock:
            self._purge_expired_locked(key)
            entry = self._store.get(key)
            return entry[0] if entry is not None else None

    async def getdel(self, key: str) -> str | None:
        if self.fail_ops:
            raise RedisError("simulated redis getdel failure")
        with self._lock:
            self._purge_expired_locked(key)
            entry = self._store.pop(key, None)
            return entry[0] if entry is not None else None

    async def incr(self, key: str) -> int:
        if self.fail_ops:
            raise RedisError("simulated redis incr failure")
        with self._lock:
            self._purge_expired_locked(key)
            entry = self._store.get(key)
            val = int(entry[0]) + 1 if entry is not None else 1
            exp = entry[1] if entry is not None else None
            self._store[key] = (str(val), exp)
            return val

    async def expire(self, key: str, seconds: int) -> bool:
        if self.fail_ops:
            raise RedisError("simulated redis expire failure")
        with self._lock:
            entry = self._store.get(key)
            if entry is None:
                return False
            self._store[key] = (entry[0], time.monotonic() + seconds)
            return True

    def pipeline(self, transaction: bool = True) -> _ThreadSafeFakePipeline:
        del transaction
        return _ThreadSafeFakePipeline(self)

    async def ttl(self, key: str) -> int:
        with self._lock:
            self._purge_expired_locked(key)
            entry = self._store.get(key)
            if entry is None:
                return -2
            if entry[1] is None:
                return -1
            return max(0, int(entry[1] - time.monotonic()))

    def pubsub(self) -> _ThreadSafeFakePubSub:
        return _ThreadSafeFakePubSub(self)

    def publish_sync(self, channel: str, message: str) -> int:
        with self._lock:
            subs = list(self._subscribers.get(channel, ()))
        for sub in subs:
            sub._enqueue(channel, message)
        return len(subs)

    async def publish(self, channel: str, message: str) -> int:
        if self.fail_pubsub:
            raise RedisError("simulated publish failure")
        return self.publish_sync(channel, message)

    async def aclose(self) -> None:
        return None


@contextmanager
def _ws_env(
    tmp_path: Path,
    *,
    client_host: str = "127.0.0.1",
    **settings_overrides: Any,
) -> Iterator[tuple[TestClient, Any, ThreadSafeFakeRedis, Settings]]:
    db_file = tmp_path / f"ws_m5_{uuid.uuid4().hex[:8]}.db"
    defaults: dict[str, Any] = {
        "app_env": "test",
        "app_debug": True,
        "log_level": "WARNING",
        "database_url": f"sqlite+aiosqlite:///{db_file.as_posix()}",
        "redis_url": "redis://localhost:6379/15",
        "jwt_secret_key": "test-ws-m5-jwt-secret-key-at-least-32-bytes",
        "rate_limit_enabled": True,
        "rate_limit_auth_requests": 100,
        "rate_limit_auth_window_seconds": 60,
        "email_provider": "mock",
        "cors_origins": [TEST_ORIGIN],
        "realtime_ticket_ttl_seconds": 30,
        "realtime_ticket_rate_limit_per_minute": 30,
        "realtime_max_connections_per_user": 10,
        "realtime_max_connection_seconds": 900,
        "realtime_reconcile_interval_seconds": 5.0,
        "realtime_empty_wakeup_recheck_ms": 100,
        "realtime_heartbeat_interval_seconds": 20.0,
        "realtime_session_recheck_seconds": 30.0,
        "realtime_handshake_timeout_seconds": 5.0,
        "artifacts_dir": str(tmp_path / "artifacts"),
    }
    defaults.update(settings_overrides)
    cfg = Settings(**defaults)
    engine = create_engine(cfg.database_url)
    factory = create_session_factory(engine)
    fake_redis = ThreadSafeFakeRedis()
    app = create_app(cfg)

    async def _override_db() -> Any:
        async with factory() as session:
            yield session

    app.dependency_overrides[get_db_session] = _override_db

    with TestClient(app, client=(client_host, 50000)) as client:
        async def _init_schema() -> None:
            async with engine.begin() as conn:
                await conn.run_sync(Base.metadata.create_all)

        client.portal.call(_init_schema)
        app.state.settings = cfg
        app.state.db_engine = engine
        app.state.session_factory = factory
        app.state.redis = fake_redis
        app.state.bridge_manager = BridgeConnectionManager()
        app.state.realtime_registry = RealtimeConnectionRegistry()
        try:
            yield client, factory, fake_redis, cfg
        finally:
            client.portal.call(engine.dispose)


def _register(client: TestClient, email: str) -> tuple[str, dict[str, str]]:
    res = client.post(
        "/api/v1/auth/desktop/register",
        json={"email": email, "password": "StrongPassword123!", "device_name": "W2Box"},
        headers=DESKTOP_HEADERS,
    )
    assert res.status_code == 201, res.text
    data = res.json()
    return data["user"]["id"], {
        "Authorization": f"Bearer {data['access_token']}",
        **DESKTOP_HEADERS,
    }


def _create_task(client: TestClient, headers: dict[str, str], objective: str) -> str:
    res = client.post("/api/v1/tasks", headers=headers, json={"objective": objective})
    assert res.status_code == 201, res.text
    return res.json()["id"]


def _issue_ticket(client: TestClient, headers: dict[str, str], task_id: str) -> dict[str, Any]:
    res = client.post("/api/v1/realtime/tickets", headers=headers, json={"task_id": task_id})
    assert res.status_code == 201, res.text
    return res.json()


def _insert_event(
    client: TestClient,
    factory: Any,
    *,
    task_id: str,
    user_id: str,
    sequence: int | None = None,
    event_type: str = "step.progress",
    payload: dict[str, Any] | None = None,
    new_task_status: str | None = None,
) -> int:
    async def _op() -> int:
        async with factory() as db:
            if sequence is None:
                cur_max = int(
                    await db.scalar(
                        sa.select(sa.func.coalesce(sa.func.max(TaskEvent.sequence), 0)).where(
                            TaskEvent.task_id == uuid.UUID(task_id)
                        )
                    )
                    or 0
                )
                seq = cur_max + 1
            else:
                seq = sequence
            db.add(
                TaskEvent(
                    task_id=uuid.UUID(task_id),
                    user_id=uuid.UUID(user_id),
                    sequence=seq,
                    event_type=event_type,
                    payload=payload or {"seq": seq},
                )
            )
            if new_task_status is not None:
                await db.execute(
                    sa.update(Task)
                    .where(Task.id == uuid.UUID(task_id))
                    .values(status=new_task_status)
                )
            await db.commit()
            return seq

    return int(client.portal.call(_op))


def _set_task_status(client: TestClient, factory: Any, task_id: str, status: str) -> None:
    async def _op() -> None:
        async with factory() as db:
            await db.execute(
                sa.update(Task).where(Task.id == uuid.UUID(task_id)).values(status=status)
            )
            await db.commit()

    client.portal.call(_op)


def test_realtime_ticket_rbac_own_scope_rate_limit_and_redis_outage(tmp_path: Path) -> None:
    with _ws_env(tmp_path, realtime_ticket_rate_limit_per_minute=3) as (
        client,
        factory,
        fake_redis,
        _cfg,
    ):
        # 401 unauthenticated
        assert (
            client.post("/api/v1/realtime/tickets", json={"task_id": str(uuid.uuid4())}).status_code
            == 401
        )

        owner_id, owner_hdr = _register(client, "w2-owner@example.com")
        other_id, other_hdr = _register(client, "w2-other@example.com")
        admin_id, admin_hdr = _register(client, "w2-admin@example.com")

        # Promote admin to SUPER_ADMIN — still blocked from owner's realtime stream (D-M5-4=a)
        async def _promote() -> None:
            async with factory() as db:
                await RBACService.ensure_seeded(db)
                role = await db.scalar(
                    sa.select(Role).where(Role.name == RoleName.SUPER_ADMIN.value)
                )
                assert role is not None
                db.add(UserRole(user_id=uuid.UUID(admin_id), role_id=role.id))
                await db.commit()

        client.portal.call(_promote)

        task_id = _create_task(client, owner_hdr, "Owner realtime ticket task")

        # 404 missing task, 403 cross-user, 403 SUPER_ADMIN cross-user
        assert (
            client.post(
                "/api/v1/realtime/tickets",
                headers=owner_hdr,
                json={"task_id": str(uuid.uuid4())},
            ).status_code
            == 404
        )
        assert (
            client.post(
                "/api/v1/realtime/tickets", headers=other_hdr, json={"task_id": task_id}
            ).status_code
            == 403
        )
        assert (
            client.post(
                "/api/v1/realtime/tickets", headers=admin_hdr, json={"task_id": task_id}
            ).status_code
            == 403
        )

        # Extra unknown fields rejected (extra="forbid")
        assert (
            client.post(
                "/api/v1/realtime/tickets",
                headers=owner_hdr,
                json={"task_id": task_id, "user_id": other_id},
            ).status_code
            == 422
        )

        # Custom role with empty permissions -> 403
        noperm_id, noperm_hdr = _register(client, "w2-noperm@example.com")

        async def _strip_perms() -> None:
            async with factory() as db:
                await RBACService.ensure_seeded(db)
                await db.execute(
                    sa.delete(UserRole).where(UserRole.user_id == uuid.UUID(noperm_id))
                )
                empty_role = Role(
                    name=f"EMPTY_{uuid.uuid4().hex[:6]}",
                    description="No permissions",
                    is_system=False,
                )
                db.add(empty_role)
                await db.flush()
                db.add(UserRole(user_id=uuid.UUID(noperm_id), role_id=empty_role.id))
                await db.commit()

        client.portal.call(_strip_perms)
        assert (
            client.post(
                "/api/v1/realtime/tickets",
                headers=noperm_hdr,
                json={"task_id": task_id},
            ).status_code
            == 403
        )

        # Rate limit: 404 check above consumed 1 of 3 slots; 2 more succeed (total=3), 4th -> 429
        for _ in range(2):
            res = client.post(
                "/api/v1/realtime/tickets", headers=owner_hdr, json={"task_id": task_id}
            )
            assert res.status_code == 201
            body = res.json()
            assert body["task_id"] == task_id
            assert body["ws_path"] == f"/api/v1/ws/tasks/{task_id}"
            assert body["ticket"]
        limited = client.post(
            "/api/v1/realtime/tickets", headers=owner_hdr, json={"task_id": task_id}
        )
        assert limited.status_code == 429
        assert "retry-after" in {k.lower() for k in limited.headers}

        # Redis error -> 503 fail closed
        fake_redis.fail_ops = True
        err_res = client.post(
            "/api/v1/realtime/tickets", headers=owner_hdr, json={"task_id": task_id}
        )
        assert err_res.status_code == 503
        fake_redis.fail_ops = False

        # Explicit app.state.redis = None -> 503 fail closed (even if global client exists)
        client.app.state.redis = None  # type: ignore[attr-defined]
        none_res = client.post(
            "/api/v1/realtime/tickets", headers=owner_hdr, json={"task_id": task_id}
        )
        assert none_res.status_code == 503
        assert owner_id != other_id


def test_ws_origin_wss_trusted_proxy_and_protocol_validation(tmp_path: Path) -> None:
    with _ws_env(
        tmp_path,
        client_host="127.0.0.1",
        realtime_require_wss=True,
        trusted_proxy_ips=["127.0.0.0/8"],
        realtime_handshake_timeout_seconds=0.2,
    ) as (client, _factory, _fake_redis, _cfg):
        _uid, hdr = _register(client, "w2-sec@example.com")
        task_id = _create_task(client, hdr, "Security checks task")
        ws_path = f"/api/v1/ws/tasks/{task_id}"

        # (a) Missing X-Forwarded-Proto under require_wss -> 4403
        with pytest.raises(WebSocketDisconnect) as exc, client.websocket_connect(
            ws_path, headers={"Origin": TEST_ORIGIN}
        ):
            pass
        assert exc.value.code == 4403

        # (b) Trusted proxy peer 127.0.0.1 with X-Forwarded-Proto: https -> accepted
        trusted_ticket = _issue_ticket(client, hdr, task_id)["ticket"]
        with client.websocket_connect(
            ws_path, headers={"Origin": TEST_ORIGIN, "X-Forwarded-Proto": "https"}
        ) as ws:
            ws.send_json({"type": "auth", "ticket": trusted_ticket, "after_sequence": 0})
            assert ws.receive_json()["type"] == "ready"

        # (c) Untrusted peer with spoofed X-Forwarded-Proto: https -> 4403
        client.app.state.settings = _cfg.model_copy(  # type: ignore[attr-defined]
            update={"trusted_proxy_ips": ["10.0.0.1/32"]}
        )
        with pytest.raises(WebSocketDisconnect) as exc, client.websocket_connect(
            ws_path, headers={"Origin": TEST_ORIGIN, "X-Forwarded-Proto": "https"}
        ):
            pass
        assert exc.value.code == 4403

        # Restore non-WSS for Origin & protocol checks
        client.app.state.settings = _cfg.model_copy(  # type: ignore[attr-defined]
            update={"realtime_require_wss": False}
        )

        # Missing, foreign, null Origin -> 4003
        for bad_headers in (
            {},
            {"Origin": "https://evil.example"},
            {"Origin": "null"},
        ):
            with pytest.raises(WebSocketDisconnect) as exc, client.websocket_connect(
                ws_path, headers=bad_headers
            ):
                pass
            assert exc.value.code == 4003

        # Handshake timeout -> 4401
        with client.websocket_connect(ws_path, headers={"Origin": TEST_ORIGIN}) as ws:
            err = ws.receive_json()
            assert err["type"] == "error"
            assert err["code"] == "AUTH_TIMEOUT"
            with pytest.raises(WebSocketDisconnect) as exc:
                ws.receive_json()
            assert exc.value.code == 4401

        # Oversize frame (>4096 bytes), malformed JSON, non-auth frame, negative seq -> 4400
        for bad_payload in (
            json.dumps({"type": "auth", "ticket": "a" * 5000, "after_sequence": 0}),
            "{not-valid-json",
            json.dumps({"type": "ping"}),
            json.dumps({"type": "auth", "ticket": "tok", "after_sequence": -1}),
        ):
            with client.websocket_connect(ws_path, headers={"Origin": TEST_ORIGIN}) as ws:
                ws.send_text(bad_payload)
                err = ws.receive_json()
                assert err["type"] == "error"
                with pytest.raises(WebSocketDisconnect) as exc:
                    ws.receive_json()
                assert exc.value.code == 4400


def test_ws_ticket_replay_cross_task_redis_outage_cap_and_max_lifetime(tmp_path: Path) -> None:
    with _ws_env(tmp_path, realtime_max_connections_per_user=2) as (
        client,
        _factory,
        fake_redis,
        _cfg,
    ):
        _uid, hdr = _register(client, "w2-limits@example.com")
        task_a = _create_task(client, hdr, "Task A for realtime checks")
        task_b = _create_task(client, hdr, "Task B for cross-task ticket test")

        # 1. Single-use ticket replay -> 4401
        t1 = _issue_ticket(client, hdr, task_a)["ticket"]
        with client.websocket_connect(
            f"/api/v1/ws/tasks/{task_a}", headers={"Origin": TEST_ORIGIN}
        ) as ws:
            ws.send_json({"type": "auth", "ticket": t1, "after_sequence": 0})
            ready = ws.receive_json()
            assert ready["type"] == "ready"
            assert ready["task_id"] == task_a
        with client.websocket_connect(
            f"/api/v1/ws/tasks/{task_a}", headers={"Origin": TEST_ORIGIN}
        ) as ws:
            ws.send_json({"type": "auth", "ticket": t1, "after_sequence": 0})
            err = ws.receive_json()
            assert err["type"] == "error"
            with pytest.raises(WebSocketDisconnect) as exc:
                ws.receive_json()
            assert exc.value.code == 4401

        # 2. Cross-task ticket -> 4403
        t_cross = _issue_ticket(client, hdr, task_a)["ticket"]
        with client.websocket_connect(
            f"/api/v1/ws/tasks/{task_b}", headers={"Origin": TEST_ORIGIN}
        ) as ws:
            ws.send_json({"type": "auth", "ticket": t_cross, "after_sequence": 0})
            err = ws.receive_json()
            assert err["type"] == "error"
            with pytest.raises(WebSocketDisconnect) as exc:
                ws.receive_json()
            assert exc.value.code == 4403

        # 3. Redis outage during WS auth -> 1011
        t_out = _issue_ticket(client, hdr, task_a)["ticket"]
        fake_redis.fail_ops = True
        with client.websocket_connect(
            f"/api/v1/ws/tasks/{task_a}", headers={"Origin": TEST_ORIGIN}
        ) as ws:
            ws.send_json({"type": "auth", "ticket": t_out, "after_sequence": 0})
            err = ws.receive_json()
            assert err["type"] == "error"
            with pytest.raises(WebSocketDisconnect) as exc:
                ws.receive_json()
            assert exc.value.code == 1011
        fake_redis.fail_ops = False

        # 4. Per-user concurrency cap (max 2 -> 3rd gets 4429, closing frees slot)
        tc1 = _issue_ticket(client, hdr, task_a)["ticket"]
        tc2 = _issue_ticket(client, hdr, task_a)["ticket"]
        tc3 = _issue_ticket(client, hdr, task_a)["ticket"]
        with (
            client.websocket_connect(
                f"/api/v1/ws/tasks/{task_a}", headers={"Origin": TEST_ORIGIN}
            ) as ws1,
            client.websocket_connect(
                f"/api/v1/ws/tasks/{task_a}", headers={"Origin": TEST_ORIGIN}
            ) as ws2,
        ):
            ws1.send_json({"type": "auth", "ticket": tc1, "after_sequence": 0})
            assert ws1.receive_json()["type"] == "ready"
            ws2.send_json({"type": "auth", "ticket": tc2, "after_sequence": 0})
            assert ws2.receive_json()["type"] == "ready"

            with client.websocket_connect(
                f"/api/v1/ws/tasks/{task_a}", headers={"Origin": TEST_ORIGIN}
            ) as ws3:
                ws3.send_json({"type": "auth", "ticket": tc3, "after_sequence": 0})
                err = ws3.receive_json()
                assert err["code"] == "CONNECTION_LIMIT_EXCEEDED"
                with pytest.raises(WebSocketDisconnect) as exc:
                    ws3.receive_json()
                assert exc.value.code == 4429

        # Slot released cleanly after disconnect
        tc4 = _issue_ticket(client, hdr, task_a)["ticket"]
        with client.websocket_connect(
            f"/api/v1/ws/tasks/{task_a}", headers={"Origin": TEST_ORIGIN}
        ) as ws4:
            ws4.send_json({"type": "auth", "ticket": tc4, "after_sequence": 0})
            assert ws4.receive_json()["type"] == "ready"

        # 5. Expired ticket -> 4401
        t_exp = _issue_ticket(client, hdr, task_a)["ticket"]
        import hashlib

        exp_key = f"realtime:ticket:{hashlib.sha256(t_exp.encode('utf-8')).hexdigest()}"
        client.portal.call(fake_redis.expire, exp_key, -1)
        with client.websocket_connect(
            f"/api/v1/ws/tasks/{task_a}", headers={"Origin": TEST_ORIGIN}
        ) as ws:
            ws.send_json({"type": "auth", "ticket": t_exp, "after_sequence": 0})
            err = ws.receive_json()
            assert err["type"] == "error"
            assert err["code"] == "INVALID_TICKET"
            with pytest.raises(WebSocketDisconnect) as exc:
                ws.receive_json()
            assert exc.value.code == 4401

        # 6. max_valid_until -> reauth_required + 4000 (skip initial seq 1)
        t_life = _issue_ticket(client, hdr, task_a)["ticket"]
        key = f"realtime:ticket:{hashlib.sha256(t_life.encode('utf-8')).hexdigest()}"
        raw = client.portal.call(fake_redis.get, key)
        payload = json.loads(raw)
        payload["max_valid_until"] = (datetime.now(UTC) + timedelta(milliseconds=200)).isoformat()
        client.portal.call(fake_redis.set, key, json.dumps(payload), 30)

        with client.websocket_connect(
            f"/api/v1/ws/tasks/{task_a}", headers={"Origin": TEST_ORIGIN}
        ) as ws:
            ws.send_json({"type": "auth", "ticket": t_life, "after_sequence": 1})
            assert ws.receive_json()["type"] == "ready"
            frame = ws.receive_json()
            assert frame["type"] == "reauth_required"
            assert frame["reason"] == "max_lifetime_reached"
            with pytest.raises(WebSocketDisconnect) as exc:
                ws.receive_json()
            assert exc.value.code == 4000


def test_ws_session_revocation_and_user_deactivation_block_events(tmp_path: Path) -> None:
    with _ws_env(
        tmp_path,
        realtime_session_recheck_seconds=0.15,
        realtime_reconcile_interval_seconds=5.0,
    ) as (client, factory, fake_redis, _cfg):
        uid, hdr = _register(client, "w2-revoke@example.com")
        task_id = _create_task(client, hdr, "Revocation test task")
        _set_task_status(client, factory, task_id, "running")
        seq1 = _insert_event(client, factory, task_id=task_id, user_id=uid)

        ticket = _issue_ticket(client, hdr, task_id)["ticket"]
        with client.websocket_connect(
            f"/api/v1/ws/tasks/{task_id}", headers={"Origin": TEST_ORIGIN}
        ) as ws:
            ws.send_json({"type": "auth", "ticket": ticket, "after_sequence": seq1 - 1})
            assert ws.receive_json()["type"] == "ready"
            ev1 = ws.receive_json()
            assert ev1["type"] == "event"
            assert ev1["event"]["sequence"] == seq1

            # Revoke session AND insert next event + publish wake-up -> MUST NOT deliver it!
            async def _revoke_and_emit() -> None:
                async with factory() as db:
                    await db.execute(
                        sa.update(UserSession)
                        .where(UserSession.user_id == uuid.UUID(uid))
                        .values(revoked_at=datetime.now(UTC))
                    )
                    db.add(
                        TaskEvent(
                            task_id=uuid.UUID(task_id),
                            user_id=uuid.UUID(uid),
                            sequence=seq1 + 1,
                            event_type="secret.after_revoke",
                            payload={"should_never_leak": True},
                        )
                    )
                    await db.commit()

            client.portal.call(_revoke_and_emit)
            fake_redis.publish_sync(f"{TASK_EVENT_CHANNEL_PREFIX}{task_id}", "{}")

            frame = ws.receive_json()
            assert frame["type"] == "error", f"Expected error frame, got {frame}"
            assert frame["code"] == "SESSION_INVALID"
            with pytest.raises(WebSocketDisconnect) as exc:
                ws.receive_json()
            assert exc.value.code == 4401

    # Also test account deactivation while idle
    with _ws_env(
        tmp_path,
        realtime_session_recheck_seconds=0.15,
        realtime_reconcile_interval_seconds=5.0,
    ) as (client, factory, _fake_redis, _cfg):
        uid, hdr = _register(client, "w2-deact@example.com")
        task_id = _create_task(client, hdr, "Deactivation test task")
        ticket = _issue_ticket(client, hdr, task_id)["ticket"]
        with client.websocket_connect(
            f"/api/v1/ws/tasks/{task_id}", headers={"Origin": TEST_ORIGIN}
        ) as ws:
            ws.send_json({"type": "auth", "ticket": ticket, "after_sequence": 1})
            assert ws.receive_json()["type"] == "ready"

            async def _deactivate() -> None:
                async with factory() as db:
                    await db.execute(
                        sa.update(User)
                        .where(User.id == uuid.UUID(uid))
                        .values(is_active=False)
                    )
                    await db.commit()

            client.portal.call(_deactivate)
            frame = ws.receive_json()
            assert frame["type"] == "error"
            assert frame["code"] == "SESSION_INVALID"
            with pytest.raises(WebSocketDisconnect) as exc:
                ws.receive_json()
            assert exc.value.code == 4401


def test_ws_f2_empty_wakeup_recheck_reconcile_pubsub_outage_and_terminal_states(
    tmp_path: Path,
) -> None:
    # 1. F2 pub/sub-before-commit: publish BEFORE DB insert; 100ms recheck delivers well under 5s
    with _ws_env(
        tmp_path,
        realtime_reconcile_interval_seconds=5.0,
        realtime_empty_wakeup_recheck_ms=100,
    ) as (client, factory, fake_redis, _cfg):
        uid, hdr = _register(client, "w2-f2@example.com")
        task_id = _create_task(client, hdr, "F2 commit lag task")
        _set_task_status(client, factory, task_id, "running")
        seq1 = _insert_event(client, factory, task_id=task_id, user_id=uid)

        ticket = _issue_ticket(client, hdr, task_id)["ticket"]
        with client.websocket_connect(
            f"/api/v1/ws/tasks/{task_id}", headers={"Origin": TEST_ORIGIN}
        ) as ws:
            ws.send_json({"type": "auth", "ticket": ticket, "after_sequence": seq1 - 1})
            ready = ws.receive_json()
            assert ready["latest_sequence"] == seq1
            assert ws.receive_json()["event"]["sequence"] == seq1

            # Publish wake-up BEFORE DB commit (F2)
            started = time.monotonic()
            fake_redis.publish_sync(f"{TASK_EVENT_CHANNEL_PREFIX}{task_id}", '{"hint":1}')
            timer = threading.Timer(
                0.03,
                lambda: _insert_event(
                    client, factory, task_id=task_id, user_id=uid, sequence=seq1 + 1
                ),
            )
            timer.start()
            try:
                ev2 = ws.receive_json()
                elapsed = time.monotonic() - started
            finally:
                timer.join(timeout=2.0)
            assert ev2["type"] == "event"
            assert ev2["event"]["sequence"] == seq1 + 1
            assert elapsed < 2.0, f"F2 recheck stalled too long: {elapsed:.2f}s"

    # 2. Missed pub/sub notification + Redis pub/sub outage fallback via reconcile tick
    with _ws_env(
        tmp_path,
        realtime_reconcile_interval_seconds=0.15,
    ) as (client, factory, fake_redis, _cfg):
        uid, hdr = _register(client, "w2-reconcile@example.com")
        task_id = _create_task(client, hdr, "Reconcile fallback task")
        _set_task_status(client, factory, task_id, "running")
        ticket = _issue_ticket(client, hdr, task_id)["ticket"]

        # Simulate Redis pub/sub outage (GETDEL/ticket ops still OK)
        fake_redis.fail_pubsub = True
        with client.websocket_connect(
            f"/api/v1/ws/tasks/{task_id}", headers={"Origin": TEST_ORIGIN}
        ) as ws:
            ws.send_json({"type": "auth", "ticket": ticket, "after_sequence": 0})
            ready = ws.receive_json()
            assert ready["type"] == "ready"
            initial_seq = ready["latest_sequence"]
            for _ in range(initial_seq):
                assert ws.receive_json()["type"] == "event"
            # Insert directly in DB with zero pub/sub notification
            seq_a = _insert_event(client, factory, task_id=task_id, user_id=uid)
            ev = ws.receive_json()
            assert ev["type"] == "event"
            assert ev["event"]["sequence"] == seq_a

            # `failed` task MUST stay open (retryable in M4) and answer ping
            seq_b = _insert_event(
                client,
                factory,
                task_id=task_id,
                user_id=uid,
                event_type="task.failed",
                new_task_status="failed",
            )
            ev_fail = ws.receive_json()
            assert ev_fail["event"]["sequence"] == seq_b
            ws.send_json({"type": "ping"})
            pong = ws.receive_json()
            assert pong["type"] == "heartbeat"

            # Unsupported post-auth frame closes 4400
            ws.send_json({"type": "auth", "ticket": "duplicate", "after_sequence": 0})
            err = ws.receive_json()
            assert err["type"] == "error"
            with pytest.raises(WebSocketDisconnect) as exc:
                ws.receive_json()
            assert exc.value.code == 4400

    # 3. `completed`, `cancelled`, `expired` drain remaining events and auto-close 1000
    for term_status in ("completed", "cancelled", "expired"):
        with _ws_env(tmp_path) as (client, factory, _fake_redis, _cfg):
            uid, hdr = _register(client, f"w2-{term_status}@example.com")
            task_id = _create_task(client, hdr, f"Terminal {term_status} task")
            seq_prev = _insert_event(client, factory, task_id=task_id, user_id=uid)
            seq_term = _insert_event(
                client,
                factory,
                task_id=task_id,
                user_id=uid,
                event_type=f"task.{term_status}",
                new_task_status=term_status,
            )
            ticket = _issue_ticket(client, hdr, task_id)["ticket"]
            with client.websocket_connect(
                f"/api/v1/ws/tasks/{task_id}", headers={"Origin": TEST_ORIGIN}
            ) as ws:
                ws.send_json({"type": "auth", "ticket": ticket, "after_sequence": seq_prev})
                ready = ws.receive_json()
                assert ready["type"] == "ready"
                assert ready["latest_sequence"] == seq_term
                ev = ws.receive_json()
                assert ev["type"] == "event"
                assert ev["event"]["sequence"] == seq_term
                with pytest.raises(WebSocketDisconnect) as exc:
                    ws.receive_json()
                assert exc.value.code == 1000

            # Reconnect with after_sequence=seq_term delivers zero duplicate events (close 1000)
            t_reconn = _issue_ticket(client, hdr, task_id)["ticket"]
            with client.websocket_connect(
                f"/api/v1/ws/tasks/{task_id}", headers={"Origin": TEST_ORIGIN}
            ) as ws:
                ws.send_json({"type": "auth", "ticket": t_reconn, "after_sequence": seq_term})
                ready = ws.receive_json()
                assert ready["type"] == "ready"
                assert ready["latest_sequence"] == seq_term
                with pytest.raises(WebSocketDisconnect) as exc:
                    ws.receive_json()
                assert exc.value.code == 1000
