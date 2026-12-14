"""API tests for refresh rotation, reuse detection, sessions, lockout, rate limit, CSRF."""

import fakeredis.aioredis
import pytest
import sqlalchemy as sa
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from atlas.audit.models import AuditLog
from atlas.auth.security import DESKTOP_TRANSPORT_HEADER, DESKTOP_TRANSPORT_VALUE
from atlas.core.config import Settings
from atlas.db.session import create_session_factory, get_db_session
from atlas.email.mock_provider import InMemoryEmailProvider
from atlas.main import create_app

DESKTOP_HEADERS = {DESKTOP_TRANSPORT_HEADER: DESKTOP_TRANSPORT_VALUE}


@pytest.mark.asyncio
async def test_refresh_rotation_and_reuse_detection(
    app_client: AsyncClient,
    email_outbox: InMemoryEmailProvider,
    db_session: AsyncSession,
) -> None:
    # Dedicated Desktop flow exercises explicit JSON refresh token rotation & reuse detection
    reg_res = await app_client.post(
        "/api/v1/auth/desktop/register",
        headers=DESKTOP_HEADERS,
        json={"email": "carol@example.com", "password": "StrongPassword1"},
    )
    assert reg_res.status_code == 201
    assert reg_res.headers.get_list("set-cookie") == []
    reg = reg_res.json()
    refresh_1 = reg["refresh_token"]

    # Rotate once
    ref = await app_client.post(
        "/api/v1/auth/desktop/refresh",
        headers=DESKTOP_HEADERS,
        json={"refresh_token": refresh_1},
    )
    assert ref.status_code == 200
    assert ref.headers.get_list("set-cookie") == []
    ref_data = ref.json()
    refresh_2 = ref_data["refresh_token"]
    access_2 = ref_data["access_token"]
    assert refresh_2 != refresh_1

    # Replay refresh_1 -> must trigger family-wide revocation and security alert
    replay = await app_client.post(
        "/api/v1/auth/desktop/refresh",
        headers=DESKTOP_HEADERS,
        json={"refresh_token": refresh_1},
    )
    assert replay.status_code == 401
    assert replay.json()["error"]["code"] == "TOKEN_REUSE_DETECTED"
    assert any("reuse" in mail.text_body.lower() for mail in email_outbox.outbox)

    # New token in the same family must now be revoked too
    after_reuse = await app_client.post(
        "/api/v1/auth/desktop/refresh",
        headers=DESKTOP_HEADERS,
        json={"refresh_token": refresh_2},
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
            "/api/v1/auth/desktop/register",
            headers=DESKTOP_HEADERS,
            json={"email": "usera@example.com", "password": "StrongPassword1", "device_name": "A1"},
        )
    ).json()
    user_a_s2 = (
        await app_client.post(
            "/api/v1/auth/desktop/login",
            headers=DESKTOP_HEADERS,
            json={"email": "usera@example.com", "password": "StrongPassword1", "device_name": "A2"},
        )
    ).json()
    user_b = (
        await app_client.post(
            "/api/v1/auth/desktop/register",
            headers=DESKTOP_HEADERS,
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

    # Desktop logout revokes current session cleanly without cookies
    out = await app_client.post(
        "/api/v1/auth/desktop/logout",
        headers={**DESKTOP_HEADERS, "Authorization": f"Bearer {user_a_s2['access_token']}"},
    )
    assert out.status_code == 200
    assert out.headers.get_list("set-cookie") == []

    s2_check = await app_client.get(
        "/api/v1/auth/me",
        headers={"Authorization": f"Bearer {user_a_s2['access_token']}"},
    )
    assert s2_check.status_code == 401


@pytest.mark.asyncio
async def test_cookie_csrf_protection_logout_csrf_and_logout_all(
    app_client: AsyncClient,
) -> None:
    reg = await app_client.post(
        "/api/v1/auth/register",
        headers={"X-Atlas-Client": "desktop", **DESKTOP_HEADERS},
        json={"email": "cookie@example.com", "password": "StrongPassword1"},
    )
    assert reg.status_code == 201
    # Web register must NEVER leak refresh_token in JSON even when caller sends desktop headers
    assert "refresh_token" not in reg.json()
    csrf_cookie = reg.cookies.get("atlas_csrf_token")
    assert csrf_cookie
    old_refresh_cookie = reg.cookies.get("atlas_refresh_token")
    assert old_refresh_cookie

    # Cookie refresh without X-CSRF-Token header fails with 403
    no_csrf = await app_client.post("/api/v1/auth/refresh", json={})
    assert no_csrf.status_code == 403
    assert no_csrf.json()["error"]["code"] == "CSRF_VALIDATION_FAILED"

    # Web /refresh ignores any body refresh_token and refuses to emit refresh_token in JSON
    with_csrf = await app_client.post(
        "/api/v1/auth/refresh",
        headers={"X-CSRF-Token": csrf_cookie, "X-Atlas-Client": "desktop"},
        json={},
    )
    assert with_csrf.status_code == 200
    assert "refresh_token" not in with_csrf.json()
    access = with_csrf.json()["access_token"]
    new_csrf_cookie = with_csrf.cookies.get("atlas_csrf_token") or csrf_cookie

    # Web /logout when refresh cookie is present must reject missing/wrong X-CSRF-Token
    logout_no_csrf = await app_client.post(
        "/api/v1/auth/logout",
        headers={"Authorization": f"Bearer {access}"},
    )
    assert logout_no_csrf.status_code == 403
    assert logout_no_csrf.json()["error"]["code"] == "CSRF_VALIDATION_FAILED"

    logout_bad_csrf = await app_client.post(
        "/api/v1/auth/logout",
        headers={"Authorization": f"Bearer {access}", "X-CSRF-Token": "wrong-csrf"},
    )
    assert logout_bad_csrf.status_code == 403

    # Replay of rotated web cookie triggers reuse detection on web cookie channel too
    async with AsyncClient(
        transport=app_client._transport, base_url="http://testserver"
    ) as replay_client:
        replay_client.cookies.set("atlas_refresh_token", old_refresh_cookie)
        replay_client.cookies.set("atlas_csrf_token", new_csrf_cookie)
        replay_cookie = await replay_client.post(
            "/api/v1/auth/refresh",
            headers={"X-CSRF-Token": new_csrf_cookie},
        )
        assert replay_cookie.status_code == 401
        assert replay_cookie.json()["error"]["code"] == "TOKEN_REUSE_DETECTED"

    # Sign in again, then test logout-all and verify cookies are cleared
    login_res = await app_client.post(
        "/api/v1/auth/login",
        json={"email": "cookie@example.com", "password": "StrongPassword1"},
    )
    assert login_res.status_code == 200
    assert "refresh_token" not in login_res.json()
    access_2 = login_res.json()["access_token"]

    out_all = await app_client.post(
        "/api/v1/auth/logout-all",
        headers={"Authorization": f"Bearer {access_2}"},
    )
    assert out_all.status_code == 200
    assert (
        await app_client.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {access_2}"})
    ).status_code == 401


@pytest.mark.asyncio
async def test_desktop_channel_isolation_and_browser_origin_rejection(
    app_client: AsyncClient,
) -> None:
    # Browser JS attempting desktop endpoints with Origin or Sec-Fetch-* must be rejected
    # even if it supplies X-ATLAS-Desktop-Client: electron-ipc.
    await app_client.post(
        "/api/v1/auth/desktop/register",
        headers=DESKTOP_HEADERS,
        json={"email": "channel@example.com", "password": "StrongPassword1"},
    )

    for forbidden_hdr, val in (
        ("Origin", "http://localhost:3000"),
        ("Sec-Fetch-Site", "same-origin"),
        ("Sec-Fetch-Dest", "empty"),
        ("Cookie", "atlas_csrf_token=abc"),
    ):
        res = await app_client.post(
            "/api/v1/auth/desktop/login",
            headers={**DESKTOP_HEADERS, forbidden_hdr: val},
            json={"email": "channel@example.com", "password": "StrongPassword1"},
        )
        assert res.status_code == 403
        assert res.json()["error"]["code"] == "DESKTOP_BROWSER_ORIGIN_FORBIDDEN"

    # Missing transport header blocked
    no_hdr = await app_client.post(
        "/api/v1/auth/desktop/login",
        json={"email": "channel@example.com", "password": "StrongPassword1"},
    )
    assert no_hdr.status_code == 403
    assert no_hdr.json()["error"]["code"] == "DESKTOP_TRANSPORT_REQUIRED"

    # Cross-channel token isolation: desktop token cannot refresh on web cookie route,
    # and web cookie token cannot refresh on desktop route.
    desk = (
        await app_client.post(
            "/api/v1/auth/desktop/login",
            headers=DESKTOP_HEADERS,
            json={"email": "channel@example.com", "password": "StrongPassword1"},
        )
    ).json()
    web = await app_client.post(
        "/api/v1/auth/login",
        json={"email": "channel@example.com", "password": "StrongPassword1"},
    )
    web_refresh = web.cookies.get("atlas_refresh_token")
    web_csrf = web.cookies.get("atlas_csrf_token")
    assert web_refresh and web_csrf

    async with AsyncClient(
        transport=app_client._transport, base_url="http://testserver"
    ) as web_replay:
        web_replay.cookies.set("atlas_refresh_token", desk["refresh_token"])
        web_replay.cookies.set("atlas_csrf_token", web_csrf)
        web_with_desktop_tok = await web_replay.post(
            "/api/v1/auth/refresh",
            headers={"X-CSRF-Token": web_csrf},
        )
        assert web_with_desktop_tok.status_code == 401

    async with AsyncClient(
        transport=app_client._transport, base_url="http://testserver"
    ) as desk_client:
        desktop_with_web_tok = await desk_client.post(
            "/api/v1/auth/desktop/refresh",
            headers=DESKTOP_HEADERS,
            json={"refresh_token": web_refresh},
        )
        assert desktop_with_web_tok.status_code == 401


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
        reg = await client.post(
            "/api/v1/auth/register",
            json={"email": "lock@example.com", "password": "StrongPassword1"},
        )
        access = reg.json()["access_token"]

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

        # change-password is also rate-limited
        for i in range(5):
            chg = await client.post(
                "/api/v1/auth/change-password",
                headers={"Authorization": f"Bearer {access}"},
                json={"current_password": f"WrongPass{i}!!", "new_password": f"NewStrongPass{i}!"},
            )
            assert chg.status_code == 401
        chg_limited = await client.post(
            "/api/v1/auth/change-password",
            headers={"Authorization": f"Bearer {access}"},
            json={"current_password": "WrongPass99!", "new_password": "NewStrongPass99!"},
        )
        assert chg_limited.status_code == 429


@pytest.mark.asyncio
async def test_logout_all_clears_oauth_state_cookie(app_client: AsyncClient) -> None:
    reg = await app_client.post(
        "/api/v1/auth/register",
        json={"email": "clear-oauth@example.com", "password": "StrongPassword1"},
    )
    assert reg.status_code == 201
    access = reg.json()["access_token"]
    app_client.cookies.set("atlas_oauth_state", "stale-binding-value")

    res = await app_client.post(
        "/api/v1/auth/logout-all",
        headers={"Authorization": f"Bearer {access}"},
    )
    assert res.status_code == 200
    assert any(
        "atlas_oauth_state=" in hdr and "max-age=0" in hdr.lower()
        for hdr in res.headers.get_list("set-cookie")
    )
