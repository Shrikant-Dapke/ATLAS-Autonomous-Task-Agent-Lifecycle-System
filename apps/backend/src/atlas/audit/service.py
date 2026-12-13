"""Audit log recording service."""

import uuid
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from atlas.audit.models import AuditLog


class AuditService:
    """Appends immutable security and operational audit records."""

    @staticmethod
    async def record(
        session: AsyncSession,
        action: str,
        *,
        user_id: uuid.UUID | None = None,
        resource_type: str | None = None,
        resource_id: uuid.UUID | None = None,
        ip_address: str | None = None,
        user_agent: str | None = None,
        status: str = "success",
        metadata: dict[str, Any] | None = None,
    ) -> AuditLog:
        entry = AuditLog(
            user_id=user_id,
            action=action,
            resource_type=resource_type,
            resource_id=resource_id,
            ip_address=ip_address,
            user_agent=user_agent,
            status=status,
            metadata_json=metadata,
        )
        session.add(entry)
        return entry
