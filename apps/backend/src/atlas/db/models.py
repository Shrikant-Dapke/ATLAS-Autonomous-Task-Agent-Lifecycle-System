"""Aggregate model imports for Alembic metadata discovery."""

from atlas.approvals.models import Approval
from atlas.audit.models import AuditLog
from atlas.auth.models import (
    EmailVerificationToken,
    OAuthIdentity,
    PasswordResetToken,
    User,
    UserSession,
)
from atlas.autonomy.models import PolicyDecisionRecord
from atlas.bridge.models import Device, UserWorkspace
from atlas.db.base import Base
from atlas.execution.models import Execution, ExecutionArtifact, ToolInvocation
from atlas.rbac.models import Permission, Role, RolePermission, UserRole
from atlas.tools.models import ToolDefinitionRecord
from atlas.users.models import AccountSecurityEvent, UserCredential, UserPreference

__all__ = [
    "AccountSecurityEvent",
    "Approval",
    "AuditLog",
    "Base",
    "Device",
    "EmailVerificationToken",
    "Execution",
    "ExecutionArtifact",
    "OAuthIdentity",
    "PasswordResetToken",
    "Permission",
    "PolicyDecisionRecord",
    "Role",
    "RolePermission",
    "ToolDefinitionRecord",
    "ToolInvocation",
    "User",
    "UserCredential",
    "UserPreference",
    "UserRole",
    "UserSession",
    "UserWorkspace",
]
