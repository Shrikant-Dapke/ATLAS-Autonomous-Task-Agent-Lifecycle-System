"""Sequenced, gap-free `task_events` recorder with optional Redis pub/sub broadcast."""

from __future__ import annotations

import contextlib
import json
import uuid
from typing import Any

import sqlalchemy as sa
from redis.asyncio import Redis
from sqlalchemy.ext.asyncio import AsyncSession

from atlas.tasks.models import Task, TaskEvent

TASK_EVENT_CHANNEL_PREFIX = "task:events:"


class TaskEventRecorder:
    """Persists monotonically sequenced task lifecycle events before publishing."""

    @staticmethod
    async def record(
        db: AsyncSession,
        *,
        task_id: uuid.UUID,
        user_id: uuid.UUID,
        event_type: str,
        payload: dict[str, Any] | None = None,
        redis: Redis | None = None,
    ) -> TaskEvent:
        # Lock task row so concurrent emitters obtain strictly monotonic sequence numbers.
        await db.scalar(
            sa.select(Task.id).where(Task.id == task_id).with_for_update()
        )
        current_max = int(
            await db.scalar(
                sa.select(sa.func.coalesce(sa.func.max(TaskEvent.sequence), 0)).where(
                    TaskEvent.task_id == task_id
                )
            )
            or 0
        )
        event = TaskEvent(
            task_id=task_id,
            user_id=user_id,
            sequence=current_max + 1,
            event_type=event_type,
            payload=dict(payload or {}),
        )
        db.add(event)
        await db.flush()

        if redis is not None:
            envelope = {
                "event_id": str(event.id),
                "task_id": str(task_id),
                "sequence": event.sequence,
                "type": event.event_type,
                "timestamp": event.created_at.isoformat(),
                "data": event.payload,
            }
            # Event persistence is authoritative; transient pub/sub failure is non-fatal.
            with contextlib.suppress(Exception):
                await redis.publish(
                    f"{TASK_EVENT_CHANNEL_PREFIX}{task_id}",
                    json.dumps(envelope, default=str),
                )

        return event
