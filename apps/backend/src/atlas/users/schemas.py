"""Pydantic v2 schemas for user profile, preferences, security events, and admin endpoints."""

import re
import uuid
from datetime import datetime
from typing import Any, Literal
from urllib.parse import urlparse
from zoneinfo import available_timezones

from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator

from atlas.rbac.permissions import RoleName

_SYSTEM_TIMEZONES = available_timezones()
_IANA_REGION_RE = re.compile(
    r"^(?:UTC|GMT|(?:Africa|America|Antarctica|Arctic|Asia|Atlantic|Australia|Europe|Indian|Pacific|Etc)/[A-Za-z0-9_+-]+(?:/[A-Za-z0-9_+-]+)?)$"
)
_LOCALE_RE = re.compile(r"^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$")


class UpdateProfileRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    full_name: str | None = Field(default=None, max_length=120)
    bio: str | None = Field(default=None, max_length=500)
    avatar_url: str | None = Field(default=None, max_length=512)
    timezone: str | None = Field(default=None, max_length=64)
    locale: str | None = Field(default=None, max_length=32)

    @field_validator("full_name", "bio", mode="before")
    @classmethod
    def _strip_optional_text(cls, value: object) -> object:
        if isinstance(value, str):
            stripped = value.strip()
            return stripped if stripped else None
        return value

    @field_validator("avatar_url")
    @classmethod
    def _validate_avatar_url(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        if not cleaned:
            return None
        parsed = urlparse(cleaned)
        if parsed.scheme.lower() not in ("http", "https") or not parsed.netloc:
            raise ValueError("avatar_url must be a valid http:// or https:// URL.")
        return cleaned

    @field_validator("timezone")
    @classmethod
    def _validate_timezone(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        if len(_SYSTEM_TIMEZONES) > 1:
            if cleaned not in (_SYSTEM_TIMEZONES | {"UTC"}):
                raise ValueError("Invalid IANA timezone identifier.")
        elif not _IANA_REGION_RE.fullmatch(cleaned):
            raise ValueError("Invalid IANA timezone identifier.")
        return cleaned

    @field_validator("locale")
    @classmethod
    def _validate_locale(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        if not _LOCALE_RE.fullmatch(cleaned):
            raise ValueError("Invalid BCP-47 locale identifier.")
        return cleaned


class UserProfileDetailResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    email: EmailStr
    email_verified: bool
    email_verified_at: datetime | None
    full_name: str | None
    avatar_url: str | None
    bio: str | None
    timezone: str
    locale: str
    is_active: bool
    account_status: str
    has_password: bool
    roles: list[str]
    permissions: list[str]
    created_at: datetime
    updated_at: datetime
    deactivated_at: datetime | None
    deletion_requested_at: datetime | None
    deletion_scheduled_for: datetime | None


class UserPreferencesResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    theme: Literal["system", "dark", "light"]
    email_notifications: bool
    security_alerts_email: bool
    product_updates_email: bool
    default_autonomy_level: Literal["supervised", "assisted", "autonomous"]
    default_execution_location: Literal["local", "remote", "hybrid"]
    data_sharing_opt_in: bool
    updated_at: datetime


class UpdatePreferencesRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    theme: Literal["system", "dark", "light"] | None = None
    email_notifications: bool | None = None
    security_alerts_email: bool | None = None
    product_updates_email: bool | None = None
    default_autonomy_level: Literal["supervised", "assisted", "autonomous"] | None = None
    default_execution_location: Literal["local", "remote", "hybrid"] | None = None
    data_sharing_opt_in: bool | None = None


class DeactivateAccountRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    password: str | None = Field(default=None, max_length=128)
    reason: str | None = Field(default=None, max_length=300)


class DeleteAccountRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    password: str | None = Field(default=None, max_length=128)
    confirmation: Literal["DELETE MY ACCOUNT"]
    immediate: bool = False


class SecurityEventResponse(BaseModel):
    id: uuid.UUID
    event_type: str
    severity: str
    ip_address: str | None
    user_agent: str | None
    metadata: dict[str, Any] | None
    created_at: datetime


class PaginatedSecurityEventsResponse(BaseModel):
    items: list[SecurityEventResponse]
    total: int
    limit: int
    offset: int


class AdminUserSummaryResponse(BaseModel):
    id: uuid.UUID
    email: EmailStr
    email_verified: bool
    full_name: str | None
    is_active: bool
    account_status: str
    roles: list[str]
    created_at: datetime
    updated_at: datetime


class AdminUserDetailResponse(AdminUserSummaryResponse):
    avatar_url: str | None
    bio: str | None
    timezone: str
    locale: str
    has_password: bool
    failed_login_attempts: int
    locked_until: datetime | None
    deactivated_at: datetime | None
    deletion_requested_at: datetime | None
    deletion_scheduled_for: datetime | None
    deleted_at: datetime | None
    active_session_count: int
    oauth_providers: list[str]


class PaginatedAdminUsersResponse(BaseModel):
    items: list[AdminUserSummaryResponse]
    total: int
    limit: int
    offset: int


class AdminUpdateUserStatusRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    account_status: Literal["active", "deactivated", "suspended"]
    reason: str | None = Field(default=None, max_length=300)


class AdminUpdateUserRolesRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    roles: list[RoleName] = Field(min_length=1)


class RoleSummaryResponse(BaseModel):
    id: uuid.UUID
    name: str
    description: str
    is_system: bool
    permissions: list[str]


class AuditLogResponse(BaseModel):
    id: uuid.UUID
    user_id: uuid.UUID | None
    action: str
    resource_type: str | None
    resource_id: uuid.UUID | None
    ip_address: str | None
    user_agent: str | None
    status: str
    metadata: dict[str, Any] | None
    created_at: datetime


class PaginatedAuditLogsResponse(BaseModel):
    items: list[AuditLogResponse]
    total: int
    limit: int
    offset: int
