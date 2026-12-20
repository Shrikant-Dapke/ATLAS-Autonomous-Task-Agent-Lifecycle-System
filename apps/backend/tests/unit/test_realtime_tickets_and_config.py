"""Unit tests for M5 Wave 2 realtime tickets, Origin validation, registry, and config."""

from __future__ import annotations

import hashlib
import json
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import fakeredis.aioredis
import pytest
from pydantic import ValidationError
from redis.exceptions import RedisError

from atlas.api.deps import AuthContext
from atlas.auth.models import User, UserSession
from atlas.core.config import Settings
from atlas.core.errors import (
    AuthenticationError,
    AuthorizationError,
    NotFoundError,
    ServiceUnavailableError,
)
from atlas.core.logging import redact_sensitive_fields
from atlas.db.session import create_session_factory
from atlas.rbac.permissions import PermissionCode
from atlas.realtime.tickets import (
    REALTIME_TICKET_PREFIX,
    RealtimeConnectionRegistry,
    RealtimeTicketService,
    is_origin_allowed,
    normalize_origin,
)
from atlas.tasks.models import Task

STRONG_JWT = "prod-unique-random-secret-key-at-least-32-bytes-long"
STRONG_HMAC = "prod-unique-hmac-key-at-least-16-chars"
STRONG_ENC = "prod-unique-exec-enc-key-at-least-32-bytes-long"


class _FailingRedis:
    async def set(self, *args: Any, **kwargs: Any) -> Any:
        raise RedisError("redis write failure")

    async def getdel(self, *args: Any, **kwargs: Any) -> Any:
        raise RedisError("redis read failure")


def test_realtime_settings_validation() -> None:
    # Default production config must remain valid without requiring new env vars
    prod = Settings(
        app_env="production",
        jwt_secret_key=STRONG_JWT,
        rate_limit_hmac_key=STRONG_HMAC,
        execution_input_encryption_key=STRONG_ENC,
        cookie_secure=True,
        frontend_url="https://atlas.example.com",
        cors_origins=["https://atlas.example.com"],
    )
    assert prod.is_realtime_wss_required() is True
    assert prod.get_realtime_allowed_origins() == ["https://atlas.example.com"]
    assert prod.realtime_ticket_ttl_seconds == 30
    assert prod.realtime_empty_wakeup_recheck_ms == 150
    assert prod.realtime_reconcile_interval_seconds == 5.0

    # Empty string normalizes to None
    blank = Settings(app_env="test", realtime_require_wss="")  # type: ignore[arg-type]
    assert blank.realtime_require_wss is None
    assert blank.is_realtime_wss_required() is False

    # staging/production rejects realtime_require_wss=False
    with pytest.raises(ValidationError):
        Settings(
            app_env="production",
            jwt_secret_key=STRONG_JWT,
            rate_limit_hmac_key=STRONG_HMAC,
            execution_input_encryption_key=STRONG_ENC,
            cookie_secure=True,
            frontend_url="https://atlas.example.com",
            cors_origins=["https://atlas.example.com"],
            realtime_require_wss=False,
        )

    # staging/production rejects http:// in explicit realtime_allowed_origins
    with pytest.raises(ValidationError):
        Settings(
            app_env="staging",
            jwt_secret_key=STRONG_JWT,
            rate_limit_hmac_key=STRONG_HMAC,
            execution_input_encryption_key=STRONG_ENC,
            cookie_secure=True,
            frontend_url="https://atlas.example.com",
            cors_origins=["https://atlas.example.com"],
            realtime_allowed_origins=["http://atlas.example.com"],
        )

    # All environments reject wildcard, null, paths, query, userinfo, and invalid ports
    for bad in (
        "*",
        "null",
        "https://*",
        "https://atlas.example.com/path",
        "https://atlas.example.com?foo=bar",
        "https://atlas.example.com#frag",
        "https://user:pass@atlas.example.com",
        "ws://atlas.example.com",
        "https://atlas.example.com:99999",
    ):
        with pytest.raises(ValidationError, match="REALTIME_ALLOWED_ORIGINS"):
            Settings(app_env="test", realtime_allowed_origins=[bad])

    valid_explicit = Settings(
        app_env="production",
        jwt_secret_key=STRONG_JWT,
        rate_limit_hmac_key=STRONG_HMAC,
        execution_input_encryption_key=STRONG_ENC,
        cookie_secure=True,
        frontend_url="https://atlas.example.com",
        cors_origins=["https://atlas.example.com"],
        realtime_allowed_origins=["https://ops.example.com"],
    )
    assert valid_explicit.get_realtime_allowed_origins() == ["https://ops.example.com"]


def test_origin_normalization_and_strict_matching() -> None:
    assert normalize_origin("HTTPS://Example.COM:443") == "https://example.com"
    assert normalize_origin("http://localhost:80") == "http://localhost"
    assert normalize_origin("http://127.0.0.1:3000") == "http://127.0.0.1:3000"
    assert normalize_origin("https://[::1]:8443") == "https://[::1]:8443"

    # Incoming headers reject trailing slashes, whitespace, null, paths, queries, userinfo
    for invalid in (
        "",
        "null",
        "NULL",
        "http://localhost:3000/",
        " http://localhost:3000",
        "http://localhost:3000/tasks",
        "http://localhost:3000?a=1",
        "http://localhost:3000#x",
        "http://user@localhost:3000",
        "ws://localhost:3000",
        "http://*",
    ):
        assert normalize_origin(invalid, allow_trailing_slash=False) is None

    # Config allowlist entries tolerate trailing slash
    assert normalize_origin("https://atlas.example.com/", allow_trailing_slash=True) == (
        "https://atlas.example.com"
    )

    allow = ["http://localhost:3000", "https://atlas.example.com/"]
    assert is_origin_allowed([(b"Origin", b"http://localhost:3000")], allow) is True
    assert is_origin_allowed([(b"origin", b"HTTPS://ATLAS.EXAMPLE.COM:443")], allow) is True
    # Reject missing, duplicate, null, foreign, trailing slash
    assert is_origin_allowed([], allow) is False
    assert (
        is_origin_allowed(
            [(b"Origin", b"http://localhost:3000"), (b"origin", b"http://localhost:3000")],
            allow,
        )
        is False
    )
    assert is_origin_allowed([(b"Origin", b"null")], allow) is False
    assert is_origin_allowed([(b"Origin", b"https://evil.example")], allow) is False
    assert is_origin_allowed([(b"Origin", b"http://localhost:3000/")], allow) is False


@pytest.mark.asyncio
async def test_ticket_issue_hash_only_ttl_clamping_and_single_use(
    test_engine: Any,
    fake_redis: fakeredis.aioredis.FakeRedis,
    test_settings: Settings,
) -> None:
    factory = create_session_factory(test_engine)
    now = datetime.now(UTC)
    cfg = test_settings.model_copy(
        update={
            "realtime_ticket_ttl_seconds": 30,
            "realtime_max_connection_seconds": 900,
            "jwt_access_token_expire_minutes": 15,
        }
    )

    async with factory() as db:
        user = User(
            id=uuid.uuid4(),
            email="rt-unit@example.com",
            password_hash="hash",
            is_active=True,
            account_status="active",
        )
        other = User(
            id=uuid.uuid4(),
            email="rt-other@example.com",
            password_hash="hash",
            is_active=True,
            account_status="active",
        )
        session = UserSession(
            id=uuid.uuid4(),
            user_id=user.id,
            refresh_token_hash="rt-unit-hash",
            expires_at=now + timedelta(seconds=120),  # shorter than JWT & max_conn
        )
        task = Task(
            id=uuid.uuid4(),
            user_id=user.id,
            title="Test Task",
            objective="Test realtime ticket objective",
            status="running",
        )
        db.add_all([user, other, session, task])
        await db.commit()

        auth = AuthContext(
            user=user,
            session=session,
            roles=frozenset({"USER"}),
            permissions=frozenset({PermissionCode.TASKS_READ_OWN.value}),
        )

        # Issue ticket
        res = await RealtimeTicketService.issue_ticket(
            db, redis=fake_redis, auth=auth, task_id=task.id, settings=cfg
        )
        assert res.task_id == task.id
        assert res.ws_path == f"/api/v1/ws/tasks/{task.id}"
        assert len(res.ticket) >= 32

        # Stored strictly under SHA-256 hash key; raw ticket absent from key & payload
        expected_hash = hashlib.sha256(res.ticket.encode("utf-8")).hexdigest()
        keys = await fake_redis.keys("*")
        assert keys == [f"{REALTIME_TICKET_PREFIX}{expected_hash}"]
        stored_raw = await fake_redis.get(keys[0])
        assert stored_raw is not None
        assert res.ticket not in stored_raw
        stored = json.loads(stored_raw)
        assert stored["user_id"] == str(user.id)
        assert stored["session_id"] == str(session.id)
        assert stored["task_id"] == str(task.id)
        ttl = await fake_redis.ttl(keys[0])
        assert 1 <= ttl <= 30

        # max_valid_until clamped to session.expires_at (120s < 900s)
        max_valid = datetime.fromisoformat(stored["max_valid_until"])
        assert abs((max_valid - session.expires_at.replace(tzinfo=UTC)).total_seconds()) < 2

        # Single-use GETDEL consume succeeds once, replay returns None
        consumed = await RealtimeTicketService.consume_ticket(fake_redis, res.ticket)
        assert consumed is not None
        assert consumed.user_id == user.id
        assert consumed.session_id == session.id
        assert consumed.task_id == task.id
        assert consumed.ticket_hash == expected_hash
        assert await RealtimeTicketService.consume_ticket(fake_redis, res.ticket) is None

        # Cross-user denied, missing task 404, missing session 401
        other_session = UserSession(
            id=uuid.uuid4(),
            user_id=other.id,
            refresh_token_hash="rt-other-hash",
            expires_at=now + timedelta(hours=1),
        )
        other_auth = AuthContext(
            user=other,
            session=other_session,
            roles=frozenset({"ADMIN", "SUPER_ADMIN"}),
            permissions=frozenset({PermissionCode.TASKS_READ_OWN.value}),
        )
        with pytest.raises(AuthorizationError):
            await RealtimeTicketService.issue_ticket(
                db, redis=fake_redis, auth=other_auth, task_id=task.id, settings=cfg
            )
        with pytest.raises(NotFoundError):
            await RealtimeTicketService.issue_ticket(
                db, redis=fake_redis, auth=auth, task_id=uuid.uuid4(), settings=cfg
            )
        with pytest.raises(AuthenticationError):
            await RealtimeTicketService.issue_ticket(
                db,
                redis=fake_redis,
                auth=AuthContext(user=user, session=None),
                task_id=task.id,
                settings=cfg,
            )

        # Redis None or RedisError fails closed with 503 ServiceUnavailableError
        with pytest.raises(ServiceUnavailableError):
            await RealtimeTicketService.issue_ticket(
                db, redis=None, auth=auth, task_id=task.id, settings=cfg
            )
        with pytest.raises(ServiceUnavailableError):
            await RealtimeTicketService.issue_ticket(
                db, redis=_FailingRedis(), auth=auth, task_id=task.id, settings=cfg
            )
        with pytest.raises(ServiceUnavailableError):
            await RealtimeTicketService.consume_ticket(None, res.ticket)
        with pytest.raises(ServiceUnavailableError):
            await RealtimeTicketService.consume_ticket(_FailingRedis(), res.ticket)


@pytest.mark.asyncio
async def test_connection_registry_cap_and_release() -> None:
    reg = RealtimeConnectionRegistry()
    uid = uuid.uuid4()
    assert await reg.try_acquire(uid, "c1", max_connections=2) is True
    assert await reg.try_acquire(uid, "c2", max_connections=2) is True
    assert await reg.try_acquire(uid, "c3", max_connections=2) is False
    assert await reg.active_count(uid) == 2

    await reg.release(uid, "c1")
    assert await reg.active_count(uid) == 1
    assert await reg.try_acquire(uid, "c3", max_connections=2) is True
    await reg.release(uid, "c2")
    await reg.release(uid, "c3")
    assert await reg.active_count(uid) == 0


def test_logging_redacts_ticket_fields() -> None:
    secret_ticket = "opaque-super-secret-ticket-value-123456"
    scrubbed = redact_sensitive_fields(
        None,
        "info",
        {
            "event": "realtime_ticket_issued",
            "ticket": secret_ticket,
            "nested": {"ticket": secret_ticket},
        },
    )
    assert scrubbed["ticket"] == "[REDACTED]"
    assert scrubbed["nested"]["ticket"] == "[REDACTED]"
    assert secret_ticket not in json.dumps(scrubbed)
