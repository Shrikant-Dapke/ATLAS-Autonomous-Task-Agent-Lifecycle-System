"""Pydantic schemas for M1 authentication, session, and OAuth endpoints."""

import uuid
from datetime import datetime

from pydantic import BaseModel, ConfigDict, EmailStr, Field


class RegisterRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    email: EmailStr
    password: str = Field(min_length=10, max_length=128)
    full_name: str | None = Field(default=None, max_length=120)
    device_name: str | None = Field(default=None, max_length=120)


class LoginRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    email: EmailStr
    password: str = Field(min_length=1, max_length=128)
    device_name: str | None = Field(default=None, max_length=120)


class RefreshRequest(BaseModel):
    refresh_token: str | None = Field(default=None, min_length=10)


class DesktopRefreshRequest(BaseModel):
    refresh_token: str = Field(min_length=10)


class LogoutRequest(BaseModel):
    refresh_token: str | None = None


class DesktopLogoutRequest(BaseModel):
    refresh_token: str | None = None


class VerifyEmailRequest(BaseModel):
    token: str = Field(min_length=10)


class ResendVerificationRequest(BaseModel):
    email: EmailStr


class ForgotPasswordRequest(BaseModel):
    email: EmailStr


class ResetPasswordRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    token: str = Field(min_length=10)
    new_password: str = Field(min_length=10, max_length=128)


class ChangePasswordRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    current_password: str | None = Field(default=None, max_length=128)
    new_password: str = Field(min_length=10, max_length=128)


class UserProfileResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    email: EmailStr
    email_verified: bool
    email_verified_at: datetime | None
    full_name: str | None
    avatar_url: str | None
    is_active: bool
    account_status: str = "active"
    has_password: bool
    roles: list[str] = Field(default_factory=list)
    created_at: datetime


class WebAuthResponse(BaseModel):
    """Web authentication response: refresh token is strictly held in HttpOnly cookies."""

    access_token: str
    token_type: str = "bearer"
    expires_in: int
    session_id: uuid.UUID
    user: UserProfileResponse


class TokenPairResponse(BaseModel):
    """Token-pair response used internally and by dedicated Desktop IPC auth endpoints."""

    access_token: str
    refresh_token: str
    token_type: str = "bearer"
    expires_in: int
    session_id: uuid.UUID
    user: UserProfileResponse


def to_web_auth_response(pair: TokenPairResponse) -> WebAuthResponse:
    """Convert an internal TokenPairResponse into a WebAuthResponse without refresh_token."""
    return WebAuthResponse(
        access_token=pair.access_token,
        token_type=pair.token_type,
        expires_in=pair.expires_in,
        session_id=pair.session_id,
        user=pair.user,
    )


class MessageResponse(BaseModel):
    message: str


class SessionInfoResponse(BaseModel):
    id: uuid.UUID
    device_name: str | None
    user_agent: str | None
    ip_address: str | None
    auth_method: str
    created_at: datetime
    last_used_at: datetime | None
    expires_at: datetime
    revoked_at: datetime | None
    revoke_reason: str | None
    is_current: bool


class OAuthStartResponse(BaseModel):
    authorization_url: str
    state: str


class OAuthIdentityResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    provider: str
    email: EmailStr
    email_verified: bool
    created_at: datetime
