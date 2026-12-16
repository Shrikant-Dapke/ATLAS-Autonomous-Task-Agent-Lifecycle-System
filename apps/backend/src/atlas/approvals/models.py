"""SQLAlchemy ORM model for hash-bound human execution approvals."""

import uuid
from datetime import UTC, datetime

import sqlalchemy as sa
from sqlalchemy.orm import Mapped, mapped_column

from atlas.db.base import Base, JSONBCompat


def _utc_now() -> datetime:
    return datetime.now(UTC)


class Approval(Base):
    __tablename__ = "approvals"
    __table_args__ = (
        sa.ForeignKeyConstraint(
            ["execution_id", "user_id"],
            ["executions.id", "executions.user_id"],
            ondelete="CASCADE",
            name="fk_approvals_execution_owner",
        ),
        sa.UniqueConstraint(
            "execution_id", "request_sequence", name="uq_approvals_execution_sequence"
        ),
        sa.UniqueConstraint(
            "execution_id", "consumed_by_attempt", name="uq_approvals_execution_consumed_attempt"
        ),
        sa.CheckConstraint(
            "status NOT IN ('approved', 'rejected') "
            "OR (decided_by IS NOT NULL AND decided_by = user_id)",
            name="ck_approvals_owner_only_decision",
        ),
        sa.CheckConstraint(
            "consumed_at IS NULL OR (status = 'approved' AND consumed_by_attempt IS NOT NULL)",
            name="ck_approvals_consumed_requires_approved",
        ),
        sa.Index(
            "uq_approvals_one_pending_per_execution",
            "execution_id",
            unique=True,
            postgresql_where=sa.text("status = 'pending'"),
            sqlite_where=sa.text("status = 'pending'"),
        ),
        sa.Index(
            "uq_approvals_one_unconsumed_approved_per_execution",
            "execution_id",
            unique=True,
            postgresql_where=sa.text("status = 'approved' AND consumed_at IS NULL"),
            sqlite_where=sa.text("status = 'approved' AND consumed_at IS NULL"),
        ),
        sa.Index("idx_approvals_user_status", "user_id", "status"),
        sa.Index("idx_approvals_execution_id", "execution_id"),
        sa.Index("idx_approvals_expires_at", "expires_at"),
        sa.Index("idx_approvals_action_hash", "action_hash"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        sa.Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    execution_id: Mapped[uuid.UUID] = mapped_column(sa.Uuid(as_uuid=True), nullable=False)
    user_id: Mapped[uuid.UUID] = mapped_column(sa.Uuid(as_uuid=True), nullable=False)
    request_sequence: Mapped[int] = mapped_column(
        sa.Integer, nullable=False, default=1, server_default="1"
    )
    action_hash: Mapped[str] = mapped_column(sa.Text, nullable=False)
    action_summary_json: Mapped[dict] = mapped_column(JSONBCompat, nullable=False)
    risk_class: Mapped[str] = mapped_column(sa.Text, nullable=False)
    status: Mapped[str] = mapped_column(
        sa.Text, nullable=False, default="pending", server_default="pending"
    )
    requested_at: Mapped[datetime] = mapped_column(
        sa.DateTime(timezone=True), nullable=False, default=_utc_now, server_default=sa.func.now()
    )
    expires_at: Mapped[datetime] = mapped_column(sa.DateTime(timezone=True), nullable=False)
    decided_at: Mapped[datetime | None] = mapped_column(sa.DateTime(timezone=True), nullable=True)
    decided_by: Mapped[uuid.UUID | None] = mapped_column(
        sa.Uuid(as_uuid=True),
        sa.ForeignKey(
            "users.id",
            deferrable=True,
            initially="DEFERRED",
            name="fk_approvals_decided_by_user",
        ),
        nullable=True,
    )
    decision_reason: Mapped[str | None] = mapped_column(sa.Text, nullable=True)
    consumed_at: Mapped[datetime | None] = mapped_column(sa.DateTime(timezone=True), nullable=True)
    consumed_by_attempt: Mapped[int | None] = mapped_column(sa.Integer, nullable=True)
