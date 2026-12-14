"""PostgreSQL-native concurrency tests exercising FOR UPDATE locks and Redis atomicity."""

import asyncio
import re
import uuid
from collections.abc import AsyncIterator
from dataclasses import dataclass

import pytest
import sqlalchemy as sa
from httpx import ASGITransport, AsyncClient
from redis.asyncio import Redis
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from atlas.audit.models import AuditLog
from atlas.auth.models import OAuthIdentity, User, UserSession
from atlas.auth.oauth_google import GoogleUserInfo
from atlas.auth.security import DESKTOP_TRANSPORT_HEADER, DESKTOP_TRANSPORT_VALUE
from atlas.auth.service import AuthService
from atlas.core.config import Settings
from atlas.db.session import create_engine, create_session_factory, get_db_session
from atlas.email.mock_provider import InMemoryEmailProvider
from atlas.main import create_app

DESKTOP_HEADERS = {DESKTOP_TRANSPORT_HEADER: DESKTOP_TRANSPORT_VALUE}


class _ConcurrentFakeGoogleOAuth:
    def __init__(self, email: str) -> None:
        self._email = email

    def build_authorization_url(
        self,
        *,
        state: str,
        code_challenge: str,
        nonce: str,
        redirect_uri: str | None = None,  # noqa: ARG002
    ) -> str:
        return (
            "https://accounts.google.com/o/oauth2/v2/auth"
            f"?state={state}&code_challenge={code_challenge}&nonce={nonce}"
        )

    async def exchange_code_and_verify(
        self,
        *,
        code: str,  # noqa: ARG002
        code_verifier: str,  # noqa: ARG002
        expected_nonce: str,
        redirect_uri: str | None = None,  # noqa: ARG002
    ) -> GoogleUserInfo:
        return GoogleUserInfo(
            sub=f"pg-sub-{uuid.uuid4().hex[:12]}",
            email=self._email,
            email_verified=True,
            name="Concurrent OAuth User",
            nonce=expected_nonce,
        )


@dataclass
class _PgConcurrencyHarness:
    app: object
    engine: AsyncEngine
    factory: async_sessionmaker[AsyncSession]
    redis: Redis
    outbox: InMemoryEmailProvider
    created_emails: list[str]


@pytest.fixture
async def pg_harness() -> AsyncIterator[_PgConcurrencyHarness]:
    base = Settings()
    cfg = base.model_copy(
        update={
            "app_env": "test",
            "log_level": "WARNING",
            "email_provider": "mock",
            "rate_limit_enabled": False,
            "auth_max_failed_login_attempts": 2,
            "google_client_id": "pg-test-client-id",
            "google_client_secret": "pg-test-client-secret",
        }
    )
    engine = create_engine(cfg.database_url)
    factory = create_session_factory(engine)
    redis = Redis.from_url(cfg.redis_url, decode_responses=True)
    outbox = InMemoryEmailProvider()

    app = create_app(cfg)
    app.state.settings = cfg
    app.state.db_engine = engine
    app.state.session_factory = factory
    app.state.redis = redis
    app.state.email_provider = outbox

    async def _override_db() -> AsyncIterator[AsyncSession]:
        async with factory() as session:
            yield session

    app.dependency_overrides[get_db_session] = _override_db

    harness = _PgConcurrencyHarness(
        app=app,
        engine=engine,
        factory=factory,
        redis=redis,
        outbox=outbox,
        created_emails=[],
    )
    try:
        yield harness
    finally:
        if harness.created_emails:
            async with factory() as cleanup:
                user_ids = (
                    await cleanup.scalars(
                        sa.select(User.id).where(User.email.in_(harness.created_emails))
                    )
                ).all()
                if user_ids:
                    await cleanup.execute(
                        sa.delete(AuditLog).where(AuditLog.user_id.in_(user_ids))
                    )
                    await cleanup.execute(sa.delete(User).where(User.id.in_(user_ids)))
                    await cleanup.commit()
        await redis.aclose()
        await engine.dispose()


@pytest.mark.integration
@pytest.mark.asyncio
async def test_pg_concurrent_register_same_email_returns_409_not_500(
    pg_harness: _PgConcurrencyHarness,
) -> None:
    email = f"pg-race-reg-{uuid.uuid4().hex[:10]}@example.com"
    pg_harness.created_emails.append(email)
    transport = ASGITransport(app=pg_harness.app)  # type: ignore[arg-type]

    async def _do_register() -> int:
        async with AsyncClient(transport=transport, base_url="http://testserver") as client:
            res = await client.post(
                "/api/v1/auth/register",
                json={"email": email, "password": "StrongPassword1"},
            )
            return res.status_code

    statuses = await asyncio.gather(_do_register(), _do_register())
    assert sorted(statuses) == [201, 409]


@pytest.mark.integration
@pytest.mark.asyncio
async def test_pg_concurrent_refresh_rotation_triggers_reuse_detection(
    pg_harness: _PgConcurrencyHarness,
) -> None:
    email = f"pg-race-ref-{uuid.uuid4().hex[:10]}@example.com"
    pg_harness.created_emails.append(email)
    transport = ASGITransport(app=pg_harness.app)  # type: ignore[arg-type]

    async with AsyncClient(transport=transport, base_url="http://testserver") as client:
        reg = await client.post(
            "/api/v1/auth/desktop/register",
            headers=DESKTOP_HEADERS,
            json={"email": email, "password": "StrongPassword1"},
        )
        assert reg.status_code == 201
        raw_refresh = reg.json()["refresh_token"]
        session_id = uuid.UUID(reg.json()["session_id"])

    async def _do_refresh() -> tuple[int, str | None, str | None]:
        async with AsyncClient(transport=transport, base_url="http://testserver") as client:
            res = await client.post(
                "/api/v1/auth/desktop/refresh",
                headers=DESKTOP_HEADERS,
                json={"refresh_token": raw_refresh},
            )
            body = res.json()
            code = body["error"]["code"] if "error" in body else None
            return res.status_code, code, body.get("refresh_token")

    results = await asyncio.gather(_do_refresh(), _do_refresh())
    results_by_status = sorted(results, key=lambda item: item[0])
    assert results_by_status[0][0] == 200
    assert results_by_status[1][0] == 401
    assert results_by_status[1][1] == "TOKEN_REUSE_DETECTED"

    # Family revocation triggered by concurrent reuse invalidates even Tx1's rotated token
    rotated_token = results_by_status[0][2]
    assert rotated_token
    async with AsyncClient(transport=transport, base_url="http://testserver") as client:
        follow_up = await client.post(
            "/api/v1/auth/desktop/refresh",
            headers=DESKTOP_HEADERS,
            json={"refresh_token": rotated_token},
        )
        assert follow_up.status_code == 401

    async with pg_harness.factory() as check_db:
        orig = await check_db.scalar(sa.select(UserSession).where(UserSession.id == session_id))
        assert orig is not None
        family_rows = (
            await check_db.scalars(
                sa.select(UserSession).where(UserSession.family_id == orig.family_id)
            )
        ).all()
        assert all(row.revoked_at is not None for row in family_rows)


@pytest.mark.integration
@pytest.mark.asyncio
async def test_pg_concurrent_verify_email_and_reset_password_single_use(
    pg_harness: _PgConcurrencyHarness,
) -> None:
    email = f"pg-race-tok-{uuid.uuid4().hex[:10]}@example.com"
    pg_harness.created_emails.append(email)
    transport = ASGITransport(app=pg_harness.app)  # type: ignore[arg-type]

    async with AsyncClient(transport=transport, base_url="http://testserver") as client:
        reg = await client.post(
            "/api/v1/auth/register",
            json={"email": email, "password": "StrongPassword1"},
        )
        assert reg.status_code == 201
        verify_match = re.search(
            r"token:\s*([A-Za-z0-9_-]+)", pg_harness.outbox.outbox[-1].text_body
        )
        assert verify_match is not None
        verify_token = verify_match.group(1)

    async def _verify() -> int:
        async with AsyncClient(transport=transport, base_url="http://testserver") as client:
            res = await client.post("/api/v1/auth/verify-email", json={"token": verify_token})
            return res.status_code

    verify_statuses = await asyncio.gather(_verify(), _verify())
    assert sorted(verify_statuses) == [200, 401]

    async with AsyncClient(transport=transport, base_url="http://testserver") as client:
        forgot = await client.post("/api/v1/auth/forgot-password", json={"email": email})
        assert forgot.status_code == 200
        reset_match = re.search(
            r"token:\s*([A-Za-z0-9_-]+)", pg_harness.outbox.outbox[-1].text_body
        )
        assert reset_match is not None
        reset_token = reset_match.group(1)

    async def _reset() -> int:
        async with AsyncClient(transport=transport, base_url="http://testserver") as client:
            res = await client.post(
                "/api/v1/auth/reset-password",
                json={"token": reset_token, "new_password": "NewStrongPassword2"},
            )
            return res.status_code

    reset_statuses = await asyncio.gather(_reset(), _reset())
    assert sorted(reset_statuses) == [200, 401]


@pytest.mark.integration
@pytest.mark.asyncio
async def test_pg_concurrent_login_lockout_race_consistency(
    pg_harness: _PgConcurrencyHarness,
) -> None:
    email = f"pg-race-lock-{uuid.uuid4().hex[:10]}@example.com"
    pg_harness.created_emails.append(email)
    transport = ASGITransport(app=pg_harness.app)  # type: ignore[arg-type]

    async with AsyncClient(transport=transport, base_url="http://testserver") as client:
        await client.post(
            "/api/v1/auth/register",
            json={"email": email, "password": "StrongPassword1"},
        )
        # First failure (lockout threshold is 2)
        first_fail = await client.post(
            "/api/v1/auth/login",
            json={"email": email, "password": "WrongPassword1"},
        )
        assert first_fail.status_code == 401

    async def _login(password: str) -> int:
        async with AsyncClient(transport=transport, base_url="http://testserver") as client:
            res = await client.post(
                "/api/v1/auth/desktop/login",
                headers=DESKTOP_HEADERS,
                json={"email": email, "password": password},
            )
            return res.status_code

    statuses = await asyncio.gather(_login("WrongPassword1"), _login("StrongPassword1"))
    # Because User row is locked FOR UPDATE:
    # - Either WrongPassword1 wins first (401 -> locks account) and StrongPassword1 sees 423,
    # - Or StrongPassword1 wins first (200 -> resets counter) and WrongPassword1 sees 401.
    assert sorted(statuses) in ([200, 401], [401, 423])

    async with pg_harness.factory() as check_db:
        user = await check_db.scalar(sa.select(User).where(User.email == email))
        assert user is not None
        if 423 in statuses:
            assert user.locked_until is not None
            assert user.failed_login_attempts >= 2
        else:
            assert user.locked_until is None
            assert user.failed_login_attempts == 1


@pytest.mark.integration
@pytest.mark.asyncio
async def test_pg_concurrent_oauth_callback_single_use_state(
    pg_harness: _PgConcurrencyHarness,
) -> None:
    email = f"pg-race-oauth-{uuid.uuid4().hex[:10]}@example.com"
    pg_harness.created_emails.append(email)
    pg_harness.app.state.google_oauth_client = _ConcurrentFakeGoogleOAuth(email)  # type: ignore[attr-defined]
    transport = ASGITransport(app=pg_harness.app)  # type: ignore[arg-type]

    async with AsyncClient(transport=transport, base_url="http://testserver") as starter:
        start = await starter.get("/api/v1/auth/oauth/google/start")
        assert start.status_code == 200
        state = start.json()["state"]
        oauth_cookie = starter.cookies.get("atlas_oauth_state")
        assert oauth_cookie

    async def _callback() -> int:
        async with AsyncClient(transport=transport, base_url="http://testserver") as client:
            client.cookies.set("atlas_oauth_state", oauth_cookie)
            res = await client.get(
                "/api/v1/auth/oauth/google/callback",
                params={"code": "oauth-code-1", "state": state},
            )
            return res.status_code

    statuses = await asyncio.gather(_callback(), _callback())
    assert sorted(statuses) == [200, 401]


async def _run_reset_vs_refresh_case(
    pg_harness: _PgConcurrencyHarness,
    monkeypatch: pytest.MonkeyPatch,
    order: str,
) -> None:
    from atlas.auth.service import RequestMetadata
    from atlas.core.errors import AuthenticationError

    email = f"pg-det-reset-{order}-{uuid.uuid4().hex[:8]}@example.com"
    pg_harness.created_emails.append(email)
    transport = ASGITransport(app=pg_harness.app)  # type: ignore[arg-type]

    async with AsyncClient(transport=transport, base_url="http://testserver") as client:
        reg = await client.post(
            "/api/v1/auth/desktop/register",
            headers=DESKTOP_HEADERS,
            json={"email": email, "password": "StrongPassword1"},
        )
        assert reg.status_code == 201
        raw_refresh = reg.json()["refresh_token"]
        user_id = uuid.UUID(reg.json()["user"]["id"])

        forgot = await client.post("/api/v1/auth/forgot-password", json={"email": email})
        assert forgot.status_code == 200
        reset_match = re.search(
            r"token:\s*([A-Za-z0-9_-]+)", pg_harness.outbox.outbox[-1].text_body
        )
        assert reset_match is not None
        reset_token = reset_match.group(1)

    first_acquired = asyncio.Event()
    second_waiting = asyncio.Event()
    orig_lock_user = AuthService._lock_user

    async def _coordinated_lock_user(
        self: AuthService, target_user_id: uuid.UUID
    ) -> User | None:
        # Tag calls via asyncio Task name to force deterministic lock ordering
        task = asyncio.current_task()
        name = task.get_name() if task else ""
        if (order == "reset_first" and name == "reset_task") or (
            order == "refresh_first" and name == "refresh_task"
        ):
            locked = await orig_lock_user(self, target_user_id)
            first_acquired.set()
            await asyncio.wait_for(second_waiting.wait(), timeout=5.0)
            await asyncio.sleep(0.05)  # Allow peer to block on PG row lock before commit
            return locked
        await asyncio.wait_for(first_acquired.wait(), timeout=5.0)
        second_waiting.set()
        return await orig_lock_user(self, target_user_id)

    with monkeypatch.context() as mp:
        mp.setattr(AuthService, "_lock_user", _coordinated_lock_user)

        async def _run_refresh() -> int:
            async with pg_harness.factory() as db:
                svc = AuthService(
                    db=db,
                    redis=pg_harness.redis,
                    settings=pg_harness.app.state.settings,  # type: ignore[attr-defined]
                    email_provider=pg_harness.outbox,
                    google_client=_ConcurrentFakeGoogleOAuth(email),
                )
                try:
                    await svc.refresh(
                        raw_refresh_token=raw_refresh,
                        meta=RequestMetadata(ip_address="127.0.0.1"),
                        expected_channel="desktop",
                    )
                    return 200
                except AuthenticationError:
                    return 401

        async def _run_reset() -> int:
            async with pg_harness.factory() as db:
                svc = AuthService(
                    db=db,
                    redis=pg_harness.redis,
                    settings=pg_harness.app.state.settings,  # type: ignore[attr-defined]
                    email_provider=pg_harness.outbox,
                    google_client=_ConcurrentFakeGoogleOAuth(email),
                )
                await svc.reset_password(
                    raw_token=reset_token,
                    new_password="ResetStrongPassword2",
                    meta=RequestMetadata(ip_address="127.0.0.1"),
                )
                return 200

        refresh_task = asyncio.create_task(_run_refresh(), name="refresh_task")
        reset_task = asyncio.create_task(_run_reset(), name="reset_task")
        refresh_status, reset_status = await asyncio.gather(refresh_task, reset_task)

    assert reset_status == 200
    if order == "reset_first":
        assert refresh_status == 401
    else:
        assert refresh_status == 200

    async with pg_harness.factory() as check_db:
        active_sessions = (
            await check_db.scalars(
                sa.select(UserSession).where(
                    UserSession.user_id == user_id,
                    UserSession.revoked_at.is_(None),
                )
            )
        ).all()
        assert active_sessions == []


@pytest.mark.integration
@pytest.mark.asyncio
async def test_pg_deterministic_refresh_vs_reset_password_no_surviving_sessions(
    pg_harness: _PgConcurrencyHarness,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Prove Global Lock Order prevents AB-BA deadlocks and 0 sessions survive reset_password."""
    await _run_reset_vs_refresh_case(pg_harness, monkeypatch, "reset_first")
    await _run_reset_vs_refresh_case(pg_harness, monkeypatch, "refresh_first")


@pytest.mark.integration
@pytest.mark.asyncio
async def test_pg_deterministic_family_advisory_lock_prevents_phantom_session(
    pg_harness: _PgConcurrencyHarness,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    email = f"pg-det-fam-{uuid.uuid4().hex[:10]}@example.com"
    pg_harness.created_emails.append(email)
    transport = ASGITransport(app=pg_harness.app)  # type: ignore[arg-type]

    async with AsyncClient(transport=transport, base_url="http://testserver") as client:
        reg = await client.post(
            "/api/v1/auth/desktop/register",
            headers=DESKTOP_HEADERS,
            json={"email": email, "password": "StrongPassword1"},
        )
        assert reg.status_code == 201
        raw_refresh = reg.json()["refresh_token"]
        session_id = uuid.UUID(reg.json()["session_id"])

    barrier = asyncio.Barrier(2)
    orig_lock = AuthService._lock_user

    async def _barrier_lock_user(self: AuthService, target_user_id: uuid.UUID) -> User | None:
        await asyncio.wait_for(barrier.wait(), timeout=5.0)
        return await orig_lock(self, target_user_id)

    with monkeypatch.context() as mp:
        # Synchronize at lock entry after initial unlocked lookup so both race on the family lock
        mp.setattr(AuthService, "_lock_user", _barrier_lock_user)

        async def _do_refresh(tok: str = raw_refresh) -> tuple[int, str | None]:
            async with AsyncClient(transport=transport, base_url="http://testserver") as client:
                res = await client.post(
                    "/api/v1/auth/desktop/refresh",
                    headers=DESKTOP_HEADERS,
                    json={"refresh_token": tok},
                )
                body = res.json()
                return res.status_code, body["error"]["code"] if "error" in body else None

        res1, res2 = await asyncio.gather(_do_refresh(), _do_refresh())

    statuses = sorted([res1, res2], key=lambda item: item[0])
    assert statuses[0] == (200, None)
    assert statuses[1] == (401, "TOKEN_REUSE_DETECTED")

    async with pg_harness.factory() as check_db:
        orig = await check_db.scalar(sa.select(UserSession).where(UserSession.id == session_id))
        assert orig is not None
        active_in_family = (
            await check_db.scalars(
                sa.select(UserSession).where(
                    UserSession.family_id == orig.family_id,
                    UserSession.revoked_at.is_(None),
                )
            )
        ).all()
        assert active_in_family == []

    # Sub-case 2: Rotate tok_0 -> tok_1 cleanly, then race refresh(tok_1) vs replay(tok_0)
    email2 = f"pg-det-fam2-{uuid.uuid4().hex[:10]}@example.com"
    pg_harness.created_emails.append(email2)
    async with AsyncClient(transport=transport, base_url="http://testserver") as client:
        reg2 = await client.post(
            "/api/v1/auth/desktop/register",
            headers=DESKTOP_HEADERS,
            json={"email": email2, "password": "StrongPassword1"},
        )
        assert reg2.status_code == 201
        tok_0 = reg2.json()["refresh_token"]
        sess2_id = uuid.UUID(reg2.json()["session_id"])
        rot1 = await client.post(
            "/api/v1/auth/desktop/refresh",
            headers=DESKTOP_HEADERS,
            json={"refresh_token": tok_0},
        )
        assert rot1.status_code == 200
        tok_1 = rot1.json()["refresh_token"]

    barrier2 = asyncio.Barrier(2)

    async def _barrier2_lock_user(
        self: AuthService, target_user_id: uuid.UUID
    ) -> User | None:
        await asyncio.wait_for(barrier2.wait(), timeout=5.0)
        return await orig_lock(self, target_user_id)

    with monkeypatch.context() as mp:
        mp.setattr(AuthService, "_lock_user", _barrier2_lock_user)

        async def _refresh_tok(tok: str) -> tuple[int, str | None]:
            async with AsyncClient(transport=transport, base_url="http://testserver") as c:
                res = await c.post(
                    "/api/v1/auth/desktop/refresh",
                    headers=DESKTOP_HEADERS,
                    json={"refresh_token": tok},
                )
                body = res.json()
                return res.status_code, body["error"]["code"] if "error" in body else None

        race_outcomes = sorted(
            await asyncio.gather(_refresh_tok(tok_1), _refresh_tok(tok_0)),
            key=lambda item: item[0],
        )

    assert race_outcomes in (
        [(200, None), (401, "TOKEN_REUSE_DETECTED")],
        [(401, "TOKEN_REUSE_DETECTED"), (401, "TOKEN_REUSE_DETECTED")],
    )
    async with pg_harness.factory() as check_db:
        orig2 = await check_db.scalar(sa.select(UserSession).where(UserSession.id == sess2_id))
        assert orig2 is not None
        surviving2 = (
            await check_db.scalars(
                sa.select(UserSession).where(
                    UserSession.family_id == orig2.family_id,
                    UserSession.revoked_at.is_(None),
                )
            )
        ).all()
        assert surviving2 == []


@pytest.mark.integration
@pytest.mark.asyncio
async def test_pg_deterministic_concurrent_oauth_linking_and_unlinking(
    pg_harness: _PgConcurrencyHarness,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    transport = ASGITransport(app=pg_harness.app)  # type: ignore[arg-type]

    class _BarrierFakeGoogle:
        def __init__(self, email: str, subs: list[str]) -> None:
            self._email = email
            self._subs = subs
            self._idx = 0
            self._barrier = asyncio.Barrier(len(subs))

        def build_authorization_url(
            self, *, state: str, code_challenge: str, nonce: str, **_kw: object
        ) -> str:
            return f"https://accounts.google.com/o/oauth2/v2/auth?state={state}&nonce={nonce}"

        async def exchange_code_and_verify(
            self, *, expected_nonce: str, **_kw: object
        ) -> GoogleUserInfo:
            # Wait so BOTH requests pass unlocked existing_identity lookup before locking/inserting
            idx = self._idx
            self._idx += 1
            sub = self._subs[min(idx, len(self._subs) - 1)]
            await asyncio.wait_for(self._barrier.wait(), timeout=5.0)
            return GoogleUserInfo(
                sub=sub,
                email=self._email,
                email_verified=True,
                name="Barrier OAuth",
                nonce=expected_nonce,
            )

    # 1) Branch 1: Concurrent authenticated explicit OAuth linking by two users for the SAME
    # Google subject -> synchronized before flush, PG uq_oauth_provider_user raises IntegrityError
    # on loser -> Branch 1 maps it cleanly to 409 OAUTH_CONCURRENT_CONFLICT.
    email_b1a = f"pg-det-link-b1a-{uuid.uuid4().hex[:8]}@example.com"
    email_b1b = f"pg-det-link-b1b-{uuid.uuid4().hex[:8]}@example.com"
    pg_harness.created_emails.extend([email_b1a, email_b1b])
    shared_b1_sub = f"sub-b1-shared-{uuid.uuid4().hex[:8]}"
    pg_harness.app.state.google_oauth_client = _BarrierFakeGoogle(  # type: ignore[attr-defined]
        email_b1a, [shared_b1_sub, shared_b1_sub]
    )

    async with AsyncClient(transport=transport, base_url="http://testserver") as c:
        reg_a = await c.post(
            "/api/v1/auth/register",
            json={"email": email_b1a, "password": "StrongPassword1"},
        )
        reg_b = await c.post(
            "/api/v1/auth/register",
            json={"email": email_b1b, "password": "StrongPassword1"},
        )
        assert reg_a.status_code == 201 and reg_b.status_code == 201
        tok_a = reg_a.json()["access_token"]
        tok_b = reg_b.json()["access_token"]
        uid_a = uuid.UUID(reg_a.json()["user"]["id"])

    async def _start_and_cb(bearer: str | None = None) -> tuple[int, str | None]:
        hdrs = {"Authorization": f"Bearer {bearer}"} if bearer else {}
        async with AsyncClient(transport=transport, base_url="http://testserver") as c:
            s = await c.get("/api/v1/auth/oauth/google/start", headers=hdrs)
            assert s.status_code == 200
            cb = await c.get(
                "/api/v1/auth/oauth/google/callback",
                params={"code": "c", "state": s.json()["state"]},
            )
            body = cb.json()
            return cb.status_code, body["error"]["code"] if "error" in body else None

    issue_barrier = asyncio.Barrier(2)
    orig_issue = AuthService._issue_session_and_tokens

    async def _barrier_before_flush(self: AuthService, **kwargs: object):  # type: ignore[no-untyped-def]
        await asyncio.wait_for(issue_barrier.wait(), timeout=5.0)
        return await orig_issue(self, **kwargs)  # type: ignore[arg-type]

    with monkeypatch.context() as mp:
        mp.setattr(AuthService, "_issue_session_and_tokens", _barrier_before_flush)
        b1_res = sorted(
            await asyncio.gather(_start_and_cb(tok_a), _start_and_cb(tok_b)),
            key=lambda item: item[0],
        )
    assert b1_res[0] == (200, None)
    assert b1_res[1] == (409, "OAUTH_CONCURRENT_CONFLICT")
    async with pg_harness.factory() as check_db:
        b1_identities = (
            await check_db.scalars(
                sa.select(OAuthIdentity).where(
                    OAuthIdentity.provider == "google",
                    OAuthIdentity.provider_user_id == shared_b1_sub,
                )
            )
        ).all()
        assert len(b1_identities) == 1

    # 2) Branch 3: Concurrent unauthenticated auto-link to verified local account
    email_b3 = f"pg-det-link-b3-{uuid.uuid4().hex[:8]}@example.com"
    pg_harness.created_emails.append(email_b3)
    b3_sub = f"sub-b3-{uuid.uuid4().hex[:8]}"
    pg_harness.app.state.google_oauth_client = _BarrierFakeGoogle(email_b3, [b3_sub, b3_sub])  # type: ignore[attr-defined]
    async with AsyncClient(transport=transport, base_url="http://testserver") as c:
        reg3 = await c.post(
            "/api/v1/auth/register",
            json={"email": email_b3, "password": "StrongPassword1"},
        )
        assert reg3.status_code == 201
        b3_uid = uuid.UUID(reg3.json()["user"]["id"])
        b3_tok = reg3.json()["access_token"]
        verify_match = re.search(
            r"token:\s*([A-Za-z0-9_-]+)", pg_harness.outbox.outbox[-1].text_body
        )
        assert verify_match is not None
        assert (
            await c.post("/api/v1/auth/verify-email", json={"token": verify_match.group(1)})
        ).status_code == 200

    b3_res = sorted(await asyncio.gather(_start_and_cb(), _start_and_cb()), key=lambda x: x[0])
    assert b3_res[0] == (200, None)
    assert b3_res[1] == (409, "OAUTH_CONCURRENT_CONFLICT")
    async with pg_harness.factory() as check_db:
        b3_identities = (
            await check_db.scalars(
                sa.select(OAuthIdentity).where(OAuthIdentity.user_id == b3_uid)
            )
        ).all()
        assert len(b3_identities) == 1

    # 3) Concurrent OAuth unlink with password set -> [200, 404], 0 identities left
    unlink_barrier = asyncio.Barrier(2)
    orig_lock = AuthService._lock_user

    async def _unlink_barrier_lock(self: AuthService, uid: uuid.UUID) -> User | None:
        await asyncio.wait_for(unlink_barrier.wait(), timeout=5.0)
        return await orig_lock(self, uid)

    with monkeypatch.context() as mp:
        mp.setattr(AuthService, "_lock_user", _unlink_barrier_lock)

        # b3_uid has password + 1 auto-linked google identity
        async def _do_unlink() -> int:
            async with AsyncClient(transport=transport, base_url="http://testserver") as c:
                res = await c.delete(
                    "/api/v1/auth/oauth/identities/google",
                    headers={"Authorization": f"Bearer {b3_tok}"},
                )
                return res.status_code

        unlink_statuses = sorted(await asyncio.gather(_do_unlink(), _do_unlink()))
    assert unlink_statuses == [200, 404]

    async with pg_harness.factory() as check_db:
        remaining = (
            await check_db.scalars(
                sa.select(OAuthIdentity).where(OAuthIdentity.user_id == b3_uid)
            )
        ).all()
        assert remaining == []
    _ = uid_a

    # 4) Concurrent unlink of 2 different providers on passwordless user preserves last auth
    email_pwless = f"pg-det-pwless-{uuid.uuid4().hex[:8]}@example.com"
    pg_harness.created_emails.append(email_pwless)
    pg_harness.app.state.google_oauth_client = _ConcurrentFakeGoogleOAuth(email_pwless)  # type: ignore[attr-defined]
    async with AsyncClient(transport=transport, base_url="http://testserver") as c:
        s = await c.get("/api/v1/auth/oauth/google/start")
        cb = await c.get(
            "/api/v1/auth/oauth/google/callback",
            params={"code": "c", "state": s.json()["state"]},
        )
        assert cb.status_code == 200
        pwless_tok = cb.json()["access_token"]
        pwless_uid = uuid.UUID(cb.json()["user"]["id"])

    async with pg_harness.factory() as seed_db:
        seed_db.add(
            OAuthIdentity(
                user_id=pwless_uid,
                provider="github",
                provider_user_id=f"gh-{uuid.uuid4().hex[:8]}",
                email=email_pwless,
                email_verified=True,
                profile_json={},
            )
        )
        await seed_db.commit()

    pwless_barrier = asyncio.Barrier(2)

    async def _pwless_barrier_lock(self: AuthService, uid: uuid.UUID) -> User | None:
        await asyncio.wait_for(pwless_barrier.wait(), timeout=5.0)
        return await orig_lock(self, uid)

    with monkeypatch.context() as mp:
        mp.setattr(AuthService, "_lock_user", _pwless_barrier_lock)

        async def _unlink_provider(provider: str) -> tuple[int, str | None]:
            async with AsyncClient(transport=transport, base_url="http://testserver") as c:
                res = await c.delete(
                    f"/api/v1/auth/oauth/identities/{provider}",
                    headers={"Authorization": f"Bearer {pwless_tok}"},
                )
                body = res.json()
                return res.status_code, body["error"]["code"] if "error" in body else None

        pwless_res = sorted(
            await asyncio.gather(_unlink_provider("google"), _unlink_provider("github")),
            key=lambda x: x[0],
        )
    assert pwless_res[0] == (200, None)
    assert pwless_res[1] == (409, "CANNOT_UNLINK_LAST_AUTH_METHOD")

    async with pg_harness.factory() as check_db:
        surviving = (
            await check_db.scalars(
                sa.select(OAuthIdentity).where(OAuthIdentity.user_id == pwless_uid)
            )
        ).all()
        assert len(surviving) == 1


@pytest.mark.integration
@pytest.mark.asyncio
async def test_pg_deterministic_change_password_vs_reset_password_no_stale_override(
    pg_harness: _PgConcurrencyHarness,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test A: stale identity-map UserSession/User must refresh after reset_password commit."""
    from contextvars import ContextVar

    from atlas.auth.security import verify_password

    email = f"pg-det-chg-reset-{uuid.uuid4().hex[:8]}@example.com"
    pg_harness.created_emails.append(email)
    transport = ASGITransport(app=pg_harness.app)  # type: ignore[arg-type]

    async with AsyncClient(transport=transport, base_url="http://testserver") as client:
        reg = await client.post(
            "/api/v1/auth/desktop/register",
            headers=DESKTOP_HEADERS,
            json={"email": email, "password": "OldStrongPassword1"},
        )
        assert reg.status_code == 201
        access_token = reg.json()["access_token"]
        user_id = uuid.UUID(reg.json()["user"]["id"])

        forgot = await client.post("/api/v1/auth/forgot-password", json={"email": email})
        assert forgot.status_code == 200
        reset_match = re.search(
            r"token:\s*([A-Za-z0-9_-]+)", pg_harness.outbox.outbox[-1].text_body
        )
        assert reset_match is not None
        reset_token = reset_match.group(1)

    role_var: ContextVar[str | None] = ContextVar("test_a_role", default=None)
    change_before_lock = asyncio.Event()
    reset_committed = asyncio.Event()
    orig_lock_user = AuthService._lock_user

    async def _pause_change_before_lock(
        self: AuthService, target_user_id: uuid.UUID
    ) -> User | None:
        if role_var.get() == "change_task":
            change_before_lock.set()
            await asyncio.wait_for(reset_committed.wait(), timeout=5.0)
        return await orig_lock_user(self, target_user_id)

    async def _run_change() -> tuple[int, str | None]:
        # Independent FastAPI request -> _resolve_auth_context preloads identity_map,
        # then change_password pauses before _lock_user.
        role_var.set("change_task")
        async with AsyncClient(transport=transport, base_url="http://testserver") as client:
            res = await client.post(
                "/api/v1/auth/change-password",
                headers={"Authorization": f"Bearer {access_token}"},
                json={
                    "current_password": "OldStrongPassword1",
                    "new_password": "AttackerNewPassword3",
                },
            )
            body = res.json()
            return res.status_code, body["error"]["code"] if "error" in body else None

    async def _run_reset() -> int:
        await asyncio.wait_for(change_before_lock.wait(), timeout=5.0)
        async with AsyncClient(transport=transport, base_url="http://testserver") as client:
            res = await client.post(
                "/api/v1/auth/reset-password",
                json={"token": reset_token, "new_password": "ResetStrongPassword2"},
            )
            status_code = res.status_code
        reset_committed.set()
        return status_code

    with monkeypatch.context() as mp:
        mp.setattr(AuthService, "_lock_user", _pause_change_before_lock)
        change_task = asyncio.create_task(_run_change(), name="change_task")
        reset_task = asyncio.create_task(_run_reset(), name="reset_task")
        (change_status, change_code), reset_status = await asyncio.gather(
            change_task, reset_task
        )

    assert reset_status == 200
    assert change_status == 401
    assert change_code == "SESSION_REVOKED"

    async with pg_harness.factory() as check_db:
        db_user = await check_db.scalar(sa.select(User).where(User.id == user_id))
        assert db_user is not None
        assert verify_password("ResetStrongPassword2", db_user.password_hash) is True
        assert verify_password("AttackerNewPassword3", db_user.password_hash) is False
        active_sessions = (
            await check_db.scalars(
                sa.select(UserSession).where(
                    UserSession.user_id == user_id,
                    UserSession.revoked_at.is_(None),
                )
            )
        ).all()
        assert active_sessions == []


@pytest.mark.integration
@pytest.mark.asyncio
async def test_pg_deterministic_oauth_branch2_login_vs_unlink_returns_409(
    pg_harness: _PgConcurrencyHarness,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test B: concurrent unlink during OAuth Branch 2 login returns 409 (no StaleDataError)."""
    email = f"pg-det-b2-unlink-{uuid.uuid4().hex[:8]}@example.com"
    fixed_sub = f"sub-branch2-{uuid.uuid4().hex[:8]}"
    pg_harness.created_emails.append(email)
    transport = ASGITransport(app=pg_harness.app)  # type: ignore[arg-type]

    class _FixedSubFakeGoogle:
        def build_authorization_url(
            self, *, state: str, code_challenge: str, nonce: str, **_kw: object
        ) -> str:
            return f"https://accounts.google.com/o/oauth2/v2/auth?state={state}&nonce={nonce}"

        async def exchange_code_and_verify(
            self, *, expected_nonce: str, **_kw: object
        ) -> GoogleUserInfo:
            return GoogleUserInfo(
                sub=fixed_sub,
                email=email,
                email_verified=True,
                name="Fixed OAuth User",
                nonce=expected_nonce,
            )

    pg_harness.app.state.google_oauth_client = _FixedSubFakeGoogle()  # type: ignore[attr-defined]

    async with AsyncClient(transport=transport, base_url="http://testserver") as c:
        reg = await c.post(
            "/api/v1/auth/register",
            json={"email": email, "password": "StrongPassword1"},
        )
        assert reg.status_code == 201
        tok = reg.json()["access_token"]
        user_id = uuid.UUID(reg.json()["user"]["id"])

        link_start = await c.get(
            "/api/v1/auth/oauth/google/start",
            headers={"Authorization": f"Bearer {tok}"},
        )
        assert link_start.status_code == 200
        link_cb = await c.get(
            "/api/v1/auth/oauth/google/callback",
            params={"code": "link-code", "state": link_start.json()["state"]},
        )
        assert link_cb.status_code == 200

    async with pg_harness.factory() as pre_db:
        pre_identities = (
            await pre_db.scalars(
                sa.select(OAuthIdentity).where(OAuthIdentity.user_id == user_id)
            )
        ).all()
        assert len(pre_identities) == 1
        pre_session_ids = set(
            (
                await pre_db.scalars(
                    sa.select(UserSession.id).where(UserSession.user_id == user_id)
                )
            ).all()
        )

    async with AsyncClient(transport=transport, base_url="http://testserver") as starter:
        login_start = await starter.get("/api/v1/auth/oauth/google/start")
        assert login_start.status_code == 200
        login_state = login_start.json()["state"]
        login_cookie = starter.cookies.get("atlas_oauth_state")
        assert login_cookie

    from contextvars import ContextVar

    role_var: ContextVar[str | None] = ContextVar("test_b_role", default=None)
    branch2_after_lookup = asyncio.Event()
    unlink_committed = asyncio.Event()
    orig_lock_user = AuthService._lock_user

    async def _pause_branch2_before_lock(
        self: AuthService, target_user_id: uuid.UUID
    ) -> User | None:
        if role_var.get() == "oauth_branch2_task":
            branch2_after_lookup.set()
            await asyncio.wait_for(unlink_committed.wait(), timeout=5.0)
        return await orig_lock_user(self, target_user_id)

    async def _run_branch2_login() -> tuple[int, str | None]:
        role_var.set("oauth_branch2_task")
        async with AsyncClient(transport=transport, base_url="http://testserver") as c:
            c.cookies.set("atlas_oauth_state", login_cookie)
            res = await c.get(
                "/api/v1/auth/oauth/google/callback",
                params={"code": "login-code", "state": login_state},
            )
            body = res.json()
            return res.status_code, body["error"]["code"] if "error" in body else None

    async def _run_unlink() -> int:
        await asyncio.wait_for(branch2_after_lookup.wait(), timeout=5.0)
        async with AsyncClient(transport=transport, base_url="http://testserver") as c:
            res = await c.delete(
                "/api/v1/auth/oauth/identities/google",
                headers={"Authorization": f"Bearer {tok}"},
            )
            status_code = res.status_code
        unlink_committed.set()
        return status_code

    with monkeypatch.context() as mp:
        mp.setattr(AuthService, "_lock_user", _pause_branch2_before_lock)
        b2_task = asyncio.create_task(_run_branch2_login(), name="oauth_branch2_task")
        unlink_task = asyncio.create_task(_run_unlink(), name="unlink_task")
        (b2_status, b2_code), unlink_status = await asyncio.gather(b2_task, unlink_task)

    assert unlink_status == 200
    assert b2_status == 409
    assert b2_code == "OAUTH_CONCURRENT_CONFLICT"

    async with pg_harness.factory() as post_db:
        post_identities = (
            await post_db.scalars(
                sa.select(OAuthIdentity).where(OAuthIdentity.user_id == user_id)
            )
        ).all()
        assert post_identities == []
        post_session_ids = set(
            (
                await post_db.scalars(
                    sa.select(UserSession.id).where(UserSession.user_id == user_id)
                )
            ).all()
        )
        assert post_session_ids == pre_session_ids
