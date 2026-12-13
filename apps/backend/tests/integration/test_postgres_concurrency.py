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
from atlas.auth.models import User, UserSession
from atlas.auth.oauth_google import GoogleUserInfo
from atlas.auth.security import DESKTOP_TRANSPORT_HEADER, DESKTOP_TRANSPORT_VALUE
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
