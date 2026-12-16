"""SQLAlchemy ORM model for immutable autonomy policy decision records."""

import uuid
from datetime import UTC, datetime

import sqlalchemy as sa
from sqlalchemy.orm import Mapped, mapped_column

from atlas.db.base import Base, JSONBCompat


def _utc_now() -> datetime:
    return datetime.now(UTC)


class PolicyDecisionRecord(Base):
    __tablename__ = "policy_decisions"
    __table_args__ = (
        sa.ForeignKeyConstraint(
            ["execution_id", "user_id"],
            ["executions.id", "executions.user_id"],
            ondelete="CASCADE",
            name="fk_policy_decisions_execution_owner",
        ),
        sa.Index("idx_policy_decisions_execution_id", "execution_id"),
        sa.Index("idx_policy_decisions_user_created", "user_id", "created_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        sa.Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    execution_id: Mapped[uuid.UUID] = mapped_column(sa.Uuid(as_uuid=True), nullable=False)
    user_id: Mapped[uuid.UUID] = mapped_column(sa.Uuid(as_uuid=True), nullable=False)
    policy_version: Mapped[str] = mapped_column(sa.Text, nullable=False)
    decision: Mapped[str] = mapped_column(sa.Text, nullable=False)
    risk_class: Mapped[str] = mapped_column(sa.Text, nullable=False)
    resolved_target: Mapped[str] = mapped_column(sa.Text, nullable=False)
    action_hash: Mapped[str] = mapped_column(sa.Text, nullable=False)
    reason_codes: Mapped[list[str]] = mapped_column(JSONBCompat, nullable=False)
    context_snapshot_json: Mapped[dict] = mapped_column(JSONBCompat, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        sa.DateTime(timezone=True), nullable=False, default=_utc_now, server_default=sa.func.now()
    )
