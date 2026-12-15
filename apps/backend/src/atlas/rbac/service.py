"""RBAC database seeding, role assignment, and permission resolution service."""

import uuid

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from atlas.auth.models import User
from atlas.core.errors import ConflictError, ValidationError
from atlas.rbac.models import Permission, Role, RolePermission, UserRole
from atlas.rbac.permissions import (
    PERMISSION_METADATA,
    ROLE_DESCRIPTIONS,
    ROLE_PERMISSIONS,
    ROLE_RANK,
    RoleName,
)


def role_uuid(name: str) -> uuid.UUID:
    """Deterministic UUIDv5 for a seeded system role."""
    return uuid.uuid5(uuid.NAMESPACE_DNS, f"atlas:role:{name}")


def permission_uuid(code: str) -> uuid.UUID:
    """Deterministic UUIDv5 for a seeded permission."""
    return uuid.uuid5(uuid.NAMESPACE_DNS, f"atlas:perm:{code}")


class RBACService:
    """Authoritative database-backed RBAC operations."""

    @staticmethod
    async def ensure_seeded(db: AsyncSession) -> None:
        """Idempotently ensure system roles, permissions, and role_permissions exist."""
        existing_roles = {
            r.name: r for r in (await db.scalars(sa.select(Role))).all()
        }
        existing_perms = {
            p.code: p for p in (await db.scalars(sa.select(Permission))).all()
        }

        added = False
        for role_name in RoleName:
            if role_name.value not in existing_roles:
                role = Role(
                    id=role_uuid(role_name.value),
                    name=role_name.value,
                    description=ROLE_DESCRIPTIONS[role_name],
                    is_system=True,
                )
                db.add(role)
                existing_roles[role_name.value] = role
                added = True

        for perm_code, (desc, resource, action) in PERMISSION_METADATA.items():
            if perm_code.value not in existing_perms:
                perm = Permission(
                    id=permission_uuid(perm_code.value),
                    code=perm_code.value,
                    description=desc,
                    resource=resource,
                    action=action,
                )
                db.add(perm)
                existing_perms[perm_code.value] = perm
                added = True

        if added:
            await db.flush()

        existing_links = set(
            (
                await db.execute(
                    sa.select(RolePermission.role_id, RolePermission.permission_id)
                )
            ).all()
        )
        link_added = False
        for role_name, perm_codes in ROLE_PERMISSIONS.items():
            role_id = existing_roles[role_name.value].id
            for perm_code in perm_codes:
                perm_id = existing_perms[perm_code.value].id
                if (role_id, perm_id) not in existing_links:
                    db.add(RolePermission(role_id=role_id, permission_id=perm_id))
                    existing_links.add((role_id, perm_id))
                    link_added = True

        if link_added:
            await db.flush()

    @staticmethod
    async def assign_default_user_role(db: AsyncSession, user_id: uuid.UUID) -> list[str]:
        """Ensure RBAC tables are seeded and assign the default USER role."""
        await RBACService.ensure_seeded(db)
        user_role = await db.scalar(sa.select(Role).where(Role.name == RoleName.USER.value))
        if user_role is None:
            raise RuntimeError("Default USER role missing after RBAC seeding.")

        existing = await db.scalar(
            sa.select(UserRole).where(
                UserRole.user_id == user_id,
                UserRole.role_id == user_role.id,
            )
        )
        if existing is None:
            db.add(UserRole(user_id=user_id, role_id=user_role.id))
            await db.flush()
        return [RoleName.USER.value]

    @staticmethod
    async def get_user_roles_and_permissions(
        db: AsyncSession, user_id: uuid.UUID
    ) -> tuple[frozenset[str], frozenset[str]]:
        """Load authoritative roles and permissions for `user_id` from DB."""
        role_rows = (
            await db.scalars(
                sa.select(Role.name)
                .join(UserRole, UserRole.role_id == Role.id)
                .where(UserRole.user_id == user_id)
            )
        ).all()
        if not role_rows:
            return frozenset(), frozenset()

        perm_rows = (
            await db.scalars(
                sa.select(Permission.code)
                .join(RolePermission, RolePermission.permission_id == Permission.id)
                .join(Role, Role.id == RolePermission.role_id)
                .join(UserRole, UserRole.role_id == Role.id)
                .where(UserRole.user_id == user_id)
                .distinct()
            )
        ).all()
        return frozenset(role_rows), frozenset(perm_rows)

    @staticmethod
    async def get_users_roles_map(
        db: AsyncSession, user_ids: list[uuid.UUID]
    ) -> dict[uuid.UUID, list[str]]:
        """Batch-load sorted role names for multiple user IDs."""
        if not user_ids:
            return {}
        rows = (
            await db.execute(
                sa.select(UserRole.user_id, Role.name)
                .join(Role, Role.id == UserRole.role_id)
                .where(UserRole.user_id.in_(user_ids))
            )
        ).all()
        mapping: dict[uuid.UUID, list[str]] = {uid: [] for uid in user_ids}
        for uid, role_name in rows:
            mapping.setdefault(uid, []).append(role_name)
        for uid, rlist in mapping.items():
            mapping[uid] = sorted(
                set(rlist),
                key=lambda r: (
                    ROLE_RANK.get(RoleName(r), 0) if r in RoleName._value2member_map_ else 0
                ),
                reverse=True,
            )
        return mapping

    @staticmethod
    async def list_roles_with_permissions(
        db: AsyncSession,
    ) -> list[tuple[Role, list[str]]]:
        """List all roles along with their sorted permission codes."""
        await RBACService.ensure_seeded(db)
        roles = (await db.scalars(sa.select(Role).order_by(Role.name.asc()))).all()
        rp_rows = (
            await db.execute(
                sa.select(RolePermission.role_id, Permission.code).join(
                    Permission, Permission.id == RolePermission.permission_id
                )
            )
        ).all()
        perms_by_role: dict[uuid.UUID, list[str]] = {}
        for role_id, code in rp_rows:
            perms_by_role.setdefault(role_id, []).append(code)

        sorted_roles = sorted(
            roles,
            key=lambda r: ROLE_RANK.get(RoleName(r.name), 0)
            if r.name in RoleName._value2member_map_
            else 0,
            reverse=True,
        )
        return [(role, sorted(perms_by_role.get(role.id, []))) for role in sorted_roles]

    @staticmethod
    async def count_active_super_admins(
        db: AsyncSession, *, for_update: bool = False
    ) -> list[uuid.UUID]:
        """Return IDs of active SUPER_ADMIN users."""
        stmt = (
            sa.select(User.id)
            .join(UserRole, UserRole.user_id == User.id)
            .join(Role, Role.id == UserRole.role_id)
            .where(
                Role.name == RoleName.SUPER_ADMIN.value,
                User.is_active.is_(True),
                User.account_status == "active",
            )
            .order_by(User.id.asc())
        )
        if for_update:
            stmt = stmt.with_for_update(key_share=True)
        return list((await db.scalars(stmt)).all())

    @staticmethod
    async def set_user_roles(
        db: AsyncSession,
        *,
        actor_id: uuid.UUID | None,
        target_user_id: uuid.UUID,
        role_names: list[RoleName],
    ) -> list[str]:
        """Replace all roles for `target_user_id`, enforcing last-super-admin safety."""
        unique_roles = sorted(
            set(role_names),
            key=lambda r: ROLE_RANK[r],
            reverse=True,
        )
        if not unique_roles:
            raise ValidationError(
                message="At least one role must be assigned to a user.",
                code="ROLES_REQUIRED",
            )

        await RBACService.ensure_seeded(db)
        target_role_names = [r.value for r in unique_roles]
        role_rows = (
            await db.scalars(sa.select(Role).where(Role.name.in_(target_role_names)))
        ).all()
        role_by_name = {r.name: r for r in role_rows}
        if len(role_by_name) != len(target_role_names):
            raise ValidationError(message="One or more roles do not exist.", code="INVALID_ROLE")

        current_roles, _ = await RBACService.get_user_roles_and_permissions(db, target_user_id)
        if (
            RoleName.SUPER_ADMIN.value in current_roles
            and RoleName.SUPER_ADMIN not in unique_roles
        ):
            active_super_admins = await RBACService.count_active_super_admins(db, for_update=True)
            if target_user_id in active_super_admins and len(active_super_admins) <= 1:
                raise ConflictError(
                    message="Cannot remove SUPER_ADMIN from the last active super administrator.",
                    code="LAST_SUPER_ADMIN_PROTECTED",
                )

        await db.execute(sa.delete(UserRole).where(UserRole.user_id == target_user_id))
        for role_name in target_role_names:
            db.add(
                UserRole(
                    user_id=target_user_id,
                    role_id=role_by_name[role_name].id,
                    assigned_by=actor_id,
                )
            )
        await db.flush()
        return target_role_names
