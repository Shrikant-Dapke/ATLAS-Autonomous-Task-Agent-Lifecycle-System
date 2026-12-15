"""Centralized Role-Based Access Control (RBAC) roles, permissions, and hierarchy helpers."""

from collections.abc import Iterable
from enum import StrEnum


class RoleName(StrEnum):
    SUPER_ADMIN = "SUPER_ADMIN"
    ADMIN = "ADMIN"
    USER = "USER"


ROLE_RANK: dict[RoleName, int] = {
    RoleName.USER: 10,
    RoleName.ADMIN: 50,
    RoleName.SUPER_ADMIN: 100,
}

ROLE_DESCRIPTIONS: dict[RoleName, str] = {
    RoleName.SUPER_ADMIN: "Full platform control including role assignment and user deletion",
    RoleName.ADMIN: "User moderation, session revocation, role inspection, and audit log access",
    RoleName.USER: "Standard authenticated ATLAS user",
}


class PermissionCode(StrEnum):
    # Own-account permissions
    PROFILE_READ_OWN = "profile:read:own"
    PROFILE_UPDATE_OWN = "profile:update:own"
    SETTINGS_READ_OWN = "settings:read:own"
    SETTINGS_UPDATE_OWN = "settings:update:own"
    SESSIONS_READ_OWN = "sessions:read:own"
    SESSIONS_REVOKE_OWN = "sessions:revoke:own"
    SECURITY_EVENTS_READ_OWN = "security_events:read:own"
    ACCOUNT_DEACTIVATE_OWN = "account:deactivate:own"
    ACCOUNT_DELETE_OWN = "account:delete:own"

    # Admin permissions
    USERS_LIST = "users:list"
    USERS_READ = "users:read"
    USERS_UPDATE_STATUS = "users:update_status"
    USERS_REVOKE_SESSIONS = "users:revoke_sessions"
    ROLES_READ = "roles:read"
    AUDIT_READ = "audit:read"
    SECURITY_EVENTS_READ_ANY = "security_events:read:any"

    # Super-admin permissions
    USERS_MANAGE_ROLES = "users:manage_roles"
    USERS_DELETE = "users:delete"
    ROLES_MANAGE = "roles:manage"
    SYSTEM_MANAGE = "system:manage"


PERMISSION_METADATA: dict[PermissionCode, tuple[str, str, str]] = {
    PermissionCode.PROFILE_READ_OWN: ("Read own user profile", "profile", "read"),
    PermissionCode.PROFILE_UPDATE_OWN: ("Update own user profile", "profile", "update"),
    PermissionCode.SETTINGS_READ_OWN: ("Read own account preferences", "settings", "read"),
    PermissionCode.SETTINGS_UPDATE_OWN: ("Update own account preferences", "settings", "update"),
    PermissionCode.SESSIONS_READ_OWN: ("View own active and recent sessions", "sessions", "read"),
    PermissionCode.SESSIONS_REVOKE_OWN: ("Revoke own sessions", "sessions", "revoke"),
    PermissionCode.SECURITY_EVENTS_READ_OWN: (
        "View own account security event log",
        "security_events",
        "read",
    ),
    PermissionCode.ACCOUNT_DEACTIVATE_OWN: ("Deactivate own account", "account", "deactivate"),
    PermissionCode.ACCOUNT_DELETE_OWN: ("Request deletion of own account", "account", "delete"),
    PermissionCode.USERS_LIST: ("List user accounts", "users", "list"),
    PermissionCode.USERS_READ: ("View user account details", "users", "read"),
    PermissionCode.USERS_UPDATE_STATUS: ("Update user account status", "users", "update_status"),
    PermissionCode.USERS_REVOKE_SESSIONS: (
        "Revoke sessions for a user",
        "users",
        "revoke_sessions",
    ),
    PermissionCode.ROLES_READ: ("View RBAC roles and permissions", "roles", "read"),
    PermissionCode.AUDIT_READ: ("View system audit logs", "audit", "read"),
    PermissionCode.SECURITY_EVENTS_READ_ANY: (
        "View any user's security events",
        "security_events",
        "read_any",
    ),
    PermissionCode.USERS_MANAGE_ROLES: ("Assign and remove user roles", "users", "manage_roles"),
    PermissionCode.USERS_DELETE: ("Delete or anonymize user accounts", "users", "delete"),
    PermissionCode.ROLES_MANAGE: ("Manage role definitions and permissions", "roles", "manage"),
    PermissionCode.SYSTEM_MANAGE: (
        "Manage system-wide administrative configuration",
        "system",
        "manage",
    ),
}

_USER_PERMS: frozenset[PermissionCode] = frozenset(
    {
        PermissionCode.PROFILE_READ_OWN,
        PermissionCode.PROFILE_UPDATE_OWN,
        PermissionCode.SETTINGS_READ_OWN,
        PermissionCode.SETTINGS_UPDATE_OWN,
        PermissionCode.SESSIONS_READ_OWN,
        PermissionCode.SESSIONS_REVOKE_OWN,
        PermissionCode.SECURITY_EVENTS_READ_OWN,
        PermissionCode.ACCOUNT_DEACTIVATE_OWN,
        PermissionCode.ACCOUNT_DELETE_OWN,
    }
)

_ADMIN_ONLY_PERMS: frozenset[PermissionCode] = frozenset(
    {
        PermissionCode.USERS_LIST,
        PermissionCode.USERS_READ,
        PermissionCode.USERS_UPDATE_STATUS,
        PermissionCode.USERS_REVOKE_SESSIONS,
        PermissionCode.ROLES_READ,
        PermissionCode.AUDIT_READ,
        PermissionCode.SECURITY_EVENTS_READ_ANY,
    }
)

_SUPER_ADMIN_ONLY_PERMS: frozenset[PermissionCode] = frozenset(
    {
        PermissionCode.USERS_MANAGE_ROLES,
        PermissionCode.USERS_DELETE,
        PermissionCode.ROLES_MANAGE,
        PermissionCode.SYSTEM_MANAGE,
    }
)

ROLE_PERMISSIONS: dict[RoleName, frozenset[PermissionCode]] = {
    RoleName.USER: _USER_PERMS,
    RoleName.ADMIN: _USER_PERMS | _ADMIN_ONLY_PERMS,
    RoleName.SUPER_ADMIN: _USER_PERMS | _ADMIN_ONLY_PERMS | _SUPER_ADMIN_ONLY_PERMS,
}


def highest_role_rank(roles: Iterable[str]) -> int:
    """Return the highest numerical privilege rank among `roles` (0 if none)."""
    best = 0
    for role in roles:
        try:
            rank = ROLE_RANK[RoleName(role)]
        except ValueError:
            rank = 0
        if rank > best:
            best = rank
    return best


def can_manage_target(actor_roles: Iterable[str], target_roles: Iterable[str]) -> bool:
    """Return True if actor may perform administrative actions on target.

    SUPER_ADMIN can manage any target (subject to last-super-admin safety checks).
    ADMIN can strictly manage accounts whose highest role is below ADMIN (i.e. USER only).
    """
    actor_set = set(actor_roles)
    if RoleName.SUPER_ADMIN.value in actor_set:
        return True
    if RoleName.ADMIN.value in actor_set:
        return highest_role_rank(target_roles) < ROLE_RANK[RoleName.ADMIN]
    return False
