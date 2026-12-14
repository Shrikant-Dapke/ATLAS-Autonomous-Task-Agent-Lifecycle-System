"""API tests for Google OAuth 2.0 PKCE, state validation, and safe account linking."""

import re
from typing import Any

import pytest
from httpx import AsyncClient

from atlas.auth.oauth_google import GoogleUserInfo
from atlas.email.mock_provider import InMemoryEmailProvider


@pytest.mark.asyncio
async def test_google_oauth_signup_login_and_single_use_state(
    app_client: AsyncClient, fake_google_oauth: Any
) -> None:
    start = await app_client.get("/api/v1/auth/oauth/google/start")
    assert start.status_code == 200
    assert start.cookies.get("atlas_oauth_state")
    assert "httponly" in " ".join(start.headers.get_list("set-cookie")).lower()
    start_data = start.json()
    state = start_data["state"]
    assert "code_challenge=" in start_data["authorization_url"]

    callback = await app_client.get(
        "/api/v1/auth/oauth/google/callback",
        params={"code": "auth-code-1", "state": state},
    )
    assert callback.status_code == 200
    tokens = callback.json()
    assert "refresh_token" not in tokens
    assert any(
        "atlas_oauth_state=" in hdr and "max-age=0" in hdr.lower()
        for hdr in callback.headers.get_list("set-cookie")
    )
    assert tokens["user"]["email"] == "google.user@example.com"
    assert tokens["user"]["email_verified"] is True
    assert tokens["user"]["has_password"] is False
    assert fake_google_oauth.last_code_verifier is not None

    # Replaying the same state must fail
    replay = await app_client.get(
        "/api/v1/auth/oauth/google/callback",
        params={"code": "auth-code-1", "state": state},
    )
    assert replay.status_code == 401
    assert replay.json()["error"]["code"] == "INVALID_OAUTH_STATE"

    # Cannot unlink sole login method while no password is set
    unlink_blocked = await app_client.delete(
        "/api/v1/auth/oauth/identities/google",
        headers={"Authorization": f"Bearer {tokens['access_token']}"},
    )
    assert unlink_blocked.status_code == 409
    assert unlink_blocked.json()["error"]["code"] == "CANNOT_UNLINK_LAST_AUTH_METHOD"

    # Set password, then unlinking succeeds
    chg = await app_client.post(
        "/api/v1/auth/change-password",
        headers={"Authorization": f"Bearer {tokens['access_token']}"},
        json={"new_password": "AddedPassword1"},
    )
    assert chg.status_code == 200

    unlink_ok = await app_client.delete(
        "/api/v1/auth/oauth/identities/google",
        headers={"Authorization": f"Bearer {tokens['access_token']}"},
    )
    assert unlink_ok.status_code == 200


@pytest.mark.asyncio
async def test_google_oauth_blocks_autolink_to_unverified_local_account(
    app_client: AsyncClient,
    fake_google_oauth: Any,
    email_outbox: InMemoryEmailProvider,
) -> None:
    # Register local account WITHOUT verifying email
    reg = await app_client.post(
        "/api/v1/auth/register",
        json={"email": "victim@example.com", "password": "StrongPassword1"},
    )
    assert reg.status_code == 201
    access_token = reg.json()["access_token"]

    fake_google_oauth.next_user = GoogleUserInfo(
        sub="google-sub-victim",
        email="victim@example.com",
        email_verified=True,
        name="Attacker",
    )

    # Unauthenticated OAuth callback must NOT silently link to unverified local account
    start = (await app_client.get("/api/v1/auth/oauth/google/start")).json()
    blocked = await app_client.get(
        "/api/v1/auth/oauth/google/callback",
        params={"code": "code-2", "state": start["state"]},
    )
    assert blocked.status_code == 409
    assert blocked.json()["error"]["code"] == "OAUTH_ACCOUNT_LINK_REQUIRED"

    # Authenticated user CAN explicitly link their own account
    link_start = (
        await app_client.get(
            "/api/v1/auth/oauth/google/start",
            headers={"Authorization": f"Bearer {access_token}"},
        )
    ).json()
    linked = await app_client.get(
        "/api/v1/auth/oauth/google/callback",
        params={"code": "code-3", "state": link_start["state"]},
    )
    assert linked.status_code == 200

    identities = await app_client.get(
        "/api/v1/auth/oauth/identities",
        headers={"Authorization": f"Bearer {access_token}"},
    )
    assert identities.status_code == 200
    assert len(identities.json()) == 1
    assert identities.json()[0]["provider"] == "google"
    assert any("linked" in m.text_body.lower() for m in email_outbox.outbox)


@pytest.mark.asyncio
async def test_google_oauth_safely_autolinks_verified_local_account(
    app_client: AsyncClient,
    fake_google_oauth: Any,
    email_outbox: InMemoryEmailProvider,
) -> None:
    await app_client.post(
        "/api/v1/auth/register",
        json={"email": "verified@example.com", "password": "StrongPassword1"},
    )
    match = re.search(r"token:\s*([A-Za-z0-9_-]+)", email_outbox.outbox[-1].text_body)
    assert match is not None
    await app_client.post("/api/v1/auth/verify-email", json={"token": match.group(1)})

    fake_google_oauth.next_user = GoogleUserInfo(
        sub="google-sub-verified",
        email="verified@example.com",
        email_verified=True,
        name="Verified User",
    )

    start = (await app_client.get("/api/v1/auth/oauth/google/start")).json()
    callback = await app_client.get(
        "/api/v1/auth/oauth/google/callback",
        params={"code": "code-verified", "state": start["state"]},
    )
    assert callback.status_code == 200
    tokens = callback.json()
    assert tokens["user"]["email"] == "verified@example.com"
    assert tokens["user"]["has_password"] is True

    identities = await app_client.get(
        "/api/v1/auth/oauth/identities",
        headers={"Authorization": f"Bearer {tokens['access_token']}"},
    )
    assert identities.status_code == 200
    assert [item["provider"] for item in identities.json()] == ["google"]


@pytest.mark.asyncio
async def test_google_oauth_state_cookie_binding_mismatch_missing_and_callback_failure(
    app_client: AsyncClient,
    fake_google_oauth: Any,
) -> None:
    # 1) Missing browser OAuth cookie (different browser session with empty cookie jar)
    start_1 = await app_client.get("/api/v1/auth/oauth/google/start")
    state_1 = start_1.json()["state"]

    async with AsyncClient(
        transport=app_client._transport, base_url="http://testserver"
    ) as attacker:
        missing_cookie_res = await attacker.get(
            "/api/v1/auth/oauth/google/callback",
            params={"code": "code-x", "state": state_1},
        )
        assert missing_cookie_res.status_code == 401
        assert missing_cookie_res.json()["error"]["code"] == "OAUTH_STATE_COOKIE_MISSING"

    # Consumed state cannot be replayed even by original browser
    replay_1 = await app_client.get(
        "/api/v1/auth/oauth/google/callback",
        params={"code": "code-x", "state": state_1},
    )
    assert replay_1.status_code == 401
    assert replay_1.json()["error"]["code"] == "INVALID_OAUTH_STATE"

    # 2) Mismatched browser session cookie (Login CSRF attempt across two browsers)
    async with AsyncClient(
        transport=app_client._transport, base_url="http://testserver"
    ) as browser_b:
        start_b = await browser_b.get("/api/v1/auth/oauth/google/start")
        state_b = start_b.json()["state"]

    # Browser A (app_client) has a stale/different atlas_oauth_state cookie and uses state_b
    start_a = await app_client.get("/api/v1/auth/oauth/google/start")
    assert start_a.status_code == 200
    mismatch_res = await app_client.get(
        "/api/v1/auth/oauth/google/callback",
        params={"code": "code-csrf", "state": state_b},
    )
    assert mismatch_res.status_code == 401
    assert mismatch_res.json()["error"]["code"] == "OAUTH_STATE_BINDING_MISMATCH"
    assert any(
        "atlas_oauth_state=" in hdr and "max-age=0" in hdr.lower()
        for hdr in mismatch_res.headers.get_list("set-cookie")
    )

    # 3) Provider failure during callback clears OAuth cookie, sets no auth cookies, and
    # fresh start -> callback succeeds afterward
    class FailOnceGoogle:
        def __init__(self, inner: Any) -> None:
            self._inner = inner
            self.fail_next = True

        def build_authorization_url(self, **kwargs: Any) -> str:
            return self._inner.build_authorization_url(**kwargs)

        async def exchange_code_and_verify(self, **kwargs: Any) -> GoogleUserInfo:
            if self.fail_next:
                self.fail_next = False
                from atlas.core.errors import AuthenticationError

                raise AuthenticationError(
                    message="Simulated Google failure",
                    code="OAUTH_EXCHANGE_FAILED",
                )
            return await self._inner.exchange_code_and_verify(**kwargs)

    # Override google_oauth_client on ASGI app state for callback failure test
    asgi_app = app_client._transport.app  # type: ignore[attr-defined]
    asgi_app.state.google_oauth_client = FailOnceGoogle(fake_google_oauth)
    fake_google_oauth.next_user = GoogleUserInfo(
        sub="google-sub-recovered",
        email="recovered@example.com",
        email_verified=True,
        name="Recovered",
    )

    fail_start = await app_client.get("/api/v1/auth/oauth/google/start")
    fail_cb = await app_client.get(
        "/api/v1/auth/oauth/google/callback",
        params={"code": "bad-code", "state": fail_start.json()["state"]},
    )
    assert fail_cb.status_code == 401
    assert fail_cb.json()["error"]["code"] == "OAUTH_EXCHANGE_FAILED"
    assert not any("atlas_refresh_token=" in h for h in fail_cb.headers.get_list("set-cookie"))
    assert any(
        "atlas_oauth_state=" in hdr and "max-age=0" in hdr.lower()
        for hdr in fail_cb.headers.get_list("set-cookie")
    )

    retry_start = await app_client.get("/api/v1/auth/oauth/google/start")
    retry_cb = await app_client.get(
        "/api/v1/auth/oauth/google/callback",
        params={"code": "good-code", "state": retry_start.json()["state"]},
    )
    assert retry_cb.status_code == 200
    assert retry_cb.json()["user"]["email"] == "recovered@example.com"


@pytest.mark.asyncio
async def test_google_oauth_provider_error_clears_cookie_and_revoked_link_session_rejected(
    app_client: AsyncClient, fake_google_oauth: Any
) -> None:
    # 1) Provider error callback clears atlas_oauth_state cookie and returns sanitized 400
    start = await app_client.get("/api/v1/auth/oauth/google/start")
    assert start.status_code == 200
    assert app_client.cookies.get("atlas_oauth_state")

    denied = await app_client.get(
        "/api/v1/auth/oauth/google/callback",
        params={"error": "access_denied", "error_description": "User<script>denied"},
    )
    assert denied.status_code == 400
    assert denied.json()["error"]["code"] == "OAUTH_PROVIDER_ERROR"
    assert "<script>" not in denied.text
    assert any(
        "atlas_oauth_state=" in hdr and "max-age=0" in hdr.lower()
        for hdr in denied.headers.get_list("set-cookie")
    )

    missing_params = await app_client.get("/api/v1/auth/oauth/google/callback")
    assert missing_params.status_code == 400
    assert missing_params.json()["error"]["code"] == "OAUTH_CALLBACK_INVALID"
    assert any(
        "atlas_oauth_state=" in hdr and "max-age=0" in hdr.lower()
        for hdr in missing_params.headers.get_list("set-cookie")
    )

    # 2) Authenticated link session logged out before callback -> link callback rejected
    reg = await app_client.post(
        "/api/v1/auth/register",
        json={"email": "link-logout@example.com", "password": "StrongPassword1"},
    )
    assert reg.status_code == 201
    access_token = reg.json()["access_token"]
    csrf = app_client.cookies.get("atlas_csrf_token")
    assert csrf

    link_start = await app_client.get(
        "/api/v1/auth/oauth/google/start",
        headers={"Authorization": f"Bearer {access_token}"},
    )
    assert link_start.status_code == 200
    link_state = link_start.json()["state"]
    saved_oauth_cookie = app_client.cookies.get("atlas_oauth_state")
    assert saved_oauth_cookie

    logout_res = await app_client.post(
        "/api/v1/auth/logout",
        headers={"Authorization": f"Bearer {access_token}", "X-CSRF-Token": csrf},
    )
    assert logout_res.status_code == 200
    # Logout itself also clears atlas_oauth_state
    assert any(
        "atlas_oauth_state=" in hdr and "max-age=0" in hdr.lower()
        for hdr in logout_res.headers.get_list("set-cookie")
    )

    # Re-attach stale oauth state cookie manually; originating link session is revoked
    app_client.cookies.set("atlas_oauth_state", saved_oauth_cookie)
    fake_google_oauth.next_user = GoogleUserInfo(
        sub="google-sub-after-logout",
        email="link-logout@example.com",
        email_verified=True,
        name="After Logout",
    )
    rejected_link = await app_client.get(
        "/api/v1/auth/oauth/google/callback",
        params={"code": "link-code", "state": link_state},
    )
    assert rejected_link.status_code == 401
    assert rejected_link.json()["error"]["code"] == "SESSION_REVOKED"


@pytest.mark.asyncio
async def test_google_oauth_expired_link_session_rejected(
    app_client: AsyncClient, fake_google_oauth: Any
) -> None:
    import uuid
    from datetime import UTC, datetime, timedelta

    import sqlalchemy as sa

    from atlas.auth.models import UserSession

    reg = await app_client.post(
        "/api/v1/auth/register",
        json={"email": "link-expired@example.com", "password": "StrongPassword1"},
    )
    assert reg.status_code == 201
    access_token = reg.json()["access_token"]
    session_id = uuid.UUID(reg.json()["session_id"])

    link_start = await app_client.get(
        "/api/v1/auth/oauth/google/start",
        headers={"Authorization": f"Bearer {access_token}"},
    )
    assert link_start.status_code == 200
    link_state = link_start.json()["state"]

    # Expire originating link session in DB without revoking it
    asgi_app = app_client._transport.app  # type: ignore[attr-defined]
    async with asgi_app.state.session_factory() as db:
        await db.execute(
            sa.update(UserSession)
            .where(UserSession.id == session_id)
            .values(expires_at=datetime.now(UTC) - timedelta(minutes=1))
        )
        await db.commit()

    fake_google_oauth.next_user = GoogleUserInfo(
        sub="google-sub-after-expiry",
        email="link-expired@example.com",
        email_verified=True,
        name="After Expiry",
    )
    expired_link = await app_client.get(
        "/api/v1/auth/oauth/google/callback",
        params={"code": "link-code", "state": link_state},
    )
    assert expired_link.status_code == 401
    assert expired_link.json()["error"]["code"] == "SESSION_EXPIRED"
