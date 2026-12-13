"""API tests for refresh rotation, reuse detection, sessions, lockout, rate limit, CSRF."""

import fakeredis.aioredis
import pytest
import sqlalchemy as sa
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from atlas.audit.models import AuditLog
from atlas.core.config import Settings
from atlas.db.session import create_session_factory, get_db_session
from atlas.email.mock_provider import InMemoryEmailProvider
from atlas.main import create_app


@pytest.mark.asyncio
async def test_refresh_rotation_and_reuse_detection(
    app_client: AsyncClient,
    email_outbox: InMemoryEmailProvider,
    db_session: AsyncSession,
) -> None:
    reg = (
        await app_client.post(
            "/api/v1/auth/register",
            json={"email": "carol@example.com", "password": "StrongPassword1"},
        )
    ).json()
    refresh_1 = reg["refresh_token"]

    # Rotate once
    ref = await app_client.post(
        "/api/v1/auth/refresh", json={"refresh_token": refresh_1}
    )
    assert ref.status_code == 200
    ref_data = ref.json()
    refresh_2 = ref_data["refresh_token"]
    access_2 = ref_data["access_token"]
    assert refresh_2 != refresh_1

    # Replay refresh_1 -> must trigger family-wide revocation and security alert
    replay = await app_client.post(
        "/api/v1/auth/refresh", json={"refresh_token": refresh_1}
    )
    assert replay.status_code == 401
    assert replay.json()["error"]["code"] == "TOKEN_REUSE_DETECTED"
    assert any("reuse" in mail.text_body.lower() for mail in email_outbox.outbox)

    # New token in the same family must now be revoked too
    after_reuse = await app_client.post(
        "/api/v1/auth/refresh", json={"refresh_token": refresh_2}
    )
    assert after_reuse.status_code == 401

    me_after = await app_client.get(
        "/api/v1/auth/me", headers={"Authorization": f"Bearer {access_2}"}
    )
    assert me_after.status_code == 401

    actions = (await db_session.scalars(sa.select(AuditLog.action))).all()
    assert "auth.refresh_token_reuse" in actions


@pytest.mark.asyncio
async def test_session_management_logout_and_cross_user_isolation(
    app_client: AsyncClient,
) -> None:
    user_a_s1 = (
        await app_client.post(
            "/api/v1/auth/register",
            json={"email": "usera@example.com", "password": "StrongPassword1", "device_name": "A1"},
        )
    ).json()
    user_a_s2 = (
        await app_client.post(
            "/api/v1/auth/login",
            json={"email": "usera@example.com", "password": "StrongPassword1", "device_name": "A2"},
        )
    ).json()
    user_b = (
        await app_client.post(
            "/api/v1/auth/register",
            json={"email": "userb@example.com", "password": "StrongPassword1", "device_name": "B1"},
        )
    ).json()

    # List sessions for A
    sessions_res = await app_client.get(
        "/api/v1/auth/sessions",
        headers={"Authorization": f"Bearer {user_a_s2['access_token']}"},
    )
    assert sessions_res.status_code == 200
    sessions = sessions_res.json()
    assert len(sessions) == 2
    assert any(s["is_current"] for s in sessions)

    # User B cannot revoke User A's session
    cross = await app_client.delete(
        f"/api/v1/auth/sessions/{user_a_s1['session_id']}",
        headers={"Authorization": f"Bearer {user_b['access_token']}"},
    )
    assert cross.status_code == 404

    # User A revokes session 1
    revoke = await app_client.delete(
        f"/api/v1/auth/sessions/{user_a_s1['session_id']}",
        headers={"Authorization": f"Bearer {user_a_s2['access_token']}"},
    )
    assert revoke.status_code == 200

    s1_check = await app_client.get(
        "/api/v1/auth/me",
        headers={"Authorization": f"Bearer {user_a_s1['access_token']}"},
    )
    assert s1_check.status_code == 401

    # Logout current (s2)
    out = await app_client.post(
        "/api/v1/auth/logout",
        headers={"Authorization": f"Bearer {user_a_s2['access_token']}"},
        json={"refresh_token": user_a_s2["refresh_token"]},
    )
    assert out.status_code == 200

    s2_check = await app_client.get(
        "/api/v1/auth/me",
        headers={"Authorization": f"Bearer {user_a_s2['access_token']}"},
    )
    assert s2_check.status_code == 401


@pytest.mark.asyncio
async def test_cookie_csrf_protection_and_logout_all(app_client: AsyncClient) -> None:
    reg = await app_client.post(
        "/api/v1/auth/register",
        json={"email": "cookie@example.com", "password": "StrongPassword1"},
    )
    assert reg.status_code == 201
    csrf_cookie = reg.cookies.get("atlas_csrf_token")
    assert csrf_cookie

    # Cookie refresh without X-CSRF-Token header fails with 403
    no_csrf = await app_client.post("/api/v1/auth/refresh", json={})
    assert no_csrf.status_code == 403
    assert no_csrf.json()["error"]["code"] == "CSRF_VALIDATION_FAILED"

    # Cookie refresh with matching X-CSRF-Token succeeds
    with_csrf = await app_client.post(
        "/api/v1/auth/refresh",
        headers={"X-CSRF-Token": csrf_cookie},
        json={},
    )
    assert with_csrf.status_code == 200
    access = with_csrf.json()["access_token"]

    # Logout-all revokes everything
    out_all = await app_client.post(
        "/api/v1/auth/logout-all",
        headers={"Authorization": f"Bearer {access}"},
    )
    assert out_all.status_code == 200
    assert (
        await app_client.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {access}"})
    ).status_code == 401


@pytest.mark.asyncio
async def test_brute_force_lockout_and_rate_limiting(
    test_settings: Settings,
    test_engine: AsyncEngine,
    fake_redis: fakeredis.aioredis.FakeRedis,
    email_outbox: InMemoryEmailProvider,
) -> None:
    strict_settings = test_settings.model_copy(
        update={
            "auth_max_failed_login_attempts": 3,
            "rate_limit_auth_requests": 5,
            "rate_limit_auth_window_seconds": 60,
        }
    )
    app = create_app(strict_settings)
    factory = create_session_factory(test_engine)
    app.state.settings = strict_settings
    app.state.db_engine = test_engine
    app.state.session_factory = factory
    app.state.redis = fake_redis
    app.state.email_provider = email_outbox

    async def _override_db():
        async with factory() as session:
            yield session

    app.dependency_overrides[get_db_session] = _override_db

    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://testserver") as client:
        await client.post(
            "/api/v1/auth/register",
            json={"email": "lock@example.com", "password": "StrongPassword1"},
        )

        # 3 failed logins trigger lockout
        for _ in range(3):
            res = await client.post(
                "/api/v1/auth/login",
                json={"email": "lock@example.com", "password": "WrongPassword1"},
            )
            assert res.status_code == 401

        locked = await client.post(
            "/api/v1/auth/login",
            json={"email": "lock@example.com", "password": "StrongPassword1"},
        )
        assert locked.status_code == 423
        assert locked.json()["error"]["code"] == "ACCOUNT_LOCKED"

        # Exceeding 5 login requests triggers 429 rate limit
        await client.post(
            "/api/v1/auth/login",
            json={"email": "lock@example.com", "password": "StrongPassword1"},
        )
        rate_limited = await client.post(
            "/api/v1/auth/login",
            json={"email": "lock@example.com", "password": "StrongPassword1"},
        )
        assert rate_limited.status_code == 429
        assert rate_limited.json()["error"]["code"] == "RATE_LIMIT_EXCEEDED"
