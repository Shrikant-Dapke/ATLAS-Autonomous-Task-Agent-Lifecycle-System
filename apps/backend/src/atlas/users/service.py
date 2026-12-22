"""User profile, preferences, account lifecycle, and administrative user management service."""

from __future__ import annotations

import asyncio
import uuid
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from atlas.audit.models import AuditLog
from atlas.audit.service import AuditService
from atlas.auth.models import (
    EmailVerificationToken,
    OAuthIdentity,
    PasswordResetToken,
    User,
    UserSession,
)
from atlas.auth.security import hmac_identifier, verify_password
from atlas.auth.service import RequestMetadata, _sort_roles
from atlas.core.config import Settings
from atlas.core.errors import (
    AuthenticationError,
    AuthorizationError,
    ConflictError,
    NotFoundError,
)
from atlas.core.logging import get_logger
from atlas.email.base import EmailMessage, EmailProvider
from atlas.email.templates import build_security_alert_email
from atlas.rbac.models import Role, UserRole
from atlas.rbac.permissions import RoleName, can_manage_target
from atlas.rbac.service import RBACService
from atlas.users.events import SecurityEventRecorder
from atlas.users.models import AccountSecurityEvent, UserCredential, UserPreference
from atlas.users.schemas import (
    AdminUpdateUserRolesRequest,
    AdminUpdateUserStatusRequest,
    AdminUserDetailResponse,
    AdminUserSummaryResponse,
    AuditLogResponse,
    DeactivateAccountRequest,
    DeleteAccountRequest,
    PaginatedAdminUsersResponse,
    PaginatedAuditLogsResponse,
    PaginatedSecurityEventsResponse,
    RoleSummaryResponse,
    SecurityEventResponse,
    UpdatePreferencesRequest,
    UpdateProfileRequest,
    UserPreferencesResponse,
    UserProfileDetailResponse,
)

if TYPE_CHECKING:
    from atlas.api.deps import AuthContext

logger = get_logger(__name__)


def _escape_like(term: str) -> str:
    return term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


class UserService:
    """Handles self-service user management and RBAC-guarded administrative operations."""

    def __init__(
        self,
        *,
        db: AsyncSession,
        settings: Settings,
        email_provider: EmailProvider,
        email_retry_attempts: int = 2,
        email_retry_delay_seconds: float = 0.05,
    ) -> None:
        self._db = db
        self._settings = settings
        self._email = email_provider
        self._email_retry_attempts = max(1, email_retry_attempts)
        self._email_retry_delay_seconds = max(0.0, email_retry_delay_seconds)

    async def _lock_user(self, user_id: uuid.UUID) -> User | None:
        """Level 1 lock matching Global Lock Ordering Hierarchy."""
        return await self._db.scalar(
            sa.select(User)
            .where(User.id == user_id)
            .with_for_update(key_share=True)
            .execution_options(populate_existing=True)
        )

    async def _send_email_best_effort(self, message: EmailMessage, *, context: str) -> bool:
        hmac_key = self._settings.get_effective_rate_limit_hmac_key()
        recipient_id = hmac_identifier(str(message.to), hmac_key)
        for attempt in range(1, self._email_retry_attempts + 1):
            try:
                await self._email.send_email(message)
                return True
            except Exception as exc:
                retryable = bool(getattr(exc, "retryable", True))
                if retryable and attempt < self._email_retry_attempts:
                    if self._email_retry_delay_seconds > 0:
                        await asyncio.sleep(self._email_retry_delay_seconds)
                else:
                    logger.error(
                        "email_delivery_failed",
                        context=context,
                        attempt=attempt,
                        retryable=retryable,
                        recipient_id=recipient_id,
                        error=str(exc),
                    )
                    break
        return False

    async def _revoke_all_user_sessions(self, user_id: uuid.UUID, reason: str) -> int:
        now = datetime.now(UTC)
        res = await self._db.execute(
            sa.update(UserSession)
            .where(UserSession.user_id == user_id, UserSession.revoked_at.is_(None))
            .values(revoked_at=now, revoke_reason=reason)
        )
        return int(res.rowcount or 0)

    @staticmethod
    def build_profile_detail(
        user: User, roles: frozenset[str] | list[str], permissions: frozenset[str] | list[str]
    ) -> UserProfileDetailResponse:
        return UserProfileDetailResponse(
            id=user.id,
            email=user.email,
            email_verified=user.email_verified,
            email_verified_at=user.email_verified_at,
            full_name=user.full_name,
            avatar_url=user.avatar_url,
            bio=user.bio,
            timezone=user.timezone,
            locale=user.locale,
            is_active=user.is_active,
            account_status=user.account_status,
            has_password=user.password_hash is not None,
            roles=_sort_roles(roles),
            permissions=sorted(set(permissions)),
            created_at=user.created_at,
            updated_at=user.updated_at,
            deactivated_at=user.deactivated_at,
            deletion_requested_at=user.deletion_requested_at,
            deletion_scheduled_for=user.deletion_scheduled_for,
        )

    async def update_profile(
        self,
        *,
        user_id: uuid.UUID,
        payload: UpdateProfileRequest,
        meta: RequestMetadata,
    ) -> UserProfileDetailResponse:
        user = await self._lock_user(user_id)
        if user is None or not user.is_active or user.account_status != "active":
            raise AuthenticationError(message="Account unavailable.", code="INVALID_TOKEN")

        fields_set = payload.model_fields_set
        changed_fields: list[str] = []
        if "full_name" in fields_set:
            user.full_name = payload.full_name
            changed_fields.append("full_name")
        if "bio" in fields_set:
            user.bio = payload.bio
            changed_fields.append("bio")
        if "avatar_url" in fields_set:
            user.avatar_url = payload.avatar_url
            changed_fields.append("avatar_url")
        if "timezone" in fields_set and payload.timezone is not None:
            user.timezone = payload.timezone
            changed_fields.append("timezone")
        if "locale" in fields_set and payload.locale is not None:
            user.locale = payload.locale
            changed_fields.append("locale")

        if changed_fields:
            await AuditService.record(
                self._db,
                "user.profile_updated",
                user_id=user.id,
                resource_type="user",
                resource_id=user.id,
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
                metadata={"fields": changed_fields},
            )
            await SecurityEventRecorder.record(
                self._db,
                user_id=user.id,
                event_type="profile_updated",
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
                metadata={"fields": changed_fields},
            )
            await self._db.commit()
            await self._db.refresh(user)

        roles, perms = await RBACService.get_user_roles_and_permissions(self._db, user.id)
        return self.build_profile_detail(user, roles, perms)

    async def get_preferences(self, *, user_id: uuid.UUID) -> UserPreferencesResponse:
        pref = await self._db.scalar(
            sa.select(UserPreference).where(UserPreference.user_id == user_id)
        )
        if pref is None:
            pref = UserPreference(user_id=user_id)
            self._db.add(pref)
            await self._db.commit()
            await self._db.refresh(pref)
        return UserPreferencesResponse.model_validate(pref)

    async def update_preferences(
        self,
        *,
        user_id: uuid.UUID,
        payload: UpdatePreferencesRequest,
        meta: RequestMetadata,
    ) -> UserPreferencesResponse:
        user = await self._lock_user(user_id)
        if user is None or not user.is_active or user.account_status != "active":
            raise AuthenticationError(message="Account unavailable.", code="INVALID_TOKEN")

        pref = await self._db.scalar(
            sa.select(UserPreference)
            .where(UserPreference.user_id == user.id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if pref is None:
            pref = UserPreference(user_id=user.id)
            self._db.add(pref)
            await self._db.flush()

        changed_fields: list[str] = []
        for field_name in payload.model_fields_set:
            val = getattr(payload, field_name)
            if val is not None:
                setattr(pref, field_name, val)
                changed_fields.append(field_name)

        if changed_fields:
            await AuditService.record(
                self._db,
                "user.preferences_updated",
                user_id=user.id,
                resource_type="user_preference",
                resource_id=pref.id,
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
                metadata={"fields": changed_fields},
            )
            await SecurityEventRecorder.record(
                self._db,
                user_id=user.id,
                event_type="preferences_updated",
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
                metadata={"fields": changed_fields},
            )
            await self._db.commit()
            await self._db.refresh(pref)

        return UserPreferencesResponse.model_validate(pref)

    async def list_security_events(
        self, *, user_id: uuid.UUID, limit: int = 25, offset: int = 0
    ) -> PaginatedSecurityEventsResponse:
        total = int(
            await self._db.scalar(
                sa.select(sa.func.count(AccountSecurityEvent.id)).where(
                    AccountSecurityEvent.user_id == user_id
                )
            )
            or 0
        )
        rows = (
            await self._db.scalars(
                sa.select(AccountSecurityEvent)
                .where(AccountSecurityEvent.user_id == user_id)
                .order_by(AccountSecurityEvent.created_at.desc())
                .limit(limit)
                .offset(offset)
            )
        ).all()
        return PaginatedSecurityEventsResponse(
            items=[
                SecurityEventResponse(
                    id=row.id,
                    event_type=row.event_type,
                    severity=row.severity,
                    ip_address=row.ip_address,
                    user_agent=row.user_agent,
                    metadata=row.metadata_json,
                    created_at=row.created_at,
                )
                for row in rows
            ],
            total=total,
            limit=limit,
            offset=offset,
        )

    async def _guard_last_super_admin(self, user_id: uuid.UUID) -> None:
        roles, _ = await RBACService.get_user_roles_and_permissions(self._db, user_id)
        if RoleName.SUPER_ADMIN.value in roles:
            active_super_admins = await RBACService.count_active_super_admins(
                self._db, for_update=True
            )
            if user_id in active_super_admins and len(active_super_admins) <= 1:
                raise ConflictError(
                    message="Cannot disable or delete the last active super administrator.",
                    code="LAST_SUPER_ADMIN_PROTECTED",
                )

    async def deactivate_account(
        self,
        *,
        user_id: uuid.UUID,
        payload: DeactivateAccountRequest,
        meta: RequestMetadata,
    ) -> None:
        user = await self._lock_user(user_id)
        if user is None or not user.is_active or user.account_status != "active":
            raise AuthenticationError(message="Account unavailable.", code="INVALID_TOKEN")

        if user.password_hash is not None and (
            not payload.password or not verify_password(payload.password, user.password_hash)
        ):
            raise AuthenticationError(
                message="Current password is incorrect.",
                code="INVALID_CURRENT_PASSWORD",
            )

        await self._guard_last_super_admin(user.id)

        now = datetime.now(UTC)
        user.is_active = False
        user.account_status = "deactivated"
        user.deactivated_at = now
        revoked = await self._revoke_all_user_sessions(user.id, "account_deactivated")

        await AuditService.record(
            self._db,
            "user.account_deactivated",
            user_id=user.id,
            resource_type="user",
            resource_id=user.id,
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
            metadata={"revoked_sessions": revoked, "has_reason": bool(payload.reason)},
        )
        await SecurityEventRecorder.record(
            self._db,
            user_id=user.id,
            event_type="account_deactivated",
            severity="warning",
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
            metadata={"revoked_sessions": revoked},
        )
        await self._db.commit()

        await self._send_email_best_effort(
            build_security_alert_email(
                user.email,
                "Your ATLAS account was deactivated and all active sessions were signed out.",
            ),
            context="user.account_deactivated_alert",
        )

    async def delete_account(
        self,
        *,
        user_id: uuid.UUID,
        payload: DeleteAccountRequest,
        meta: RequestMetadata,
    ) -> str:
        user = await self._lock_user(user_id)
        if user is None or user.account_status == "deleted":
            raise AuthenticationError(message="Account unavailable.", code="INVALID_TOKEN")

        if user.password_hash is not None and (
            not payload.password or not verify_password(payload.password, user.password_hash)
        ):
            raise AuthenticationError(
                message="Current password is incorrect.",
                code="INVALID_CURRENT_PASSWORD",
            )

        await self._guard_last_super_admin(user.id)

        original_email = user.email
        now = datetime.now(UTC)
        revoked = await self._revoke_all_user_sessions(user.id, "account_deleted")

        pending_knowledge_keys: list[str] = []
        if payload.immediate:
            pending_knowledge_keys = await self._anonymize_deleted_user(user, now)
            audit_action = "user.account_deleted"
            event_type = "account_deleted"
            summary = "Your ATLAS account was permanently deleted and anonymized."
            result_status = "deleted"
        else:
            user.is_active = False
            user.account_status = "pending_deletion"
            user.deletion_requested_at = now
            user.deletion_scheduled_for = now + timedelta(days=30)
            audit_action = "user.account_deletion_requested"
            event_type = "account_deletion_requested"
            summary = (
                "Account deletion was requested for your ATLAS account. "
                "All sessions were signed out."
            )
            result_status = "pending_deletion"

        await AuditService.record(
            self._db,
            audit_action,
            user_id=user.id,
            resource_type="user",
            resource_id=user.id,
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
            metadata={"revoked_sessions": revoked, "immediate": payload.immediate},
        )
        await SecurityEventRecorder.record(
            self._db,
            user_id=user.id,
            event_type=event_type,
            severity="critical",
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
            metadata={"revoked_sessions": revoked, "immediate": payload.immediate},
        )
        await self._db.commit()

        if pending_knowledge_keys:
            from atlas.memory.service import MemoryService

            MemoryService.unlink_user_knowledge_files(
                doc_keys=pending_knowledge_keys,
                knowledge_dir=self._settings.knowledge_dir,
            )

        await self._send_email_best_effort(
            build_security_alert_email(original_email, summary),
            context=f"user.{event_type}_alert",
        )
        return result_status

    async def _anonymize_deleted_user(self, user: User, now: datetime) -> list[str]:
        user.email = f"deleted-{user.id}@deleted.atlas.local"
        user.email_verified = False
        user.email_verified_at = None
        user.password_hash = None
        user.full_name = None
        user.avatar_url = None
        user.bio = None
        user.is_active = False
        user.account_status = "deleted"
        user.failed_login_attempts = 0
        user.locked_until = None
        user.deletion_requested_at = user.deletion_requested_at or now
        user.deleted_at = now

        for model in (
            OAuthIdentity,
            EmailVerificationToken,
            PasswordResetToken,
            UserPreference,
            UserCredential,
        ):
            await self._db.execute(sa.delete(model).where(model.user_id == user.id))

        # GDPR DB delete for M6 data; disk unlink happens post-commit (rollback-safe).
        from atlas.memory.service import MemoryService

        return await MemoryService.delete_user_m6_rows(self._db, user_id=user.id)

    # -----------------------------------------------------------------------
    # Administrative Operations
    # -----------------------------------------------------------------------

    async def admin_list_users(
        self,
        *,
        search: str | None = None,
        account_status: str | None = None,
        role: str | None = None,
        limit: int = 25,
        offset: int = 0,
    ) -> PaginatedAdminUsersResponse:
        base_stmt = sa.select(User)
        count_stmt = sa.select(sa.func.count(sa.distinct(User.id))).select_from(User)

        if search and search.strip():
            pattern = f"%{_escape_like(search.strip())}%"
            cond = sa.or_(
                User.email.ilike(pattern, escape="\\"),
                User.full_name.ilike(pattern, escape="\\"),
            )
            base_stmt = base_stmt.where(cond)
            count_stmt = count_stmt.where(cond)

        if account_status:
            base_stmt = base_stmt.where(User.account_status == account_status)
            count_stmt = count_stmt.where(User.account_status == account_status)

        if role:
            base_stmt = (
                base_stmt.join(UserRole, UserRole.user_id == User.id)
                .join(Role, Role.id == UserRole.role_id)
                .where(Role.name == role)
            )
            count_stmt = (
                count_stmt.join(UserRole, UserRole.user_id == User.id)
                .join(Role, Role.id == UserRole.role_id)
                .where(Role.name == role)
            )

        total = int(await self._db.scalar(count_stmt) or 0)
        users = (
            await self._db.scalars(
                base_stmt.order_by(User.created_at.desc()).limit(limit).offset(offset)
            )
        ).all()
        roles_map = await RBACService.get_users_roles_map(self._db, [u.id for u in users])
        items = [
            AdminUserSummaryResponse(
                id=u.id,
                email=u.email,
                email_verified=u.email_verified,
                full_name=u.full_name,
                is_active=u.is_active,
                account_status=u.account_status,
                roles=roles_map.get(u.id, []),
                created_at=u.created_at,
                updated_at=u.updated_at,
            )
            for u in users
        ]
        return PaginatedAdminUsersResponse(items=items, total=total, limit=limit, offset=offset)

    async def admin_get_user(self, *, target_user_id: uuid.UUID) -> AdminUserDetailResponse:
        user = await self._db.scalar(sa.select(User).where(User.id == target_user_id))
        if user is None:
            raise NotFoundError(message="User not found.", code="USER_NOT_FOUND")

        roles, _ = await RBACService.get_user_roles_and_permissions(self._db, user.id)
        now = datetime.now(UTC)
        active_sessions = int(
            await self._db.scalar(
                sa.select(sa.func.count(UserSession.id)).where(
                    UserSession.user_id == user.id,
                    UserSession.revoked_at.is_(None),
                    UserSession.expires_at > now,
                )
            )
            or 0
        )
        oauth_providers = list(
            (
                await self._db.scalars(
                    sa.select(OAuthIdentity.provider).where(OAuthIdentity.user_id == user.id)
                )
            ).all()
        )
        return AdminUserDetailResponse(
            id=user.id,
            email=user.email,
            email_verified=user.email_verified,
            full_name=user.full_name,
            is_active=user.is_active,
            account_status=user.account_status,
            roles=_sort_roles(roles),
            created_at=user.created_at,
            updated_at=user.updated_at,
            avatar_url=user.avatar_url,
            bio=user.bio,
            timezone=user.timezone,
            locale=user.locale,
            has_password=user.password_hash is not None,
            failed_login_attempts=user.failed_login_attempts,
            locked_until=user.locked_until,
            deactivated_at=user.deactivated_at,
            deletion_requested_at=user.deletion_requested_at,
            deletion_scheduled_for=user.deletion_scheduled_for,
            deleted_at=user.deleted_at,
            active_session_count=active_sessions,
            oauth_providers=sorted(oauth_providers),
        )

    async def admin_update_user_status(
        self,
        *,
        actor: AuthContext,
        target_user_id: uuid.UUID,
        payload: AdminUpdateUserStatusRequest,
        meta: RequestMetadata,
    ) -> AdminUserDetailResponse:
        target = await self._lock_user(target_user_id)
        if target is None:
            raise NotFoundError(message="User not found.", code="USER_NOT_FOUND")

        target_roles, _ = await RBACService.get_user_roles_and_permissions(self._db, target.id)
        if not can_manage_target(actor.roles, target_roles):
            raise AuthorizationError(
                message="You cannot modify an account with equal or higher role privileges.",
                code="ROLE_HIERARCHY_VIOLATION",
            )

        if target.account_status == "deleted":
            raise ConflictError(
                message="Deleted accounts cannot be modified.",
                code="ACCOUNT_ALREADY_DELETED",
            )

        if actor.user.id == target.id and payload.account_status != "active":
            raise ConflictError(
                message="Use self-service account deactivation to deactivate your own account.",
                code="SELF_STATUS_CHANGE_DENIED",
            )

        now = datetime.now(UTC)
        revoked = 0
        if payload.account_status == "active":
            target.is_active = True
            target.account_status = "active"
            target.deactivated_at = None
            target.deletion_requested_at = None
            target.deletion_scheduled_for = None
            target.failed_login_attempts = 0
            target.locked_until = None
        else:
            await self._guard_last_super_admin(target.id)
            target.is_active = False
            target.account_status = payload.account_status
            target.failed_login_attempts = 0
            target.locked_until = None
            if payload.account_status == "deactivated":
                target.deactivated_at = now
            revoked = await self._revoke_all_user_sessions(
                target.id, f"admin_{payload.account_status}"
            )

        await AuditService.record(
            self._db,
            "admin.user_status_updated",
            user_id=actor.user.id,
            resource_type="user",
            resource_id=target.id,
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
            metadata={
                "target_user_id": str(target.id),
                "new_status": payload.account_status,
                "revoked_sessions": revoked,
                "reason": payload.reason,
            },
        )
        await SecurityEventRecorder.record(
            self._db,
            user_id=target.id,
            event_type="admin_status_changed",
            severity="warning",
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
            metadata={
                "actor_id": str(actor.user.id),
                "new_status": payload.account_status,
                "revoked_sessions": revoked,
            },
        )
        await self._db.commit()
        return await self.admin_get_user(target_user_id=target.id)

    async def admin_update_user_roles(
        self,
        *,
        actor: AuthContext,
        target_user_id: uuid.UUID,
        payload: AdminUpdateUserRolesRequest,
        meta: RequestMetadata,
    ) -> AdminUserDetailResponse:
        target = await self._lock_user(target_user_id)
        if target is None:
            raise NotFoundError(message="User not found.", code="USER_NOT_FOUND")
        if target.account_status == "deleted":
            raise ConflictError(
                message="Deleted accounts cannot be modified.",
                code="ACCOUNT_ALREADY_DELETED",
            )

        target_roles, _ = await RBACService.get_user_roles_and_permissions(self._db, target.id)
        if not can_manage_target(actor.roles, target_roles):
            raise AuthorizationError(
                message="You cannot modify roles for this user.",
                code="ROLE_HIERARCHY_VIOLATION",
            )

        assigned = await RBACService.set_user_roles(
            self._db,
            actor_id=actor.user.id,
            target_user_id=target.id,
            role_names=payload.roles,
        )
        await AuditService.record(
            self._db,
            "admin.user_roles_updated",
            user_id=actor.user.id,
            resource_type="user",
            resource_id=target.id,
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
            metadata={
                "target_user_id": str(target.id),
                "roles": assigned,
            },
        )
        await SecurityEventRecorder.record(
            self._db,
            user_id=target.id,
            event_type="admin_roles_changed",
            severity="warning",
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
            metadata={
                "actor_id": str(actor.user.id),
                "roles": assigned,
            },
        )
        await self._db.commit()
        return await self.admin_get_user(target_user_id=target.id)

    async def admin_revoke_user_sessions(
        self,
        *,
        actor: AuthContext,
        target_user_id: uuid.UUID,
        meta: RequestMetadata,
    ) -> int:
        target = await self._lock_user(target_user_id)
        if target is None:
            raise NotFoundError(message="User not found.", code="USER_NOT_FOUND")

        target_roles, _ = await RBACService.get_user_roles_and_permissions(self._db, target.id)
        if not can_manage_target(actor.roles, target_roles):
            raise AuthorizationError(
                message="You cannot revoke sessions for a user with equal or higher privileges.",
                code="ROLE_HIERARCHY_VIOLATION",
            )

        revoked = await self._revoke_all_user_sessions(target.id, "revoked_by_admin")
        await AuditService.record(
            self._db,
            "admin.user_sessions_revoked",
            user_id=actor.user.id,
            resource_type="user",
            resource_id=target.id,
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
            metadata={"target_user_id": str(target.id), "revoked_sessions": revoked},
        )
        await SecurityEventRecorder.record(
            self._db,
            user_id=target.id,
            event_type="admin_sessions_revoked",
            severity="warning",
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
            metadata={"actor_id": str(actor.user.id), "revoked_sessions": revoked},
        )
        await self._db.commit()
        return revoked

    async def admin_delete_user(
        self,
        *,
        actor: AuthContext,
        target_user_id: uuid.UUID,
        meta: RequestMetadata,
    ) -> None:
        if actor.user.id == target_user_id:
            raise ConflictError(
                message="Use self-service deletion to delete your own account.",
                code="SELF_DELETE_DENIED",
            )

        target = await self._lock_user(target_user_id)
        if target is None:
            raise NotFoundError(message="User not found.", code="USER_NOT_FOUND")
        if target.account_status == "deleted":
            raise ConflictError(
                message="Account is already deleted.",
                code="ACCOUNT_ALREADY_DELETED",
            )

        target_roles, _ = await RBACService.get_user_roles_and_permissions(self._db, target.id)
        if not can_manage_target(actor.roles, target_roles):
            raise AuthorizationError(
                message="You cannot delete an account with equal or higher privileges.",
                code="ROLE_HIERARCHY_VIOLATION",
            )

        await self._guard_last_super_admin(target.id)

        now = datetime.now(UTC)
        revoked = await self._revoke_all_user_sessions(target.id, "deleted_by_admin")
        pending_knowledge_keys = await self._anonymize_deleted_user(target, now)

        await AuditService.record(
            self._db,
            "admin.user_deleted",
            user_id=actor.user.id,
            resource_type="user",
            resource_id=target.id,
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
            metadata={"target_user_id": str(target.id), "revoked_sessions": revoked},
        )
        await SecurityEventRecorder.record(
            self._db,
            user_id=target.id,
            event_type="admin_user_deleted",
            severity="critical",
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
            metadata={"actor_id": str(actor.user.id), "revoked_sessions": revoked},
        )
        await self._db.commit()

        if pending_knowledge_keys:
            from atlas.memory.service import MemoryService

            MemoryService.unlink_user_knowledge_files(
                doc_keys=pending_knowledge_keys,
                knowledge_dir=self._settings.knowledge_dir,
            )

    async def admin_list_roles(self) -> list[RoleSummaryResponse]:
        pairs = await RBACService.list_roles_with_permissions(self._db)
        return [
            RoleSummaryResponse(
                id=role.id,
                name=role.name,
                description=role.description,
                is_system=role.is_system,
                permissions=perms,
            )
            for role, perms in pairs
        ]

    async def admin_list_audit_logs(
        self,
        *,
        user_id: uuid.UUID | None = None,
        action: str | None = None,
        limit: int = 50,
        offset: int = 0,
    ) -> PaginatedAuditLogsResponse:
        stmt = sa.select(AuditLog)
        count_stmt = sa.select(sa.func.count(AuditLog.id))
        if user_id is not None:
            stmt = stmt.where(AuditLog.user_id == user_id)
            count_stmt = count_stmt.where(AuditLog.user_id == user_id)
        if action and action.strip():
            stmt = stmt.where(AuditLog.action == action.strip())
            count_stmt = count_stmt.where(AuditLog.action == action.strip())

        total = int(await self._db.scalar(count_stmt) or 0)
        rows = (
            await self._db.scalars(
                stmt.order_by(AuditLog.created_at.desc()).limit(limit).offset(offset)
            )
        ).all()
        return PaginatedAuditLogsResponse(
            items=[
                AuditLogResponse(
                    id=row.id,
                    user_id=row.user_id,
                    action=row.action,
                    resource_type=row.resource_type,
                    resource_id=row.resource_id,
                    ip_address=row.ip_address,
                    user_agent=row.user_agent,
                    status=row.status,
                    metadata=row.metadata_json,
                    created_at=row.created_at,
                )
                for row in rows
            ],
            total=total,
            limit=limit,
            offset=offset,
        )
