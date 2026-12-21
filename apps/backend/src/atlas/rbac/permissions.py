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

    # M3 user-owned tool, execution, approval, device, workspace & bridge permissions
    TOOLS_READ = "tools:read"
    TOOLS_EXECUTE = "tools:execute"
    EXECUTIONS_READ_OWN = "executions:read:own"
    EXECUTIONS_CANCEL_OWN = "executions:cancel:own"
    APPROVALS_READ_OWN = "approvals:read:own"
    APPROVALS_DECIDE_OWN = "approvals:decide:own"
    DEVICES_MANAGE_OWN = "devices:manage:own"
    WORKSPACES_MANAGE_OWN = "workspaces:manage:own"
    ARTIFACTS_READ_OWN = "artifacts:read:own"
    BRIDGE_CONNECT_OWN = "bridge:connect:own"

    # Intelligence & Planning user permissions
    TASKS_CREATE = "tasks:create"
    TASKS_READ_OWN = "tasks:read:own"
    TASKS_UPDATE_OWN = "tasks:update:own"
    TASKS_CANCEL_OWN = "tasks:cancel:own"
    AGENTS_READ = "agents:read"
    AGENTS_MANAGE_OWN = "agents:manage:own"

    # Milestone 6 — Memory, Knowledge & Conversations (own-scope only; no :any reads)
    MEMORIES_READ_OWN = "memories:read:own"
    MEMORIES_WRITE_OWN = "memories:write:own"
    MEMORIES_DELETE_OWN = "memories:delete:own"
    KNOWLEDGE_READ_OWN = "knowledge:read:own"
    KNOWLEDGE_WRITE_OWN = "knowledge:write:own"
    KNOWLEDGE_DELETE_OWN = "knowledge:delete:own"
    CONVERSATIONS_READ_OWN = "conversations:read:own"
    CONVERSATIONS_WRITE_OWN = "conversations:write:own"

    # Admin permissions
    USERS_LIST = "users:list"
    USERS_READ = "users:read"
    USERS_UPDATE_STATUS = "users:update_status"
    USERS_REVOKE_SESSIONS = "users:revoke_sessions"
    ROLES_READ = "roles:read"
    AUDIT_READ = "audit:read"
    SECURITY_EVENTS_READ_ANY = "security_events:read:any"
    EXECUTIONS_READ_ANY = "executions:read:any"
    APPROVALS_READ_ANY = "approvals:read:any"
    TOOLS_MANAGE = "tools:manage"
    TASKS_READ_ANY = "tasks:read:any"

    # Super-admin permissions
    USERS_MANAGE_ROLES = "users:manage_roles"
    USERS_DELETE = "users:delete"
    ROLES_MANAGE = "roles:manage"
    SYSTEM_MANAGE = "system:manage"
    APPROVALS_CANCEL_ANY = "approvals:cancel:any"
    SANDBOX_MANAGE = "sandbox:manage"
    AGENTS_MANAGE_SYSTEM = "agents:manage:system"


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
    PermissionCode.TOOLS_READ: ("Discover available tools and schemas", "tools", "read"),
    PermissionCode.TOOLS_EXECUTE: ("Submit tool executions", "tools", "execute"),
    PermissionCode.EXECUTIONS_READ_OWN: ("View own tool executions", "executions", "read"),
    PermissionCode.EXECUTIONS_CANCEL_OWN: ("Cancel own tool executions", "executions", "cancel"),
    PermissionCode.APPROVALS_READ_OWN: ("View own execution approvals", "approvals", "read"),
    PermissionCode.APPROVALS_DECIDE_OWN: (
        "Approve or reject own pending execution approvals",
        "approvals",
        "decide",
    ),
    PermissionCode.DEVICES_MANAGE_OWN: (
        "Enroll, inspect, and revoke own desktop devices",
        "devices",
        "manage",
    ),
    PermissionCode.WORKSPACES_MANAGE_OWN: (
        "Authorize and remove own local workspaces",
        "workspaces",
        "manage",
    ),
    PermissionCode.ARTIFACTS_READ_OWN: ("Download own execution artifacts", "artifacts", "read"),
    PermissionCode.BRIDGE_CONNECT_OWN: (
        "Connect own desktop device to the execution bridge",
        "bridge",
        "connect",
    ),
    PermissionCode.TASKS_CREATE: ("Create and plan new autonomous tasks", "tasks", "create"),
    PermissionCode.TASKS_READ_OWN: ("View own tasks, plans, steps, and events", "tasks", "read"),
    PermissionCode.TASKS_UPDATE_OWN: ("Update own tasks", "tasks", "update"),
    PermissionCode.TASKS_CANCEL_OWN: ("Cancel own tasks", "tasks", "cancel"),
    PermissionCode.AGENTS_READ: ("Discover built-in and owned agent definitions", "agents", "read"),
    PermissionCode.AGENTS_MANAGE_OWN: (
        "Create, version, and validate own custom or dynamic agents",
        "agents",
        "manage",
    ),
    PermissionCode.MEMORIES_READ_OWN: (
        "List, inspect, and search own memories",
        "memories",
        "read",
    ),
    PermissionCode.MEMORIES_WRITE_OWN: (
        "Create, update, approve, reject, and extract own memories",
        "memories",
        "write",
    ),
    PermissionCode.MEMORIES_DELETE_OWN: (
        "Delete or archive own memories",
        "memories",
        "delete",
    ),
    PermissionCode.KNOWLEDGE_READ_OWN: (
        "List, inspect, and search own knowledge documents and chunks",
        "knowledge",
        "read",
    ),
    PermissionCode.KNOWLEDGE_WRITE_OWN: (
        "Upload, ingest, and re-index own knowledge documents",
        "knowledge",
        "write",
    ),
    PermissionCode.KNOWLEDGE_DELETE_OWN: (
        "Delete own knowledge documents and stored files",
        "knowledge",
        "delete",
    ),
    PermissionCode.CONVERSATIONS_READ_OWN: (
        "List and read own conversations and messages",
        "conversations",
        "read",
    ),
    PermissionCode.CONVERSATIONS_WRITE_OWN: (
        "Create, update, append messages to, and delete own conversations",
        "conversations",
        "write",
    ),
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
    PermissionCode.EXECUTIONS_READ_ANY: (
        "View any user's execution records",
        "executions",
        "read_any",
    ),
    PermissionCode.APPROVALS_READ_ANY: (
        "View any user's approval metadata",
        "approvals",
        "read_any",
    ),
    PermissionCode.TOOLS_MANAGE: ("Enable or disable tool versions", "tools", "manage"),
    PermissionCode.TASKS_READ_ANY: (
        "View any user's tasks, plans, and events",
        "tasks",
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
    PermissionCode.APPROVALS_CANCEL_ANY: (
        "Cancel pending approvals across users",
        "approvals",
        "cancel_any",
    ),
    PermissionCode.SANDBOX_MANAGE: (
        "Manage isolated sandbox configuration and health",
        "sandbox",
        "manage",
    ),
    PermissionCode.AGENTS_MANAGE_SYSTEM: (
        "Manage built-in and system agent definitions",
        "agents",
        "manage_system",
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
        PermissionCode.TOOLS_READ,
        PermissionCode.TOOLS_EXECUTE,
        PermissionCode.EXECUTIONS_READ_OWN,
        PermissionCode.EXECUTIONS_CANCEL_OWN,
        PermissionCode.APPROVALS_READ_OWN,
        PermissionCode.APPROVALS_DECIDE_OWN,
        PermissionCode.DEVICES_MANAGE_OWN,
        PermissionCode.WORKSPACES_MANAGE_OWN,
        PermissionCode.ARTIFACTS_READ_OWN,
        PermissionCode.BRIDGE_CONNECT_OWN,
        PermissionCode.TASKS_CREATE,
        PermissionCode.TASKS_READ_OWN,
        PermissionCode.TASKS_UPDATE_OWN,
        PermissionCode.TASKS_CANCEL_OWN,
        PermissionCode.AGENTS_READ,
        PermissionCode.AGENTS_MANAGE_OWN,
        PermissionCode.MEMORIES_READ_OWN,
        PermissionCode.MEMORIES_WRITE_OWN,
        PermissionCode.MEMORIES_DELETE_OWN,
        PermissionCode.KNOWLEDGE_READ_OWN,
        PermissionCode.KNOWLEDGE_WRITE_OWN,
        PermissionCode.KNOWLEDGE_DELETE_OWN,
        PermissionCode.CONVERSATIONS_READ_OWN,
        PermissionCode.CONVERSATIONS_WRITE_OWN,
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
        PermissionCode.EXECUTIONS_READ_ANY,
        PermissionCode.APPROVALS_READ_ANY,
        PermissionCode.TOOLS_MANAGE,
        PermissionCode.TASKS_READ_ANY,
    }
)

_SUPER_ADMIN_ONLY_PERMS: frozenset[PermissionCode] = frozenset(
    {
        PermissionCode.USERS_MANAGE_ROLES,
        PermissionCode.USERS_DELETE,
        PermissionCode.ROLES_MANAGE,
        PermissionCode.SYSTEM_MANAGE,
        PermissionCode.APPROVALS_CANCEL_ANY,
        PermissionCode.SANDBOX_MANAGE,
        PermissionCode.AGENTS_MANAGE_SYSTEM,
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
