"""Aggregate model imports for Alembic metadata discovery."""

from atlas.audit.models import AuditLog
from atlas.auth.models import (
    EmailVerificationToken,
    OAuthIdentity,
    PasswordResetToken,
    User,
    UserSession,
)
from atlas.db.base import Base
from atlas.rbac.models import Permission, Role, RolePermission, UserRole
from atlas.users.models import AccountSecurityEvent, UserCredential, UserPreference

__all__ = [
    "AccountSecurityEvent",
    "AuditLog",
    "Base",
    "EmailVerificationToken",
    "OAuthIdentity",
    "PasswordResetToken",
    "Permission",
    "Role",
    "RolePermission",
    "User",
    "UserCredential",
    "UserPreference",
    "UserRole",
    "UserSession",
]
