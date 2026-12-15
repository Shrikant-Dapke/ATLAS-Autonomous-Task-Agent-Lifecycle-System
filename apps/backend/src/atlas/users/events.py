"""Account security event recorder service."""

import uuid
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from atlas.users.models import AccountSecurityEvent


class SecurityEventRecorder:
    """Records per-user security events for profile visibility and incident review."""

    @staticmethod
    async def record(
        db: AsyncSession,
        *,
        user_id: uuid.UUID,
        event_type: str,
        severity: str = "info",
        ip_address: str | None = None,
        user_agent: str | None = None,
        metadata: dict[str, Any] | None = None,
    ) -> AccountSecurityEvent:
        event = AccountSecurityEvent(
            user_id=user_id,
            event_type=event_type,
            severity=severity,
            ip_address=ip_address,
            user_agent=user_agent,
            metadata_json=metadata,
        )
        db.add(event)
        return event
