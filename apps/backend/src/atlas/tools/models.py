"""SQLAlchemy ORM model for versioned tool definitions."""

import uuid
from datetime import UTC, datetime

import sqlalchemy as sa
from sqlalchemy.orm import Mapped, mapped_column

from atlas.db.base import Base, JSONBCompat


def _utc_now() -> datetime:
    return datetime.now(UTC)


class ToolDefinitionRecord(Base):
    __tablename__ = "tool_definitions"
    __table_args__ = (
        sa.UniqueConstraint("name", "version", name="uq_tool_definitions_name_version"),
        sa.Index("idx_tool_definitions_name", "name"),
        sa.Index("idx_tool_definitions_enabled", "is_enabled"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        sa.Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    name: Mapped[str] = mapped_column(sa.Text, nullable=False)
    version: Mapped[str] = mapped_column(sa.Text, nullable=False)
    display_name: Mapped[str] = mapped_column(sa.Text, nullable=False)
    description: Mapped[str] = mapped_column(sa.Text, nullable=False)
    category: Mapped[str] = mapped_column(sa.Text, nullable=False)
    input_schema: Mapped[dict] = mapped_column(JSONBCompat, nullable=False)
    output_schema: Mapped[dict] = mapped_column(JSONBCompat, nullable=False)
    schema_hash: Mapped[str] = mapped_column(sa.Text, nullable=False)
    default_risk_class: Mapped[str] = mapped_column(sa.Text, nullable=False)
    allowed_targets: Mapped[list[str]] = mapped_column(JSONBCompat, nullable=False)
    default_target: Mapped[str] = mapped_column(sa.Text, nullable=False)
    required_permissions: Mapped[list[str]] = mapped_column(JSONBCompat, nullable=False)
    timeout_seconds: Mapped[int] = mapped_column(sa.Integer, nullable=False)
    max_timeout_seconds: Mapped[int] = mapped_column(sa.Integer, nullable=False)
    max_output_bytes: Mapped[int] = mapped_column(sa.Integer, nullable=False)
    requires_workspace: Mapped[bool] = mapped_column(
        sa.Boolean, nullable=False, default=False, server_default=sa.false()
    )
    supports_cancellation: Mapped[bool] = mapped_column(
        sa.Boolean, nullable=False, default=True, server_default=sa.true()
    )
    network_access: Mapped[bool] = mapped_column(
        sa.Boolean, nullable=False, default=False, server_default=sa.false()
    )
    is_prohibited_autonomous: Mapped[bool] = mapped_column(
        sa.Boolean, nullable=False, default=False, server_default=sa.false()
    )
    is_enabled: Mapped[bool] = mapped_column(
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
