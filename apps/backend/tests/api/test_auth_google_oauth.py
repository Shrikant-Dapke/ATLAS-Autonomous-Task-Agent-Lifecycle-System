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
    start_data = start.json()
    state = start_data["state"]
    assert "code_challenge=" in start_data["authorization_url"]

    callback = await app_client.get(
        "/api/v1/auth/oauth/google/callback",
        params={"code": "auth-code-1", "state": state},
    )
    assert callback.status_code == 200
    tokens = callback.json()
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
