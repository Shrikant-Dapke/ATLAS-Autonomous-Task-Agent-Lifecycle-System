"""Complete M1 Authentication, Session, Recovery, and Google OAuth business logic."""

import asyncio
import hmac
import json
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Literal
from urllib.parse import urlparse

import sqlalchemy as sa
from redis.asyncio import Redis
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from atlas.audit.service import AuditService
from atlas.auth.models import (
    EmailVerificationToken,
    OAuthIdentity,
    PasswordResetToken,
    User,
    UserSession,
)
from atlas.auth.oauth_google import GoogleOAuthClientProtocol, GoogleUserInfo
from atlas.auth.schemas import (
    OAuthIdentityResponse,
    OAuthStartResponse,
    SessionInfoResponse,
    TokenPairResponse,
    UserProfileResponse,
)
from atlas.auth.security import (
    as_utc,
    create_access_token,
    generate_opaque_token,
    generate_pkce_pair,
    hash_password,
    hash_token,
    hmac_identifier,
    needs_password_rehash,
    normalize_email,
    validate_password_strength,
    verify_password,
)
from atlas.core.config import Settings
from atlas.core.errors import (
    AccountLockedError,
    AuthenticationError,
    AuthorizationError,
    ConflictError,
    NotFoundError,
    ServiceUnavailableError,
    ValidationError,
)
from atlas.core.logging import get_logger
from atlas.email.base import EmailMessage, EmailProvider
from atlas.email.templates import (
    build_password_reset_email,
    build_security_alert_email,
    build_verification_email,
)
from atlas.rbac.permissions import ROLE_RANK, RoleName
from atlas.rbac.service import RBACService
from atlas.users.events import SecurityEventRecorder
from atlas.users.models import UserCredential, UserPreference

logger = get_logger(__name__)


@dataclass(frozen=True)
class RequestMetadata:
    ip_address: str | None = None
    user_agent: str | None = None
    device_name: str | None = None


def _sort_roles(roles: list[str] | frozenset[str] | None) -> list[str]:
    if not roles:
        return []
    return sorted(
        set(roles),
        key=lambda r: ROLE_RANK.get(RoleName(r), 0) if r in RoleName._value2member_map_ else 0,
        reverse=True,
    )


def _safe_avatar_url(raw_url: str | None) -> str | None:
    if not raw_url:
        return None
    cleaned = raw_url.strip()
    if not cleaned or len(cleaned) > 512:
        return None
    parsed = urlparse(cleaned)
    if parsed.scheme.lower() not in ("http", "https") or not parsed.netloc:
        return None
    return cleaned


def user_to_profile(
    user: User, *, roles: list[str] | frozenset[str] | None = None
) -> UserProfileResponse:
    return UserProfileResponse(
        id=user.id,
        email=user.email,
        email_verified=user.email_verified,
        email_verified_at=user.email_verified_at,
        full_name=user.full_name,
        avatar_url=user.avatar_url,
        is_active=user.is_active,
        account_status=user.account_status,
        has_password=user.password_hash is not None,
        roles=_sort_roles(roles),
        created_at=user.created_at,
    )


class AuthService:
    """Orchestrates M1 authentication, session lifecycle, recovery, and Google OAuth.

    Global Lock Ordering Hierarchy (prevents AB-BA deadlocks across transactions):
      1. User row via FOR NO KEY UPDATE (`_lock_user`)
      2. PostgreSQL transaction-scoped family advisory lock (`_acquire_family_lock`)
      3. Child/leaf row via FOR UPDATE (`UserSession`, `PasswordResetToken`,
         `EmailVerificationToken`, `OAuthIdentity`)
    """

    OAUTH_STATE_PREFIX = "oauth:google:state:"

    def __init__(
        self,
        *,
        db: AsyncSession,
        redis: Redis | None,
        settings: Settings,
        email_provider: EmailProvider,
        google_client: GoogleOAuthClientProtocol,
        email_retry_attempts: int = 2,
        email_retry_delay_seconds: float = 0.05,
    ) -> None:
        self._db = db
        self._redis = redis
        self._settings = settings
        self._email = email_provider
        self._google = google_client
        self._email_retry_attempts = max(1, email_retry_attempts)
        self._email_retry_delay_seconds = max(0.0, email_retry_delay_seconds)

    async def _lock_user(self, user_id: uuid.UUID) -> User | None:
        """Acquire Level 1 User row lock (PostgreSQL FOR NO KEY UPDATE)."""
        return await self._db.scalar(
            sa.select(User)
            .where(User.id == user_id)
            .with_for_update(key_share=True)
            .execution_options(populate_existing=True)
        )

    async def _acquire_family_lock(self, family_id: uuid.UUID) -> None:
        """Acquire Level 2 PostgreSQL transaction-scoped advisory lock for a session family."""
        bind = self._db.get_bind()
        if bind is not None and bind.dialect.name == "postgresql":
            await self._db.execute(
                sa.text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"),
                {"key": f"refresh_family:{family_id}"},
            )

    async def _send_email_best_effort(self, message: EmailMessage, *, context: str) -> bool:
        """Send email with bounded retries without allowing delivery errors to mask auth state."""
        hmac_key = self._settings.get_effective_rate_limit_hmac_key()
        recipient_id = hmac_identifier(str(message.to), hmac_key)
        for attempt in range(1, self._email_retry_attempts + 1):
            try:
                await self._email.send_email(message)
                return True
            except Exception as exc:
                retryable = bool(getattr(exc, "retryable", True))
                if retryable and attempt < self._email_retry_attempts:
                    logger.warning(
                        "email_delivery_retrying",
                        context=context,
                        attempt=attempt,
                        max_attempts=self._email_retry_attempts,
                        recipient_id=recipient_id,
                        error=str(exc),
                    )
                    if self._email_retry_delay_seconds > 0:
                        await asyncio.sleep(self._email_retry_delay_seconds)
                else:
                    logger.error(
                        "email_delivery_failed",
                        context=context,
                        attempt=attempt,
                        attempts=self._email_retry_attempts,
                        retryable=retryable,
                        recipient_id=recipient_id,
                        error=str(exc),
                    )
                    if not retryable:
                        break
        return False

    async def _upsert_password_credential(
        self, user_id: uuid.UUID, updated_at: datetime | None
    ) -> None:
        cred = await self._db.scalar(
            sa.select(UserCredential).where(UserCredential.user_id == user_id)
        )
        if cred is None:
            self._db.add(
                UserCredential(
                    user_id=user_id,
                    password_algorithm="argon2id",
                    password_updated_at=updated_at,
                    must_change_password=False,
                )
            )
        else:
            cred.password_algorithm = "argon2id"
            cred.password_updated_at = updated_at
            cred.must_change_password = False

    async def _issue_session_and_tokens(
        self,
        *,
        user: User,
        auth_method: str,
        meta: RequestMetadata,
        family_id: uuid.UUID | None = None,
        roles: list[str] | frozenset[str] | None = None,
    ) -> tuple[UserSession, TokenPairResponse]:
        now = datetime.now(UTC)
        raw_refresh = generate_opaque_token(32)
        refresh_hash = hash_token(raw_refresh)

        session_row = UserSession(
            user_id=user.id,
            family_id=family_id or uuid.uuid4(),
            refresh_token_hash=refresh_hash,
            device_name=meta.device_name,
            user_agent=meta.user_agent,
            ip_address=meta.ip_address,
            auth_method=auth_method,
            last_used_at=now,
            expires_at=now + timedelta(days=self._settings.refresh_token_expire_days),
        )
        self._db.add(session_row)
        await self._db.flush()

        resolved_roles = roles
        if resolved_roles is None:
            resolved_roles, _ = await RBACService.get_user_roles_and_permissions(self._db, user.id)

        access_token, expires_in = create_access_token(user.id, session_row.id, self._settings)
        return session_row, TokenPairResponse(
            access_token=access_token,
            refresh_token=raw_refresh,
            expires_in=expires_in,
            session_id=session_row.id,
            user=user_to_profile(user, roles=resolved_roles),
        )

    async def _revoke_all_user_sessions(
        self, user_id: uuid.UUID, reason: str, exclude_session_id: uuid.UUID | None = None
    ) -> int:
        now = datetime.now(UTC)
        stmt = (
            sa.update(UserSession)
            .where(UserSession.user_id == user_id, UserSession.revoked_at.is_(None))
        )
        if exclude_session_id is not None:
            stmt = stmt.where(UserSession.id != exclude_session_id)
        stmt = stmt.values(revoked_at=now, revoke_reason=reason)
        result = await self._db.execute(stmt)
        return int(result.rowcount or 0)

    async def register(
        self,
        *,
        email: str,
        password: str,
        full_name: str | None,
        meta: RequestMetadata,
        auth_method: Literal["password", "desktop_password"] = "password",
    ) -> TokenPairResponse:
        norm_email = normalize_email(email)
        validate_password_strength(password)

        existing = await self._db.scalar(sa.select(User).where(User.email == norm_email))
        if existing is not None:
            raise ConflictError(
                message="An account with this email already exists.",
                code="EMAIL_ALREADY_REGISTERED",
            )

        user = User(
            email=norm_email,
            email_verified=False,
            password_hash=hash_password(password),
            full_name=full_name.strip() if full_name else None,
        )
        raw_verify_token = generate_opaque_token(32)
        now = datetime.now(UTC)
        try:
            self._db.add(user)
            await self._db.flush()

            assigned_roles = await RBACService.assign_default_user_role(self._db, user.id)
            self._db.add(
                UserCredential(
                    user_id=user.id,
                    password_algorithm="argon2id",
                    password_updated_at=now,
                )
            )
            self._db.add(UserPreference(user_id=user.id))

            verify_row = EmailVerificationToken(
                user_id=user.id,
                email=norm_email,
                token_hash=hash_token(raw_verify_token),
                expires_at=now
                + timedelta(hours=self._settings.email_verification_token_expire_hours),
            )
            self._db.add(verify_row)

            session_row, token_pair = await self._issue_session_and_tokens(
                user=user, auth_method=auth_method, meta=meta, roles=assigned_roles
            )
            await AuditService.record(
                self._db,
                "auth.register",
                user_id=user.id,
                resource_type="user_session",
                resource_id=session_row.id,
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
                metadata={"auth_method": auth_method},
            )
            await SecurityEventRecorder.record(
                self._db,
                user_id=user.id,
                event_type="register",
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
                metadata={"auth_method": auth_method},
            )
            await self._db.commit()
        except IntegrityError as exc:
            await self._db.rollback()
            raise ConflictError(
                message="An account with this email already exists.",
                code="EMAIL_ALREADY_REGISTERED",
            ) from exc

        await self._send_email_best_effort(
            build_verification_email(user.email, raw_verify_token, self._settings.frontend_url),
            context="auth.register.verification",
        )
        return token_pair

    async def login(
        self,
        *,
        email: str,
        password: str,
        meta: RequestMetadata,
        auth_method: Literal["password", "desktop_password"] = "password",
    ) -> TokenPairResponse:
        norm_email = normalize_email(email)
        now = datetime.now(UTC)

        user = await self._db.scalar(
            sa.select(User)
            .where(User.email == norm_email)
            .with_for_update(key_share=True)
            .execution_options(populate_existing=True)
        )
        if user is None:
            verify_password(password, None)
            await AuditService.record(
                self._db,
                "auth.login_failed",
                status="failure",
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
                metadata={"reason": "unknown_account"},
            )
            await self._db.commit()
            raise AuthenticationError(
                message="Invalid email or password.", code="INVALID_CREDENTIALS"
            )

        # Check lockout first before verifying password
        locked_until = as_utc(user.locked_until)
        if locked_until is not None and locked_until > now:
            await AuditService.record(
                self._db,
                "auth.login_blocked_locked",
                user_id=user.id,
                status="failure",
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
            )
            await self._db.commit()
            raise AccountLockedError(
                details={"locked_until": locked_until.isoformat()},
            )

        if not verify_password(password, user.password_hash):
            if user.is_active and user.account_status == "active":
                user.failed_login_attempts += 1
                if user.failed_login_attempts >= self._settings.auth_max_failed_login_attempts:
                    user.locked_until = now + timedelta(
                        minutes=self._settings.auth_lockout_minutes
                    )
                    await AuditService.record(
                        self._db,
                        "auth.account_locked",
                        user_id=user.id,
                        status="failure",
                        ip_address=meta.ip_address,
                        user_agent=meta.user_agent,
                        metadata={"failed_attempts": user.failed_login_attempts},
                    )
                    await SecurityEventRecorder.record(
                        self._db,
                        user_id=user.id,
                        event_type="account_locked",
                        severity="warning",
                        ip_address=meta.ip_address,
                        user_agent=meta.user_agent,
                        metadata={"failed_attempts": user.failed_login_attempts},
                    )
                else:
                    await AuditService.record(
                        self._db,
                        "auth.login_failed",
                        user_id=user.id,
                        status="failure",
                        ip_address=meta.ip_address,
                        user_agent=meta.user_agent,
                    )
                    await SecurityEventRecorder.record(
                        self._db,
                        user_id=user.id,
                        event_type="login_failed",
                        severity="warning",
                        ip_address=meta.ip_address,
                        user_agent=meta.user_agent,
                    )
            else:
                await AuditService.record(
                    self._db,
                    "auth.login_failed",
                    user_id=user.id,
                    status="failure",
                    ip_address=meta.ip_address,
                    user_agent=meta.user_agent,
                    metadata={"reason": "inactive_account"},
                )
            await self._db.commit()
            raise AuthenticationError(
                message="Invalid email or password.", code="INVALID_CREDENTIALS"
            )

        if user.account_status == "deleted":
            await AuditService.record(
                self._db,
                "auth.login_failed",
                status="failure",
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
                metadata={"reason": "deleted_account"},
            )
            await self._db.commit()
            raise AuthenticationError(
                message="Invalid email or password.", code="INVALID_CREDENTIALS"
            )

        if not user.is_active or user.account_status != "active":
            await AuditService.record(
                self._db,
                "auth.login_blocked_disabled",
                user_id=user.id,
                status="failure",
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
                metadata={"account_status": user.account_status},
            )
            await self._db.commit()
            raise AuthorizationError(
                message="Account is disabled.", code="ACCOUNT_DISABLED"
            )

        user.failed_login_attempts = 0
        user.locked_until = None
        if user.password_hash and needs_password_rehash(user.password_hash):
            user.password_hash = hash_password(password)

        session_row, token_pair = await self._issue_session_and_tokens(
            user=user, auth_method=auth_method, meta=meta
        )
        await AuditService.record(
            self._db,
            "auth.login",
            user_id=user.id,
            resource_type="user_session",
            resource_id=session_row.id,
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
            metadata={"auth_method": auth_method},
        )
        await SecurityEventRecorder.record(
            self._db,
            user_id=user.id,
            event_type="login_success",
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
            metadata={"auth_method": auth_method},
        )
        await self._db.commit()
        return token_pair

    async def refresh(
        self,
        *,
        raw_refresh_token: str,
        meta: RequestMetadata,
        expected_channel: Literal["web", "desktop"] = "web",
    ) -> TokenPairResponse:
        now = datetime.now(UTC)
        token_digest = hash_token(raw_refresh_token)
        lookup_row = (
            await self._db.execute(
                sa.select(
                    UserSession.id,
                    UserSession.user_id,
                    UserSession.family_id,
                    UserSession.auth_method,
                ).where(UserSession.refresh_token_hash == token_digest)
            )
        ).first()
        if lookup_row is None:
            raise AuthenticationError(
                message="Invalid refresh token.", code="INVALID_REFRESH_TOKEN"
            )

        lookup_id, lookup_user_id, lookup_family_id, lookup_auth_method = lookup_row
        is_desktop_session = lookup_auth_method.startswith("desktop_")
        if (expected_channel == "desktop") != is_desktop_session:
            raise AuthenticationError(
                message="Refresh token is not valid for this client channel.",
                code="INVALID_REFRESH_TOKEN",
            )

        # Global lock order: Level 1 User FOR NO KEY UPDATE -> Level 2 PG family advisory lock
        # -> Level 3 UserSession FOR UPDATE.
        user = await self._lock_user(lookup_user_id)
        if user is None or not user.is_active or user.account_status != "active":
            raise AuthenticationError(message="Account unavailable.", code="INVALID_REFRESH_TOKEN")

        await self._acquire_family_lock(lookup_family_id)

        session_row = await self._db.scalar(
            sa.select(UserSession)
            .where(UserSession.id == lookup_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if session_row is None:
            raise AuthenticationError(
                message="Invalid refresh token.", code="INVALID_REFRESH_TOKEN"
            )

        if session_row.revoked_at is not None:
            await self._db.execute(
                sa.update(UserSession)
                .where(
                    UserSession.family_id == session_row.family_id,
                    UserSession.revoked_at.is_(None),
                )
                .values(revoked_at=now, revoke_reason="refresh_token_reuse_detected")
            )
            await AuditService.record(
                self._db,
                "auth.refresh_token_reuse",
                user_id=user.id,
                resource_type="user_session",
                resource_id=session_row.id,
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
                status="failure",
                metadata={"family_id": str(session_row.family_id)},
            )
            await SecurityEventRecorder.record(
                self._db,
                user_id=user.id,
                event_type="refresh_token_reuse",
                severity="critical",
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
                metadata={"family_id": str(session_row.family_id)},
            )
            await self._db.commit()
            await self._send_email_best_effort(
                build_security_alert_email(
                    user.email,
                    "Refresh token reuse was detected on your account. "
                    "All sessions in that login family were revoked.",
                ),
                context="auth.refresh_token_reuse_alert",
            )
            raise AuthenticationError(
                message="Refresh token reuse detected. Please sign in again.",
                code="TOKEN_REUSE_DETECTED",
            )

        expires_at = as_utc(session_row.expires_at)
        if expires_at is None or expires_at <= now:
            session_row.revoked_at = now
            session_row.revoke_reason = "expired"
            await self._db.commit()
            raise AuthenticationError(
                message="Refresh token expired.", code="REFRESH_TOKEN_EXPIRED"
            )

        new_session, token_pair = await self._issue_session_and_tokens(
            user=user,
            auth_method=session_row.auth_method,
            meta=meta,
            family_id=session_row.family_id,
        )
        session_row.revoked_at = now
        session_row.revoke_reason = "rotated"
        session_row.last_used_at = now
        session_row.replaced_by_session_id = new_session.id

        await AuditService.record(
            self._db,
            "auth.refresh",
            user_id=user.id,
            resource_type="user_session",
            resource_id=new_session.id,
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
        )
        await self._db.commit()
        return token_pair

    async def logout(
        self, *, user_id: uuid.UUID, session_id: uuid.UUID, meta: RequestMetadata
    ) -> None:
        now = datetime.now(UTC)
        session_row = await self._db.scalar(
            sa.select(UserSession)
            .where(UserSession.id == session_id, UserSession.user_id == user_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if session_row is not None and session_row.revoked_at is None:
            session_row.revoked_at = now
            session_row.revoke_reason = "logout"

        await AuditService.record(
            self._db,
            "auth.logout",
            user_id=user_id,
            resource_type="user_session",
            resource_id=session_id,
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
        )
        await SecurityEventRecorder.record(
            self._db,
            user_id=user_id,
            event_type="logout",
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
            metadata={"session_id": str(session_id)},
        )
        await self._db.commit()

    async def logout_all(self, *, user_id: uuid.UUID, meta: RequestMetadata) -> int:
        await self._lock_user(user_id)
        revoked_count = await self._revoke_all_user_sessions(user_id, "logout_all")
        await AuditService.record(
            self._db,
            "auth.logout_all",
            user_id=user_id,
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
            metadata={"revoked_sessions": revoked_count},
        )
        await SecurityEventRecorder.record(
            self._db,
            user_id=user_id,
            event_type="logout_all",
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
            metadata={"revoked_sessions": revoked_count},
        )
        await self._db.commit()
        return revoked_count

    async def list_sessions(
        self, *, user_id: uuid.UUID, current_session_id: uuid.UUID
    ) -> list[SessionInfoResponse]:
        rows = (
            await self._db.scalars(
                sa.select(UserSession)
                .where(UserSession.user_id == user_id)
                .order_by(UserSession.created_at.desc())
            )
        ).all()
        return [
            SessionInfoResponse(
                id=row.id,
                device_name=row.device_name,
                user_agent=row.user_agent,
                ip_address=row.ip_address,
                auth_method=row.auth_method,
                created_at=row.created_at,
                last_used_at=row.last_used_at,
                expires_at=row.expires_at,
                revoked_at=row.revoked_at,
                revoke_reason=row.revoke_reason,
                is_current=row.id == current_session_id,
            )
            for row in rows
        ]

    async def revoke_session(
        self, *, user_id: uuid.UUID, target_session_id: uuid.UUID, meta: RequestMetadata
    ) -> None:
        session_row = await self._db.scalar(
            sa.select(UserSession)
            .where(UserSession.id == target_session_id, UserSession.user_id == user_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if session_row is None:
            raise NotFoundError(message="Session not found.", code="SESSION_NOT_FOUND")

        if session_row.revoked_at is None:
            session_row.revoked_at = datetime.now(UTC)
            session_row.revoke_reason = "revoked_by_user"

        await AuditService.record(
            self._db,
            "auth.session_revoked",
            user_id=user_id,
            resource_type="user_session",
            resource_id=target_session_id,
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
        )
        await SecurityEventRecorder.record(
            self._db,
            user_id=user_id,
            event_type="session_revoked",
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
            metadata={"session_id": str(target_session_id)},
        )
        await self._db.commit()

    async def verify_email(self, *, raw_token: str, meta: RequestMetadata) -> UserProfileResponse:
        now = datetime.now(UTC)
        digest = hash_token(raw_token)
        lookup = (
            await self._db.execute(
                sa.select(EmailVerificationToken.id, EmailVerificationToken.user_id).where(
                    EmailVerificationToken.token_hash == digest
                )
            )
        ).first()
        if lookup is None:
            raise AuthenticationError(
                message="Invalid or already used verification token.",
                code="INVALID_VERIFICATION_TOKEN",
            )

        lookup_id, lookup_user_id = lookup
        # Global lock order: Level 1 User FOR NO KEY UPDATE -> Level 3 VerificationToken FOR UPDATE
        user = await self._lock_user(lookup_user_id)
        if user is None:
            raise NotFoundError(message="User not found.", code="USER_NOT_FOUND")
        if not user.is_active or user.account_status != "active":
            raise AuthorizationError(message="Account is disabled.", code="ACCOUNT_DISABLED")

        token_row = await self._db.scalar(
            sa.select(EmailVerificationToken)
            .where(EmailVerificationToken.id == lookup_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if (
            token_row is None
            or token_row.used_at is not None
            or normalize_email(token_row.email) != user.email
        ):
            raise AuthenticationError(
                message="Invalid or already used verification token.",
                code="INVALID_VERIFICATION_TOKEN",
            )

        expires_at = as_utc(token_row.expires_at)
        if expires_at is None or expires_at <= now:
            raise AuthenticationError(
                message="Verification token has expired.",
                code="VERIFICATION_TOKEN_EXPIRED",
            )

        token_row.used_at = now
        user.email_verified = True
        user.email_verified_at = now

        await AuditService.record(
            self._db,
            "auth.email_verified",
            user_id=user.id,
            resource_type="email_verification_token",
            resource_id=token_row.id,
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
        )
        await SecurityEventRecorder.record(
            self._db,
            user_id=user.id,
            event_type="email_verified",
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
        )
        roles, _ = await RBACService.get_user_roles_and_permissions(self._db, user.id)
        await self._db.commit()
        return user_to_profile(user, roles=roles)

    async def resend_verification(self, *, email: str, meta: RequestMetadata) -> None:
        norm_email = normalize_email(email)
        user_id = await self._db.scalar(sa.select(User.id).where(User.email == norm_email))
        if user_id is None:
            return
        user = await self._lock_user(user_id)
        if (
            user is None
            or not user.is_active
            or user.account_status != "active"
            or user.email_verified
        ):
            return

        now = datetime.now(UTC)
        await self._db.execute(
            sa.update(EmailVerificationToken)
            .where(
                EmailVerificationToken.user_id == user.id,
                EmailVerificationToken.used_at.is_(None),
            )
            .values(used_at=now)
        )

        raw_token = generate_opaque_token(32)
        token_row = EmailVerificationToken(
            user_id=user.id,
            email=user.email,
            token_hash=hash_token(raw_token),
            expires_at=now
            + timedelta(hours=self._settings.email_verification_token_expire_hours),
        )
        self._db.add(token_row)
        await AuditService.record(
            self._db,
            "auth.verification_resent",
            user_id=user.id,
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
        )
        await self._db.commit()

        await self._send_email_best_effort(
            build_verification_email(user.email, raw_token, self._settings.frontend_url),
            context="auth.resend_verification",
        )

    async def forgot_password(self, *, email: str, meta: RequestMetadata) -> None:
        norm_email = normalize_email(email)
        user_id = await self._db.scalar(sa.select(User.id).where(User.email == norm_email))
        if user_id is None:
            return
        user = await self._lock_user(user_id)
        if user is None or not user.is_active or user.account_status != "active":
            return

        now = datetime.now(UTC)
        await self._db.execute(
            sa.update(PasswordResetToken)
            .where(
                PasswordResetToken.user_id == user.id,
                PasswordResetToken.used_at.is_(None),
            )
            .values(used_at=now)
        )

        raw_token = generate_opaque_token(32)
        reset_row = PasswordResetToken(
            user_id=user.id,
            token_hash=hash_token(raw_token),
            expires_at=now + timedelta(minutes=self._settings.password_reset_token_expire_minutes),
            requested_ip=meta.ip_address,
        )
        self._db.add(reset_row)
        await AuditService.record(
            self._db,
            "auth.password_reset_requested",
            user_id=user.id,
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
        )
        await self._db.commit()

        await self._send_email_best_effort(
            build_password_reset_email(user.email, raw_token, self._settings.frontend_url),
            context="auth.forgot_password",
        )

    async def reset_password(
        self, *, raw_token: str, new_password: str, meta: RequestMetadata
    ) -> None:
        validate_password_strength(new_password)
        now = datetime.now(UTC)
        digest = hash_token(raw_token)

        lookup = (
            await self._db.execute(
                sa.select(PasswordResetToken.id, PasswordResetToken.user_id).where(
                    PasswordResetToken.token_hash == digest
                )
            )
        ).first()
        if lookup is None:
            raise AuthenticationError(
                message="Invalid or already used password reset token.",
                code="INVALID_RESET_TOKEN",
            )

        lookup_id, lookup_user_id = lookup
        # Global lock order: Level 1 User FOR NO KEY UPDATE (coordinates with refresh/change_pw)
        # -> Level 3 PasswordResetToken FOR UPDATE.
        user = await self._lock_user(lookup_user_id)
        if user is None or not user.is_active or user.account_status != "active":
            raise NotFoundError(message="Account not available.", code="USER_NOT_FOUND")

        reset_row = await self._db.scalar(
            sa.select(PasswordResetToken)
            .where(PasswordResetToken.id == lookup_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if reset_row is None or reset_row.used_at is not None:
            raise AuthenticationError(
                message="Invalid or already used password reset token.",
                code="INVALID_RESET_TOKEN",
            )

        expires_at = as_utc(reset_row.expires_at)
        if expires_at is None or expires_at <= now:
            raise AuthenticationError(
                message="Password reset token has expired.",
                code="RESET_TOKEN_EXPIRED",
            )

        reset_row.used_at = now
        user.password_hash = hash_password(new_password)
        user.failed_login_attempts = 0
        user.locked_until = None
        await self._upsert_password_credential(user.id, now)
        revoked = await self._revoke_all_user_sessions(user.id, "password_reset")

        await AuditService.record(
            self._db,
            "auth.password_reset_completed",
            user_id=user.id,
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
            metadata={"revoked_sessions": revoked},
        )
        await SecurityEventRecorder.record(
            self._db,
            user_id=user.id,
            event_type="password_reset",
            severity="warning",
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
            metadata={"revoked_sessions": revoked},
        )
        await self._db.commit()

        await self._send_email_best_effort(
            build_security_alert_email(
                user.email,
                "Your ATLAS account password was reset and all active sessions were signed out.",
            ),
            context="auth.password_reset_alert",
        )

    async def change_password(
        self,
        *,
        user: User,
        current_session_id: uuid.UUID,
        current_password: str | None,
        new_password: str,
        meta: RequestMetadata,
    ) -> None:
        validate_password_strength(new_password)

        # Global lock order: Level 1 User FOR NO KEY UPDATE -> Level 3 UserSession FOR UPDATE
        locked_user = await self._lock_user(user.id)
        if (
            locked_user is None
            or not locked_user.is_active
            or locked_user.account_status != "active"
        ):
            raise AuthenticationError(message="Account unavailable.", code="INVALID_TOKEN")

        current_session = await self._db.scalar(
            sa.select(UserSession)
            .where(
                UserSession.id == current_session_id,
                UserSession.user_id == locked_user.id,
            )
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if current_session is None or current_session.revoked_at is not None:
            raise AuthenticationError(
                message="Session is revoked or invalid.",
                code="SESSION_REVOKED",
            )

        if locked_user.password_hash is not None:
            if not current_password or not verify_password(
                current_password, locked_user.password_hash
            ):
                raise AuthenticationError(
                    message="Current password is incorrect.",
                    code="INVALID_CURRENT_PASSWORD",
                )
            if verify_password(new_password, locked_user.password_hash):
                raise ValidationError(
                    message="New password must differ from current password.",
                    code="PASSWORD_UNCHANGED",
                )

        now = datetime.now(UTC)
        locked_user.password_hash = hash_password(new_password)
        await self._upsert_password_credential(locked_user.id, now)
        revoked = await self._revoke_all_user_sessions(
            locked_user.id, "password_changed", exclude_session_id=current_session_id
        )

        await AuditService.record(
            self._db,
            "auth.password_changed",
            user_id=locked_user.id,
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
            metadata={"revoked_other_sessions": revoked},
        )
        await SecurityEventRecorder.record(
            self._db,
            user_id=locked_user.id,
            event_type="password_changed",
            severity="warning",
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
            metadata={"revoked_other_sessions": revoked},
        )
        await self._db.commit()

        await self._send_email_best_effort(
            build_security_alert_email(
                locked_user.email,
                "Your ATLAS password was changed. Other active sessions were signed out.",
            ),
            context="auth.password_changed_alert",
        )

    async def oauth_google_start(
        self,
        *,
        link_user_id: uuid.UUID | None = None,
        link_session_id: uuid.UUID | None = None,
    ) -> tuple[OAuthStartResponse, str]:
        if self._redis is None:
            raise ServiceUnavailableError(
                message="Redis is required for OAuth state management.",
                code="REDIS_UNAVAILABLE",
            )

        state = generate_opaque_token(24)
        nonce = generate_opaque_token(24)
        browser_binding = generate_opaque_token(24)
        code_verifier, code_challenge = generate_pkce_pair()

        payload = json.dumps(
            {
                "code_verifier": code_verifier,
                "nonce": nonce,
                "binding_hash": hash_token(browser_binding),
                "link_user_id": str(link_user_id) if link_user_id else None,
                "link_session_id": str(link_session_id) if link_session_id else None,
            }
        )
        await self._redis.set(
            f"{self.OAUTH_STATE_PREFIX}{state}",
            payload,
            ex=self._settings.oauth_state_ttl_seconds,
        )

        auth_url = self._google.build_authorization_url(
            state=state,
            code_challenge=code_challenge,
            nonce=nonce,
        )
        return OAuthStartResponse(authorization_url=auth_url, state=state), browser_binding

    async def oauth_google_callback(
        self,
        *,
        code: str,
        state: str,
        browser_binding_token: str | None,
        meta: RequestMetadata,
    ) -> TokenPairResponse:
        if self._redis is None:
            raise ServiceUnavailableError(
                message="Redis is required for OAuth state validation.",
                code="REDIS_UNAVAILABLE",
            )

        state_key = f"{self.OAUTH_STATE_PREFIX}{state}"
        raw_state = await self._redis.getdel(state_key)
        if not raw_state:
            raise AuthenticationError(
                message="Invalid or expired OAuth state.", code="INVALID_OAUTH_STATE"
            )

        state_data = json.loads(raw_state)
        expected_binding_hash = str(state_data.get("binding_hash", ""))
        if not browser_binding_token:
            raise AuthenticationError(
                message="Missing browser OAuth state cookie.",
                code="OAUTH_STATE_COOKIE_MISSING",
            )
        if not expected_binding_hash or not hmac.compare_digest(
            hash_token(browser_binding_token), expected_binding_hash
        ):
            raise AuthenticationError(
                message="OAuth state does not match originating browser session.",
                code="OAUTH_STATE_BINDING_MISMATCH",
            )

        code_verifier = str(state_data["code_verifier"])
        expected_nonce = str(state_data["nonce"])
        link_user_id_raw = state_data.get("link_user_id")
        link_user_id = uuid.UUID(link_user_id_raw) if link_user_id_raw else None
        link_session_id_raw = state_data.get("link_session_id")
        link_session_id = uuid.UUID(link_session_id_raw) if link_session_id_raw else None

        google_user: GoogleUserInfo = await self._google.exchange_code_and_verify(
            code=code,
            code_verifier=code_verifier,
            expected_nonce=expected_nonce,
        )
        norm_email = normalize_email(str(google_user.email))

        existing_identity_lookup = (
            await self._db.execute(
                sa.select(OAuthIdentity.id, OAuthIdentity.user_id).where(
                    OAuthIdentity.provider == "google",
                    OAuthIdentity.provider_user_id == google_user.sub,
                )
            )
        ).first()

        if link_user_id is not None:
            newly_linked = False
            try:
                user = await self._lock_user(link_user_id)
                if user is None or not user.is_active or user.account_status != "active":
                    raise NotFoundError(message="Target user not found.", code="USER_NOT_FOUND")
                if link_session_id is not None:
                    link_session = await self._db.scalar(
                        sa.select(UserSession)
                        .where(
                            UserSession.id == link_session_id,
                            UserSession.user_id == user.id,
                        )
                        .with_for_update()
                        .execution_options(populate_existing=True)
                    )
                    if link_session is None or link_session.revoked_at is not None:
                        raise AuthenticationError(
                            message="Originating link session is no longer active.",
                            code="SESSION_REVOKED",
                        )
                    link_expires_at = as_utc(link_session.expires_at)
                    if link_expires_at is None or link_expires_at <= datetime.now(UTC):
                        raise AuthenticationError(
                            message="Originating link session has expired.",
                            code="SESSION_EXPIRED",
                        )

                existing_identity = await self._db.scalar(
                    sa.select(OAuthIdentity)
                    .where(
                        OAuthIdentity.provider == "google",
                        OAuthIdentity.provider_user_id == google_user.sub,
                    )
                    .execution_options(populate_existing=True)
                )
                if existing_identity is not None and existing_identity.user_id != user.id:
                    raise ConflictError(
                        message="This Google account is already linked to another user.",
                        code="OAUTH_IDENTITY_CONFLICT",
                    )
                if existing_identity is None:
                    newly_linked = True
                    self._db.add(
                        OAuthIdentity(
                            user_id=user.id,
                            provider="google",
                            provider_user_id=google_user.sub,
                            email=norm_email,
                            email_verified=google_user.email_verified,
                            profile_json=google_user.model_dump(mode="json"),
                        )
                    )
                    await AuditService.record(
                        self._db,
                        "auth.oauth_linked",
                        user_id=user.id,
                        ip_address=meta.ip_address,
                        user_agent=meta.user_agent,
                        metadata={"provider": "google"},
                    )
                    await SecurityEventRecorder.record(
                        self._db,
                        user_id=user.id,
                        event_type="oauth_linked",
                        ip_address=meta.ip_address,
                        user_agent=meta.user_agent,
                        metadata={"provider": "google"},
                    )
                session_row, token_pair = await self._issue_session_and_tokens(
                    user=user, auth_method="google", meta=meta
                )
                await self._db.commit()
            except IntegrityError as exc:
                await self._db.rollback()
                raise ConflictError(
                    message="Concurrent OAuth linking conflict; please retry.",
                    code="OAUTH_CONCURRENT_CONFLICT",
                ) from exc
            if newly_linked:
                await self._send_email_best_effort(
                    build_security_alert_email(
                        user.email,
                        f"A Google account ({norm_email}) was linked to your ATLAS profile.",
                    ),
                    context="auth.oauth_linked_alert",
                )
            return token_pair

        if existing_identity_lookup is not None:
            existing_identity_id, existing_identity_user_id = existing_identity_lookup
            # Global lock order: Level 1 User FOR NO KEY UPDATE -> Level 3 OAuthIdentity FOR UPDATE
            user = await self._lock_user(existing_identity_user_id)
            if user is None or not user.is_active or user.account_status != "active":
                raise AuthorizationError(message="Account unavailable.", code="ACCOUNT_DISABLED")

            locked_identity = await self._db.scalar(
                sa.select(OAuthIdentity)
                .where(OAuthIdentity.id == existing_identity_id)
                .with_for_update()
                .execution_options(populate_existing=True)
            )
            if locked_identity is None:
                raise ConflictError(
                    message="Concurrent OAuth sign-in conflict; please retry.",
                    code="OAUTH_CONCURRENT_CONFLICT",
                )

            locked_identity.email = norm_email
            locked_identity.email_verified = google_user.email_verified
            locked_identity.profile_json = google_user.model_dump(mode="json")

            session_row, token_pair = await self._issue_session_and_tokens(
                user=user, auth_method="google", meta=meta
            )
            await AuditService.record(
                self._db,
                "auth.oauth_login",
                user_id=user.id,
                resource_type="user_session",
                resource_id=session_row.id,
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
                metadata={"provider": "google"},
            )
            await SecurityEventRecorder.record(
                self._db,
                user_id=user.id,
                event_type="login_success",
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
                metadata={"auth_method": "google"},
            )
            await self._db.commit()
            return token_pair

        if not google_user.email_verified:
            raise AuthorizationError(
                message="Google account email must be verified to sign in.",
                code="OAUTH_EMAIL_UNVERIFIED",
            )

        existing_user = await self._db.scalar(sa.select(User).where(User.email == norm_email))
        if existing_user is not None:
            if not existing_user.email_verified:
                await AuditService.record(
                    self._db,
                    "auth.oauth_link_blocked",
                    user_id=existing_user.id,
                    status="failure",
                    ip_address=meta.ip_address,
                    user_agent=meta.user_agent,
                    metadata={"provider": "google", "reason": "local_email_unverified"},
                )
                await self._db.commit()
                raise ConflictError(
                    message=(
                        "An unverified account with this email already exists. "
                        "Verify your email and sign in with password before linking Google."
                    ),
                    code="OAUTH_ACCOUNT_LINK_REQUIRED",
                )

            try:
                locked_existing = await self._lock_user(existing_user.id)
                if (
                    locked_existing is None
                    or not locked_existing.is_active
                    or locked_existing.account_status != "active"
                ):
                    raise AuthorizationError(
                        message="Account is disabled.", code="ACCOUNT_DISABLED"
                    )
                if not locked_existing.email_verified:
                    raise ConflictError(
                        message=(
                            "An unverified account with this email already exists. "
                            "Verify your email and sign in with password before linking Google."
                        ),
                        code="OAUTH_ACCOUNT_LINK_REQUIRED",
                    )

                self._db.add(
                    OAuthIdentity(
                        user_id=locked_existing.id,
                        provider="google",
                        provider_user_id=google_user.sub,
                        email=norm_email,
                        email_verified=True,
                        profile_json=google_user.model_dump(mode="json"),
                    )
                )
                if not locked_existing.full_name and google_user.name:
                    locked_existing.full_name = google_user.name
                safe_picture = _safe_avatar_url(google_user.picture)
                if not locked_existing.avatar_url and safe_picture:
                    locked_existing.avatar_url = safe_picture

                session_row, token_pair = await self._issue_session_and_tokens(
                    user=locked_existing, auth_method="google", meta=meta
                )
                await AuditService.record(
                    self._db,
                    "auth.oauth_linked",
                    user_id=locked_existing.id,
                    resource_type="user_session",
                    resource_id=session_row.id,
                    ip_address=meta.ip_address,
                    user_agent=meta.user_agent,
                    metadata={"provider": "google", "auto_linked_verified": True},
                )
                await SecurityEventRecorder.record(
                    self._db,
                    user_id=locked_existing.id,
                    event_type="oauth_linked",
                    ip_address=meta.ip_address,
                    user_agent=meta.user_agent,
                    metadata={"provider": "google", "auto_linked_verified": True},
                )
                await self._db.commit()
            except IntegrityError as exc:
                await self._db.rollback()
                raise ConflictError(
                    message="Concurrent OAuth linking conflict; please retry.",
                    code="OAUTH_CONCURRENT_CONFLICT",
                ) from exc
            return token_pair

        try:
            new_user = User(
                email=norm_email,
                email_verified=True,
                email_verified_at=datetime.now(UTC),
                password_hash=None,
                full_name=google_user.name,
                avatar_url=_safe_avatar_url(google_user.picture),
            )
            self._db.add(new_user)
            await self._db.flush()

            assigned_roles = await RBACService.assign_default_user_role(self._db, new_user.id)
            self._db.add(
                UserCredential(
                    user_id=new_user.id,
                    password_algorithm="argon2id",
                    password_updated_at=None,
                )
            )
            self._db.add(UserPreference(user_id=new_user.id))

            self._db.add(
                OAuthIdentity(
                    user_id=new_user.id,
                    provider="google",
                    provider_user_id=google_user.sub,
                    email=norm_email,
                    email_verified=True,
                    profile_json=google_user.model_dump(mode="json"),
                )
            )
            session_row, token_pair = await self._issue_session_and_tokens(
                user=new_user, auth_method="google", meta=meta, roles=assigned_roles
            )
            await AuditService.record(
                self._db,
                "auth.oauth_register",
                user_id=new_user.id,
                resource_type="user_session",
                resource_id=session_row.id,
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
                metadata={"provider": "google"},
            )
            await SecurityEventRecorder.record(
                self._db,
                user_id=new_user.id,
                event_type="register",
                ip_address=meta.ip_address,
                user_agent=meta.user_agent,
                metadata={"auth_method": "google"},
            )
            await self._db.commit()
        except IntegrityError as exc:
            await self._db.rollback()
            raise ConflictError(
                message="Concurrent OAuth sign-in conflict; please retry.",
                code="OAUTH_CONCURRENT_CONFLICT",
            ) from exc
        return token_pair

    async def list_oauth_identities(self, *, user_id: uuid.UUID) -> list[OAuthIdentityResponse]:
        rows = (
            await self._db.scalars(
                sa.select(OAuthIdentity)
                .where(OAuthIdentity.user_id == user_id)
                .order_by(OAuthIdentity.created_at.asc())
            )
        ).all()
        return [OAuthIdentityResponse.model_validate(row) for row in rows]

    async def unlink_oauth_identity(
        self, *, user: User, provider: str, meta: RequestMetadata
    ) -> None:
        # Global lock order: Level 1 User FOR NO KEY UPDATE -> Level 3 OAuthIdentity FOR UPDATE
        locked_user = await self._lock_user(user.id)
        if (
            locked_user is None
            or not locked_user.is_active
            or locked_user.account_status != "active"
        ):
            raise AuthenticationError(message="Account unavailable.", code="INVALID_TOKEN")

        identities = (
            await self._db.scalars(
                sa.select(OAuthIdentity)
                .where(OAuthIdentity.user_id == locked_user.id)
                .with_for_update()
                .execution_options(populate_existing=True)
            )
        ).all()
        target = next((item for item in identities if item.provider == provider), None)
        if target is None:
            raise NotFoundError(
                message=f"No {provider} identity linked.", code="OAUTH_IDENTITY_NOT_FOUND"
            )

        if locked_user.password_hash is None and len(identities) <= 1:
            raise ConflictError(
                message="Set a password before unlinking your only sign-in method.",
                code="CANNOT_UNLINK_LAST_AUTH_METHOD",
            )

        await self._db.delete(target)
        await AuditService.record(
            self._db,
            "auth.oauth_unlinked",
            user_id=locked_user.id,
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
            metadata={"provider": provider},
        )
        await SecurityEventRecorder.record(
            self._db,
            user_id=locked_user.id,
            event_type="oauth_unlinked",
            severity="warning",
            ip_address=meta.ip_address,
            user_agent=meta.user_agent,
            metadata={"provider": provider},
        )
        await self._db.commit()
