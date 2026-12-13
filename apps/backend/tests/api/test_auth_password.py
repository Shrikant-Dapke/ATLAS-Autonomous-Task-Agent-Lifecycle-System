"""API tests for email/password auth, verification, recovery, and password changes."""

import re

import pytest
from httpx import AsyncClient

from atlas.email.mock_provider import InMemoryEmailProvider


def _extract_token(text_body: str) -> str:
    match = re.search(r"token:\s*([A-Za-z0-9_-]+)", text_body)
    assert match is not None, f"Token not found in email body:\n{text_body}"
    return match.group(1)


@pytest.mark.asyncio
async def test_register_verify_resend_login_and_me(
    app_client: AsyncClient, email_outbox: InMemoryEmailProvider
) -> None:
    reg = await app_client.post(
        "/api/v1/auth/register",
        headers={"X-Atlas-Client": "desktop", "X-ATLAS-Desktop-Client": "electron-ipc"},
        json={
            "email": "Alice@Example.com",
            "password": "StrongPassword1",
            "full_name": "Alice",
            "device_name": "Workstation",
        },
    )
    assert reg.status_code == 201
    reg_data = reg.json()
    assert "refresh_token" not in reg_data
    assert reg.cookies.get("atlas_refresh_token")
    assert reg.cookies.get("atlas_csrf_token")
    assert reg_data["user"]["email"] == "alice@example.com"
    assert reg_data["user"]["email_verified"] is False
    assert reg_data["user"]["has_password"] is True
    assert len(email_outbox.outbox) == 1

    # Duplicate email conflict
    dup = await app_client.post(
        "/api/v1/auth/register",
        json={"email": "alice@example.com", "password": "StrongPassword1"},
    )
    assert dup.status_code == 409
    assert dup.json()["error"]["code"] == "EMAIL_ALREADY_REGISTERED"

    # Resend verification issues new token and invalidates old token
    resend = await app_client.post(
        "/api/v1/auth/resend-verification",
        json={"email": "alice@example.com"},
    )
    assert resend.status_code == 200
    assert len(email_outbox.outbox) == 2

    old_token = _extract_token(email_outbox.outbox[0].text_body)
    new_token = _extract_token(email_outbox.outbox[1].text_body)

    old_verify = await app_client.post(
        "/api/v1/auth/verify-email", json={"token": old_token}
    )
    assert old_verify.status_code == 401

    verify = await app_client.post(
        "/api/v1/auth/verify-email", json={"token": new_token}
    )
    assert verify.status_code == 200
    assert verify.json()["email_verified"] is True

    # Token is single-use
    replay_verify = await app_client.post(
        "/api/v1/auth/verify-email", json={"token": new_token}
    )
    assert replay_verify.status_code == 401

    # Login and fetch /auth/me
    login = await app_client.post(
        "/api/v1/auth/login",
        json={"email": "alice@example.com", "password": "StrongPassword1"},
    )
    assert login.status_code == 200
    access_token = login.json()["access_token"]

    me = await app_client.get(
        "/api/v1/auth/me", headers={"Authorization": f"Bearer {access_token}"}
    )
    assert me.status_code == 200
    assert me.json()["email_verified"] is True


@pytest.mark.asyncio
async def test_forgot_reset_and_change_password_flows(
    app_client: AsyncClient, email_outbox: InMemoryEmailProvider
) -> None:
    reg = await app_client.post(
        "/api/v1/auth/register",
        json={"email": "bob@example.com", "password": "InitialPassword1"},
    )
    assert reg.status_code == 201
    initial_access = reg.json()["access_token"]

    # Unknown email still returns generic 200
    unknown = await app_client.post(
        "/api/v1/auth/forgot-password", json={"email": "nobody@example.com"}
    )
    assert unknown.status_code == 200

    # Real forgot-password sends reset token
    forgot = await app_client.post(
        "/api/v1/auth/forgot-password", json={"email": "bob@example.com"}
    )
    assert forgot.status_code == 200
    reset_token = _extract_token(email_outbox.outbox[-1].text_body)

    reset = await app_client.post(
        "/api/v1/auth/reset-password",
        json={"token": reset_token, "new_password": "ResetPassword2"},
    )
    assert reset.status_code == 200
    assert "Security Notification" in email_outbox.outbox[-1].subject

    # Old session was revoked on password reset
    me_old = await app_client.get(
        "/api/v1/auth/me", headers={"Authorization": f"Bearer {initial_access}"}
    )
    assert me_old.status_code == 401
    assert me_old.json()["error"]["code"] == "SESSION_REVOKED"

    # Reset token cannot be reused
    replay = await app_client.post(
        "/api/v1/auth/reset-password",
        json={"token": reset_token, "new_password": "AnotherPassword3"},
    )
    assert replay.status_code == 401

    # Old password fails, new password works
    old_login = await app_client.post(
        "/api/v1/auth/login",
        json={"email": "bob@example.com", "password": "InitialPassword1"},
    )
    assert old_login.status_code == 401

    session1 = (
        await app_client.post(
            "/api/v1/auth/login",
            json={"email": "bob@example.com", "password": "ResetPassword2", "device_name": "D1"},
        )
    ).json()
    session2 = (
        await app_client.post(
            "/api/v1/auth/login",
            json={"email": "bob@example.com", "password": "ResetPassword2", "device_name": "D2"},
        )
    ).json()

    # Change password from session2 revokes session1 but keeps session2 alive
    chg = await app_client.post(
        "/api/v1/auth/change-password",
        headers={"Authorization": f"Bearer {session2['access_token']}"},
        json={"current_password": "ResetPassword2", "new_password": "ChangedPassword3"},
    )
    assert chg.status_code == 200

    s1_me = await app_client.get(
        "/api/v1/auth/me", headers={"Authorization": f"Bearer {session1['access_token']}"}
    )
    assert s1_me.status_code == 401

    s2_me = await app_client.get(
        "/api/v1/auth/me", headers={"Authorization": f"Bearer {session2['access_token']}"}
    )
    assert s2_me.status_code == 200

    # Change-password validation & credential errors
    wrong_cur = await app_client.post(
        "/api/v1/auth/change-password",
        headers={"Authorization": f"Bearer {session2['access_token']}"},
        json={"current_password": "WrongPassword1", "new_password": "ChangedPassword4"},
    )
    assert wrong_cur.status_code == 401
    assert wrong_cur.json()["error"]["code"] == "INVALID_CURRENT_PASSWORD"

    unchanged = await app_client.post(
        "/api/v1/auth/change-password",
        headers={"Authorization": f"Bearer {session2['access_token']}"},
        json={"current_password": "ChangedPassword3", "new_password": "ChangedPassword3"},
    )
    assert unchanged.status_code == 422
    assert unchanged.json()["error"]["code"] == "PASSWORD_UNCHANGED"

    weak = await app_client.post(
        "/api/v1/auth/change-password",
        headers={"Authorization": f"Bearer {session2['access_token']}"},
        json={"current_password": "ChangedPassword3", "new_password": "alllettersonly"},
    )
    assert weak.status_code == 422
    assert weak.json()["error"]["code"] == "WEAK_PASSWORD"
