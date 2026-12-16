"""SQLAlchemy ORM models for desktop devices and authorized local workspaces."""

import uuid
from datetime import UTC, datetime

import sqlalchemy as sa
from sqlalchemy.orm import Mapped, mapped_column

from atlas.db.base import Base


def _utc_now() -> datetime:
    return datetime.now(UTC)


class Device(Base):
    __tablename__ = "devices"
    __table_args__ = (
        sa.UniqueConstraint("id", "user_id", name="uq_devices_id_user_id"),
        sa.UniqueConstraint("user_id", "key_fingerprint", name="uq_devices_user_fingerprint"),
        sa.Index("idx_devices_user_status", "user_id", "status"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        sa.Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        sa.Uuid(as_uuid=True), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    name: Mapped[str] = mapped_column(sa.Text, nullable=False)
    platform: Mapped[str] = mapped_column(sa.Text, nullable=False)
    public_key: Mapped[str] = mapped_column(sa.Text, nullable=False)
    key_fingerprint: Mapped[str] = mapped_column(sa.Text, nullable=False)
    status: Mapped[str] = mapped_column(
        sa.Text, nullable=False, default="offline", server_default="offline"
    )
    last_seen_at: Mapped[datetime | None] = mapped_column(sa.DateTime(timezone=True), nullable=True)
    revoked_at: Mapped[datetime | None] = mapped_column(sa.DateTime(timezone=True), nullable=True)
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


class UserWorkspace(Base):
    __tablename__ = "user_workspaces"
    __table_args__ = (
        sa.ForeignKeyConstraint(
            ["device_id", "user_id"],
            ["devices.id", "devices.user_id"],
            ondelete="CASCADE",
            name="fk_user_workspaces_device_owner",
        ),
        sa.UniqueConstraint("id", "user_id", "device_id", name="uq_user_workspaces_id_user_device"),
        sa.UniqueConstraint(
            "user_id", "device_id", "root_path_hash", name="uq_user_workspaces_user_device_root"
        ),
        sa.Index("idx_user_workspaces_user_device", "user_id", "device_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        sa.Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        sa.Uuid(as_uuid=True), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    device_id: Mapped[uuid.UUID] = mapped_column(sa.Uuid(as_uuid=True), nullable=False)
    label: Mapped[str] = mapped_column(sa.Text, nullable=False)
    root_path_hash: Mapped[str] = mapped_column(sa.Text, nullable=False)
    display_path: Mapped[str] = mapped_column(sa.Text, nullable=False)
    access_mode: Mapped[str] = mapped_column(
        sa.Text, nullable=False, default="read_only", server_default="read_only"
    )
    is_active: Mapped[bool] = mapped_column(
        sa.Boolean, nullable=False, default=True, server_default=sa.true()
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
