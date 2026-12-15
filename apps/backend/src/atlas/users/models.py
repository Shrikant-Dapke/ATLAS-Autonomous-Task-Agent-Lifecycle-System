"""User credentials, preferences, and account security event SQLAlchemy ORM models."""

import uuid
from datetime import UTC, datetime

import sqlalchemy as sa
from sqlalchemy.orm import Mapped, mapped_column

from atlas.db.base import Base, JSONBCompat


def _utc_now() -> datetime:
    return datetime.now(UTC)


class UserCredential(Base):
    __tablename__ = "user_credentials"
    __table_args__ = (sa.Index("idx_user_credentials_user_id", "user_id"),)

    id: Mapped[uuid.UUID] = mapped_column(
        sa.Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        sa.Uuid(as_uuid=True),
        sa.ForeignKey("users.id", ondelete="CASCADE"),
        unique=True,
        nullable=False,
    )
    password_algorithm: Mapped[str] = mapped_column(
        sa.Text, nullable=False, default="argon2id", server_default="argon2id"
    )
    password_updated_at: Mapped[datetime | None] = mapped_column(
        sa.DateTime(timezone=True), nullable=True
    )
    must_change_password: Mapped[bool] = mapped_column(
        sa.Boolean, nullable=False, default=False, server_default=sa.false()
    )
    mfa_enabled: Mapped[bool] = mapped_column(
        sa.Boolean, nullable=False, default=False, server_default=sa.false()
    )
    created_at: Mapped[datetime] = mapped_column(
        sa.DateTime(timezone=True), nullable=False, default=_utc_now, server_default=sa.func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        sa.DateTime(timezone=True),
        nullable=False,
        default=_utc_now,
        onupdate=_utc_now,
        server_default=sa.func.now(),
    )


class UserPreference(Base):
    __tablename__ = "user_preferences"
    __table_args__ = (sa.Index("idx_user_preferences_user_id", "user_id"),)

    id: Mapped[uuid.UUID] = mapped_column(
        sa.Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        sa.Uuid(as_uuid=True),
        sa.ForeignKey("users.id", ondelete="CASCADE"),
        unique=True,
        nullable=False,
    )
    theme: Mapped[str] = mapped_column(
        sa.Text, nullable=False, default="system", server_default="system"
    )
    email_notifications: Mapped[bool] = mapped_column(
        sa.Boolean, nullable=False, default=True, server_default=sa.true()
    )
    security_alerts_email: Mapped[bool] = mapped_column(
        sa.Boolean, nullable=False, default=True, server_default=sa.true()
    )
    product_updates_email: Mapped[bool] = mapped_column(
        sa.Boolean, nullable=False, default=False, server_default=sa.false()
    )
    default_autonomy_level: Mapped[str] = mapped_column(
        sa.Text, nullable=False, default="assisted", server_default="assisted"
    )
    default_execution_location: Mapped[str] = mapped_column(
        sa.Text, nullable=False, default="hybrid", server_default="hybrid"
    )
    data_sharing_opt_in: Mapped[bool] = mapped_column(
        sa.Boolean, nullable=False, default=False, server_default=sa.false()
    )
    extra_settings: Mapped[dict | None] = mapped_column(JSONBCompat, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        sa.DateTime(timezone=True), nullable=False, default=_utc_now, server_default=sa.func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        sa.DateTime(timezone=True),
        nullable=False,
        default=_utc_now,
        onupdate=_utc_now,
        server_default=sa.func.now(),
    )


class AccountSecurityEvent(Base):
    __tablename__ = "account_security_events"
    __table_args__ = (
        sa.Index("idx_security_events_user_created", "user_id", "created_at"),
        sa.Index("idx_security_events_type", "event_type"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        sa.Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        sa.Uuid(as_uuid=True), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    event_type: Mapped[str] = mapped_column(sa.Text, nullable=False)
    severity: Mapped[str] = mapped_column(
        sa.Text, nullable=False, default="info", server_default="info"
    )
    ip_address: Mapped[str | None] = mapped_column(sa.Text, nullable=True)
    user_agent: Mapped[str | None] = mapped_column(sa.Text, nullable=True)
    metadata_json: Mapped[dict | None] = mapped_column("metadata", JSONBCompat, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        sa.DateTime(timezone=True), nullable=False, default=_utc_now, server_default=sa.func.now()
    )
