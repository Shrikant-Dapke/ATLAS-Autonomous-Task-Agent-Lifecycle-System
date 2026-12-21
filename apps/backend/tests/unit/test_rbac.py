"""Unit tests for centralized RBAC permission matrix, hierarchy, and seeding."""

import pytest
import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from atlas.rbac.models import Permission, Role
from atlas.rbac.permissions import (
    PERMISSION_METADATA,
    ROLE_PERMISSIONS,
    ROLE_RANK,
    PermissionCode,
    RoleName,
    can_manage_target,
    highest_role_rank,
)
from atlas.rbac.service import RBACService


def test_rbac_permission_matrix_and_hierarchy() -> None:
    # Every defined PermissionCode must have metadata and belong to SUPER_ADMIN
    assert len(PermissionCode) == 51
    assert set(PERMISSION_METADATA.keys()) == set(PermissionCode)
    assert ROLE_PERMISSIONS[RoleName.SUPER_ADMIN] == frozenset(PermissionCode)

    # D4: Owner-only approvals (no cross-user approve permission exists)
    all_perm_values = {p.value for p in PermissionCode}
    assert "approvals:approve:any" not in all_perm_values
    assert "approvals:decide:any" not in all_perm_values
    assert PermissionCode.APPROVALS_CANCEL_ANY in ROLE_PERMISSIONS[RoleName.SUPER_ADMIN]
    assert PermissionCode.APPROVALS_CANCEL_ANY not in ROLE_PERMISSIONS[RoleName.ADMIN]
    assert PermissionCode.APPROVALS_DECIDE_OWN in ROLE_PERMISSIONS[RoleName.USER]

    # M6 privacy-by-design: own-scope only, zero :any personal memory/knowledge/conv reads
    assert "memories:read:any" not in all_perm_values
    assert "knowledge:read:any" not in all_perm_values
    assert "conversations:read:any" not in all_perm_values
    for code in (
        PermissionCode.MEMORIES_READ_OWN,
        PermissionCode.MEMORIES_WRITE_OWN,
        PermissionCode.MEMORIES_DELETE_OWN,
        PermissionCode.KNOWLEDGE_READ_OWN,
        PermissionCode.KNOWLEDGE_WRITE_OWN,
        PermissionCode.KNOWLEDGE_DELETE_OWN,
        PermissionCode.CONVERSATIONS_READ_OWN,
        PermissionCode.CONVERSATIONS_WRITE_OWN,
    ):
        assert code in ROLE_PERMISSIONS[RoleName.USER]
        assert code in ROLE_PERMISSIONS[RoleName.ADMIN]
        assert code in ROLE_PERMISSIONS[RoleName.SUPER_ADMIN]

    # Strict monotonic subset: USER < ADMIN < SUPER_ADMIN
    assert ROLE_PERMISSIONS[RoleName.USER] < ROLE_PERMISSIONS[RoleName.ADMIN]
    assert ROLE_PERMISSIONS[RoleName.ADMIN] < ROLE_PERMISSIONS[RoleName.SUPER_ADMIN]
    assert ROLE_RANK[RoleName.USER] < ROLE_RANK[RoleName.ADMIN] < ROLE_RANK[RoleName.SUPER_ADMIN]

    # USER cannot manage anyone
    assert not can_manage_target(["USER"], ["USER"])
    assert not can_manage_target(["USER"], ["ADMIN"])

    # ADMIN can manage USER only, never ADMIN or SUPER_ADMIN
    assert can_manage_target(["ADMIN"], ["USER"])
    assert can_manage_target(["ADMIN"], [])
    assert not can_manage_target(["ADMIN"], ["ADMIN"])
    assert not can_manage_target(["ADMIN"], ["SUPER_ADMIN"])
    assert not can_manage_target(["ADMIN", "USER"], ["ADMIN", "USER"])

    # SUPER_ADMIN can manage all roles
    assert can_manage_target(["SUPER_ADMIN"], ["USER"])
    assert can_manage_target(["SUPER_ADMIN"], ["ADMIN"])
    assert can_manage_target(["SUPER_ADMIN"], ["SUPER_ADMIN"])

    assert highest_role_rank([]) == 0
    assert highest_role_rank(["UNKNOWN"]) == 0
    assert highest_role_rank(["USER", "ADMIN"]) == ROLE_RANK[RoleName.ADMIN]


@pytest.mark.asyncio
async def test_rbac_ensure_seeded_is_idempotent(db_session: AsyncSession) -> None:
    await RBACService.ensure_seeded(db_session)
    await db_session.commit()
    await RBACService.ensure_seeded(db_session)
    await db_session.commit()

    roles = (await db_session.scalars(sa.select(Role))).all()
    perms = (await db_session.scalars(sa.select(Permission))).all()
    assert {r.name for r in roles} == {r.value for r in RoleName}
    assert {p.code for p in perms} == {p.value for p in PermissionCode}

    listed = await RBACService.list_roles_with_permissions(db_session)
    assert [r.name for r, _ in listed] == ["SUPER_ADMIN", "ADMIN", "USER"]


@pytest.mark.asyncio
async def test_bootstrap_assign_role_to_email(tmp_path) -> None:  # type: ignore[no-untyped-def]
    from atlas.auth.models import User
    from atlas.core.config import Settings
    from atlas.db.models import Base
    from atlas.db.session import create_engine, create_session_factory
    from atlas.rbac.bootstrap import assign_role_to_email

    db_file = tmp_path / "bootstrap.db"
    cfg = Settings(
        app_env="test",
        database_url=f"sqlite+aiosqlite:///{db_file.as_posix()}",
    )
    engine = create_engine(cfg.database_url)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    factory = create_session_factory(engine)
    async with factory() as db:
        db.add(User(email="founder@example.com"))
        await db.commit()
    await engine.dispose()

    assigned = await assign_role_to_email(
        email="Founder@Example.com",
        role=RoleName.SUPER_ADMIN,
        settings=cfg,
    )
    assert assigned == ["SUPER_ADMIN", "USER"]
