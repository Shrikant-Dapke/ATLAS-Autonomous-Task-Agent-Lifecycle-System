"""API tests for user profile, preferences, security events, and account lifecycle."""

from typing import Any

import pytest
import sqlalchemy as sa
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from atlas.auth.models import OAuthIdentity, User
from atlas.auth.oauth_google import GoogleUserInfo
from atlas.email.mock_provider import InMemoryEmailProvider


@pytest.mark.asyncio
async def test_user_profile_preferences_and_security_events(app_client: AsyncClient) -> None:
    reg = await app_client.post(
        "/api/v1/auth/register",
        json={
            "email": "profile.user@example.com",
            "password": "StrongPassword1",
            "full_name": "Profile User",
        },
    )
    assert reg.status_code == 201
    token = reg.json()["access_token"]
    assert reg.json()["user"]["roles"] == ["USER"]
    assert reg.json()["user"]["account_status"] == "active"

    # Fetch profile detail
    prof = await app_client.get(
        "/api/v1/users/me",
        headers={"Authorization": f"Bearer {token}"},
    )
    assert prof.status_code == 200
    prof_data = prof.json()
    assert prof_data["roles"] == ["USER"]
    assert "profile:read:own" in prof_data["permissions"]
    assert "users:list" not in prof_data["permissions"]
    assert prof_data["timezone"] == "UTC"
    assert prof_data["locale"] == "en-US"

    # Reject unsafe avatar URLs (XSS vector) and invalid timezone
    bad_avatar = await app_client.patch(
        "/api/v1/users/me",
        headers={"Authorization": f"Bearer {token}"},
        json={"avatar_url": "javascript:alert(1)"},
    )
    assert bad_avatar.status_code == 422

    bad_tz = await app_client.patch(
        "/api/v1/users/me",
        headers={"Authorization": f"Bearer {token}"},
        json={"timezone": "Mars/Olympus_Mons"},
    )
    assert bad_tz.status_code == 422

    # Valid profile update
    upd = await app_client.patch(
        "/api/v1/users/me",
        headers={"Authorization": f"Bearer {token}"},
        json={
            "full_name": "Ada Lovelace",
            "bio": "Building ATLAS workflows.",
            "avatar_url": "https://example.com/ada.png",
            "timezone": "America/New_York",
            "locale": "en-GB",
        },
    )
    assert upd.status_code == 200
    assert upd.json()["full_name"] == "Ada Lovelace"
    assert upd.json()["bio"] == "Building ATLAS workflows."
    assert upd.json()["timezone"] == "America/New_York"
    assert upd.json()["locale"] == "en-GB"

    # Preferences defaults & updates
    prefs = await app_client.get(
        "/api/v1/users/me/preferences",
        headers={"Authorization": f"Bearer {token}"},
    )
    assert prefs.status_code == 200
    assert prefs.json()["theme"] == "system"
    assert prefs.json()["default_execution_location"] == "hybrid"

    upd_prefs = await app_client.patch(
        "/api/v1/users/me/preferences",
        headers={"Authorization": f"Bearer {token}"},
        json={
            "theme": "dark",
            "default_autonomy_level": "supervised",
            "default_execution_location": "local",
            "data_sharing_opt_in": False,
        },
    )
    assert upd_prefs.status_code == 200
    assert upd_prefs.json()["theme"] == "dark"
    assert upd_prefs.json()["default_autonomy_level"] == "supervised"
    assert upd_prefs.json()["default_execution_location"] == "local"

    # Security events recorded for register, profile_updated, preferences_updated
    events_res = await app_client.get(
        "/api/v1/users/me/security-events",
        headers={"Authorization": f"Bearer {token}"},
    )
    assert events_res.status_code == 200
    event_types = {item["event_type"] for item in events_res.json()["items"]}
    assert {"register", "profile_updated", "preferences_updated"}.issubset(event_types)


@pytest.mark.asyncio
async def test_account_deactivation_and_no_enumeration_on_wrong_password(
    app_client: AsyncClient, email_outbox: InMemoryEmailProvider
) -> None:
    reg = await app_client.post(
        "/api/v1/auth/register",
        json={"email": "deactivate.me@example.com", "password": "StrongPassword1"},
    )
    assert reg.status_code == 201
    token = reg.json()["access_token"]
    csrf = reg.cookies.get("atlas_csrf_token")
    assert csrf

    # Wrong password rejected
    bad_pw = await app_client.post(
        "/api/v1/users/me/deactivate",
        headers={"Authorization": f"Bearer {token}", "X-CSRF-Token": csrf},
        json={"password": "WrongPassword1"},
    )
    assert bad_pw.status_code == 401
    assert bad_pw.json()["error"]["code"] == "INVALID_CURRENT_PASSWORD"

    # Missing CSRF rejected when refresh cookie is present
    no_csrf = await app_client.post(
        "/api/v1/users/me/deactivate",
        headers={"Authorization": f"Bearer {token}"},
        json={"password": "StrongPassword1"},
    )
    assert no_csrf.status_code == 403
    assert no_csrf.json()["error"]["code"] == "CSRF_VALIDATION_FAILED"

    # Valid deactivation revokes sessions and clears cookies
    ok = await app_client.post(
        "/api/v1/users/me/deactivate",
        headers={"Authorization": f"Bearer {token}", "X-CSRF-Token": csrf},
        json={"password": "StrongPassword1", "reason": "Taking a break"},
    )
    assert ok.status_code == 200
    assert any("deactivated" in m.text_body.lower() for m in email_outbox.outbox)

    # Access token is immediately rejected
    me = await app_client.get("/api/v1/users/me", headers={"Authorization": f"Bearer {token}"})
    assert me.status_code in (401, 403)

    # Wrong password login on deactivated account returns 401 INVALID_CREDENTIALS (no enumeration)
    wrong_login = await app_client.post(
        "/api/v1/auth/login",
        json={"email": "deactivate.me@example.com", "password": "WrongPassword1"},
    )
    assert wrong_login.status_code == 401
    assert wrong_login.json()["error"]["code"] == "INVALID_CREDENTIALS"

    # Correct password login on deactivated account returns 403 ACCOUNT_DISABLED
    right_login = await app_client.post(
        "/api/v1/auth/login",
        json={"email": "deactivate.me@example.com", "password": "StrongPassword1"},
    )
    assert right_login.status_code == 403
    assert right_login.json()["error"]["code"] == "ACCOUNT_DISABLED"


@pytest.mark.asyncio
async def test_account_deletion_scheduled_and_immediate_anonymization(
    app_client: AsyncClient, db_session: AsyncSession, fake_google_oauth: Any
) -> None:
    # 1) Scheduled deletion
    reg1 = await app_client.post(
        "/api/v1/auth/register",
        json={"email": "schedule.del@example.com", "password": "StrongPassword1"},
    )
    t1 = reg1.json()["access_token"]
    csrf1 = reg1.cookies.get("atlas_csrf_token")
    assert csrf1

    bad_confirm = await app_client.post(
        "/api/v1/users/me/delete",
        headers={"Authorization": f"Bearer {t1}", "X-CSRF-Token": csrf1},
        json={"password": "StrongPassword1", "confirmation": "delete", "immediate": False},
    )
    assert bad_confirm.status_code == 422

    sched = await app_client.post(
        "/api/v1/users/me/delete",
        headers={"Authorization": f"Bearer {t1}", "X-CSRF-Token": csrf1},
        json={
            "password": "StrongPassword1",
            "confirmation": "DELETE MY ACCOUNT",
            "immediate": False,
        },
    )
    assert sched.status_code == 200
    assert "scheduled" in sched.json()["message"].lower()

    u1 = await db_session.scalar(sa.select(User).where(User.email == "schedule.del@example.com"))
    assert u1 is not None
    assert u1.account_status == "pending_deletion"
    assert u1.is_active is False
    assert u1.deletion_scheduled_for is not None

    # 2) Immediate OAuth-only account deletion & PII anonymization
    fake_google_oauth.next_user = GoogleUserInfo(
        sub="google-sub-del-1",
        email="oauth.del@example.com",
        email_verified=True,
        name="OAuth Delete Me",
    )
    start = (await app_client.get("/api/v1/auth/oauth/google/start")).json()
    cb = await app_client.get(
        "/api/v1/auth/oauth/google/callback",
        params={"code": "del-code", "state": start["state"]},
    )
    assert cb.status_code == 200
    t2 = cb.json()["access_token"]
    uid2 = cb.json()["user"]["id"]
    csrf2 = cb.cookies.get("atlas_csrf_token")
    assert csrf2

    imm = await app_client.post(
        "/api/v1/users/me/delete",
        headers={"Authorization": f"Bearer {t2}", "X-CSRF-Token": csrf2},
        json={"confirmation": "DELETE MY ACCOUNT", "immediate": True},
    )
    assert imm.status_code == 200
    assert "permanently deleted" in imm.json()["message"].lower()

    import uuid

    u2 = await db_session.scalar(sa.select(User).where(User.id == uuid.UUID(uid2)))
    assert u2 is not None
    assert u2.account_status == "deleted"
    assert u2.is_active is False
    assert u2.email == f"deleted-{u2.id}@deleted.atlas.local"
    assert u2.full_name is None
    assert u2.deleted_at is not None

    oauth_left = await db_session.scalar(
        sa.select(OAuthIdentity).where(OAuthIdentity.user_id == u2.id)
    )
    assert oauth_left is None
