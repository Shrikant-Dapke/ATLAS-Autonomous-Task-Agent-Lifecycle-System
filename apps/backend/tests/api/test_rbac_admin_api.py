"""API & security tests for RBAC enforcement, admin operations, IDOR, and privilege escalation."""

import uuid

import pytest
import sqlalchemy as sa
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from atlas.auth.models import User
from atlas.rbac.permissions import RoleName
from atlas.rbac.service import RBACService


async def _register_user(
    client: AsyncClient, email: str, password: str = "StrongPassword1"
) -> dict:
    res = await client.post(
        "/api/v1/auth/register",
        json={"email": email, "password": password, "full_name": email.split("@")[0]},
    )
    assert res.status_code == 201
    return res.json()


async def _promote_user(db: AsyncSession, user_id: str, roles: list[RoleName]) -> None:
    await RBACService.set_user_roles(
        db,
        actor_id=None,
        target_user_id=uuid.UUID(user_id),
        role_names=roles,
    )
    await db.commit()


@pytest.mark.asyncio
async def test_mass_assignment_rejected_on_register(app_client: AsyncClient) -> None:
    res = await app_client.post(
        "/api/v1/auth/register",
        json={
            "email": "attacker@example.com",
            "password": "StrongPassword1",
            "roles": ["SUPER_ADMIN"],
        },
    )
    assert res.status_code == 422
    assert res.json()["error"]["code"] == "VALIDATION_ERROR"


@pytest.mark.asyncio
async def test_rbac_enforcement_across_user_admin_and_super_admin(
    app_client: AsyncClient, db_session: AsyncSession
) -> None:
    super_admin = await _register_user(app_client, "super@example.com")
    admin = await _register_user(app_client, "admin@example.com")
    regular = await _register_user(app_client, "regular@example.com")
    other_user = await _register_user(app_client, "other@example.com")

    await _promote_user(
        db_session, super_admin["user"]["id"], [RoleName.SUPER_ADMIN, RoleName.USER]
    )
    await _promote_user(db_session, admin["user"]["id"], [RoleName.ADMIN, RoleName.USER])

    super_hdr = {"Authorization": f"Bearer {super_admin['access_token']}"}
    admin_hdr = {"Authorization": f"Bearer {admin['access_token']}"}
    user_hdr = {"Authorization": f"Bearer {regular['access_token']}"}

    # 1) Unauthenticated -> 401
    assert (await app_client.get("/api/v1/admin/users")).status_code == 401

    # 2) Regular USER -> 403 on all admin routes
    for method, path, body in (
        ("GET", "/api/v1/admin/users", None),
        ("GET", f"/api/v1/admin/users/{other_user['user']['id']}", None),
        (
            "PATCH",
            f"/api/v1/admin/users/{other_user['user']['id']}/status",
            {"account_status": "suspended"},
        ),
        (
            "PUT",
            f"/api/v1/admin/users/{other_user['user']['id']}/roles",
            {"roles": ["ADMIN"]},
        ),
        ("POST", f"/api/v1/admin/users/{other_user['user']['id']}/revoke-sessions", None),
        ("DELETE", f"/api/v1/admin/users/{other_user['user']['id']}", None),
        ("GET", "/api/v1/admin/roles", None),
        ("GET", "/api/v1/admin/audit-logs", None),
    ):
        r = await app_client.request(method, path, headers=user_hdr, json=body)
        assert r.status_code == 403
        assert r.json()["error"]["code"] == "INSUFFICIENT_PERMISSIONS"

    # 3) IDOR check: regular user cannot revoke another user's session via /users/me/sessions
    idor_sess = await app_client.delete(
        f"/api/v1/users/me/sessions/{other_user['session_id']}",
        headers=user_hdr,
    )
    assert idor_sess.status_code == 404

    # 4) ADMIN can list/inspect users, view roles & audit logs, and suspend/reactivate USER targets
    list_res = await app_client.get("/api/v1/admin/users?search=regular", headers=admin_hdr)
    assert list_res.status_code == 200
    assert list_res.json()["total"] == 1

    assert (await app_client.get("/api/v1/admin/roles", headers=admin_hdr)).status_code == 200
    assert (await app_client.get("/api/v1/admin/audit-logs", headers=admin_hdr)).status_code == 200

    suspend_res = await app_client.patch(
        f"/api/v1/admin/users/{regular['user']['id']}/status",
        headers=admin_hdr,
        json={"account_status": "suspended", "reason": "Policy check"},
    )
    assert suspend_res.status_code == 200
    assert suspend_res.json()["account_status"] == "suspended"

    # Suspended user's existing JWT is immediately rejected (session was revoked)
    assert (await app_client.get("/api/v1/users/me", headers=user_hdr)).status_code == 401

    reactivate_res = await app_client.patch(
        f"/api/v1/admin/users/{regular['user']['id']}/status",
        headers=admin_hdr,
        json={"account_status": "active"},
    )
    assert reactivate_res.status_code == 200
    assert reactivate_res.json()["account_status"] == "active"

    # 5) Privilege escalation protection: ADMIN cannot manage SUPER_ADMIN or peer ADMIN,
    #    nor change roles or delete users.
    admin_vs_super = await app_client.patch(
        f"/api/v1/admin/users/{super_admin['user']['id']}/status",
        headers=admin_hdr,
        json={"account_status": "suspended"},
    )
    assert admin_vs_super.status_code == 403
    assert admin_vs_super.json()["error"]["code"] == "ROLE_HIERARCHY_VIOLATION"

    admin_self_suspend = await app_client.patch(
        f"/api/v1/admin/users/{admin['user']['id']}/status",
        headers=admin_hdr,
        json={"account_status": "suspended"},
    )
    assert admin_self_suspend.status_code == 403

    admin_roles_attempt = await app_client.put(
        f"/api/v1/admin/users/{regular['user']['id']}/roles",
        headers=admin_hdr,
        json={"roles": ["SUPER_ADMIN"]},
    )
    assert admin_roles_attempt.status_code == 403
    assert admin_roles_attempt.json()["error"]["code"] == "INSUFFICIENT_PERMISSIONS"

    admin_delete_attempt = await app_client.delete(
        f"/api/v1/admin/users/{regular['user']['id']}",
        headers=admin_hdr,
    )
    assert admin_delete_attempt.status_code == 403

    # 6) SUPER_ADMIN last-admin protection: cannot demote or deactivate sole SUPER_ADMIN
    demote_last = await app_client.put(
        f"/api/v1/admin/users/{super_admin['user']['id']}/roles",
        headers=super_hdr,
        json={"roles": ["ADMIN"]},
    )
    assert demote_last.status_code == 409
    assert demote_last.json()["error"]["code"] == "LAST_SUPER_ADMIN_PROTECTED"

    csrf = app_client.cookies.get("atlas_csrf_token") or ""
    self_deact = await app_client.post(
        "/api/v1/users/me/deactivate",
        headers={**super_hdr, "X-CSRF-Token": csrf},
        json={"password": "StrongPassword1"},
    )
    assert self_deact.status_code == 409
    assert self_deact.json()["error"]["code"] == "LAST_SUPER_ADMIN_PROTECTED"

    # 7) SUPER_ADMIN promotes other_user -> ADMIN, verifies immediate permission grant & demotion
    promo = await app_client.put(
        f"/api/v1/admin/users/{other_user['user']['id']}/roles",
        headers=super_hdr,
        json={"roles": ["ADMIN", "USER"]},
    )
    assert promo.status_code == 200
    assert promo.json()["roles"] == ["ADMIN", "USER"]

    other_hdr = {"Authorization": f"Bearer {other_user['access_token']}"}
    assert (await app_client.get("/api/v1/admin/users", headers=other_hdr)).status_code == 200

    # Demote back to USER -> existing JWT loses admin access immediately (DB-backed RBAC check)
    demote = await app_client.put(
        f"/api/v1/admin/users/{other_user['user']['id']}/roles",
        headers=super_hdr,
        json={"roles": ["USER"]},
    )
    assert demote.status_code == 200
    assert (await app_client.get("/api/v1/admin/users", headers=other_hdr)).status_code == 403

    # 8) SUPER_ADMIN revokes user sessions and deletes user
    rev = await app_client.post(
        f"/api/v1/admin/users/{regular['user']['id']}/revoke-sessions",
        headers=super_hdr,
    )
    assert rev.status_code == 200

    del_res = await app_client.delete(
        f"/api/v1/admin/users/{other_user['user']['id']}",
        headers=super_hdr,
    )
    assert del_res.status_code == 200
    deleted_row = await db_session.scalar(
        sa.select(User).where(User.id == uuid.UUID(other_user["user"]["id"]))
    )
    assert deleted_row is not None
    assert deleted_row.account_status == "deleted"
    assert deleted_row.is_active is False
