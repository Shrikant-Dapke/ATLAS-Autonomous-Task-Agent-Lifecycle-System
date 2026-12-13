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

__all__ = [
    "AuditLog",
    "Base",
    "EmailVerificationToken",
    "OAuthIdentity",
    "PasswordResetToken",
    "User",
    "UserSession",
]
