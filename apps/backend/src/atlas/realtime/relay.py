"""DB-authoritative WebSocket task-event relay with Redis wake-up and F2/F3 resilience."""

from __future__ import annotations

import asyncio
import contextlib
import json
import time
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

import anyio
import sqlalchemy as sa
from fastapi import WebSocket, WebSocketDisconnect
from pydantic import ValidationError as PydanticValidationError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from atlas.auth.models import User, UserSession
from atlas.auth.security import as_utc
from atlas.core.config import Settings
from atlas.core.logging import get_logger
from atlas.rbac.permissions import PermissionCode
from atlas.rbac.service import RBACService
from atlas.realtime.schemas import ConsumedRealtimeTicket, TaskStreamPingFrame
from atlas.tasks.enums import TaskStatus
from atlas.tasks.events import TASK_EVENT_CHANNEL_PREFIX
from atlas.tasks.models import Task, TaskEvent

logger = get_logger(__name__)

MAX_REALTIME_FRAME_BYTES = 4096
EVENT_DRAIN_BATCH_SIZE = 100

# `failed` is intentionally excluded because failed tasks can be retried or replanned in M4.
PERMANENTLY_TERMINAL_TASK_STATUSES: frozenset[str] = frozenset(
    {
        TaskStatus.COMPLETED.value,
        TaskStatus.CANCELLED.value,
        TaskStatus.EXPIRED.value,
    }
)


def _utc_iso() -> str:
    return datetime.now(UTC).isoformat()


def _serialize_task_event(event: TaskEvent) -> dict[str, Any]:
    created_at = as_utc(event.created_at) or datetime.now(UTC)
    return {
        "id": str(event.id),
        "task_id": str(event.task_id),
        "sequence": int(event.sequence),
        "event_type": event.event_type,
        "payload": event.payload if isinstance(event.payload, dict) else {},
        "created_at": created_at.isoformat(),
    }


@dataclass(frozen=True)
class DrainResult:
    """Result of a single short-lived auth/ownership check and DB event drain."""

    auth_ok: bool
    access_ok: bool
    task_status: str | None
    latest_sequence: int
    events: list[dict[str, Any]]


async def validate_session_and_drain_events(
    session_factory: async_sessionmaker[AsyncSession],
    *,
    user_id: uuid.UUID,
    session_id: uuid.UUID,
    task_id: uuid.UUID,
    after_sequence: int,
    drain_events: bool = True,
) -> DrainResult:
    """Revalidate user/session/RBAC/task ownership and drain committed `task_events`.

    Always opens and closes a short-lived `AsyncSession` so WebSocket connections never
    hold PostgreSQL pool connections across idle waits.
    """
    now = datetime.now(UTC)
    async with session_factory() as db:
        user = await db.scalar(sa.select(User).where(User.id == user_id))
        session = await db.scalar(
            sa.select(UserSession).where(
                UserSession.id == session_id,
                UserSession.user_id == user_id,
            )
        )
        sess_exp = as_utc(session.expires_at) if session is not None else None
        if (
            user is None
            or not user.is_active
            or user.account_status != "active"
            or session is None
            or session.revoked_at is not None
            or sess_exp is None
            or sess_exp <= now
        ):
            return DrainResult(
                auth_ok=False,
                access_ok=False,
                task_status=None,
                latest_sequence=after_sequence,
                events=[],
            )

        _roles, permissions = await RBACService.get_user_roles_and_permissions(db, user_id)
        if PermissionCode.TASKS_READ_OWN.value not in permissions:
            return DrainResult(
                auth_ok=True,
                access_ok=False,
                task_status=None,
                latest_sequence=after_sequence,
                events=[],
            )

        task = await db.scalar(sa.select(Task).where(Task.id == task_id))
        if task is None or task.user_id != user_id:
            return DrainResult(
                auth_ok=True,
                access_ok=False,
                task_status=None,
                latest_sequence=after_sequence,
                events=[],
            )

        max_seq_raw = await db.scalar(
            sa.select(sa.func.coalesce(sa.func.max(TaskEvent.sequence), 0)).where(
                TaskEvent.task_id == task_id
            )
        )
        latest_sequence = int(max_seq_raw or 0)
        events: list[dict[str, Any]] = []

        if drain_events:
            cursor = max(0, int(after_sequence))
            while True:
                batch = (
                    await db.scalars(
                        sa.select(TaskEvent)
                        .where(
                            TaskEvent.task_id == task_id,
                            TaskEvent.sequence > cursor,
                        )
                        .order_by(TaskEvent.sequence.asc())
                        .limit(EVENT_DRAIN_BATCH_SIZE)
                    )
                ).all()
                if not batch:
                    break
                for row in batch:
                    seq = int(row.sequence)
                    if seq > cursor:
                        events.append(_serialize_task_event(row))
                        cursor = seq
                if len(batch) < EVENT_DRAIN_BATCH_SIZE:
                    break
            if cursor > latest_sequence:
                latest_sequence = cursor

        return DrainResult(
            auth_ok=True,
            access_ok=True,
            task_status=task.status,
            latest_sequence=latest_sequence,
            events=events,
        )


async def run_task_event_relay(
    websocket: WebSocket,
    *,
    session_factory: async_sessionmaker[AsyncSession],
    redis: Any | None,
    settings: Settings,
    ticket: ConsumedRealtimeTicket,
    after_sequence: int,
) -> None:
    """Stream committed `TaskEvent` rows over an authenticated WebSocket until close."""
    send_lock = asyncio.Lock()
    stop_event = asyncio.Event()
    wakeup_event = asyncio.Event()
    closed_state = {"closed": False, "client_disconnected": False}

    async def send_json_locked(payload: dict[str, Any]) -> bool:
        if closed_state["client_disconnected"] or closed_state["closed"]:
            return False
        async with send_lock:
            if closed_state["client_disconnected"] or closed_state["closed"]:
                return False
            try:
                await websocket.send_text(json.dumps(payload))
                return True
            except (WebSocketDisconnect, RuntimeError):
                closed_state["client_disconnected"] = True
                stop_event.set()
                return False

    async def close_once(
        code: int,
        reason: str = "",
        error_frame: tuple[str, str] | None = None,
        pre_close_frame: dict[str, Any] | None = None,
    ) -> None:
        async with send_lock:
            if closed_state["closed"] or closed_state["client_disconnected"]:
                stop_event.set()
                return
            closed_state["closed"] = True
            frame: dict[str, Any] | None = pre_close_frame
            if frame is None and error_frame is not None:
                err_code, err_msg = error_frame
                frame = {"type": "error", "code": err_code, "message": err_msg}
            with anyio.CancelScope(shield=True):
                if frame is not None:
                    with contextlib.suppress(WebSocketDisconnect, RuntimeError):
                        await websocket.send_text(json.dumps(frame))
                with contextlib.suppress(WebSocketDisconnect, RuntimeError):
                    await websocket.close(code=code, reason=reason)
            # Set stop_event ONLY after the pre-close frame and close frame have been sent,
            # preventing the coordinator from cancelling this task mid-close.
            stop_event.set()

    async def emit_events(events: list[dict[str, Any]], current_seq: int) -> tuple[int, int]:
        emitted = 0
        seq = current_seq
        for ev in events:
            ev_seq = int(ev["sequence"])
            if ev_seq <= seq:
                continue
            ok = await send_json_locked({"type": "event", "event": ev})
            if not ok:
                break
            seq = ev_seq
            emitted += 1
        return seq, emitted

    def remaining_lifetime_seconds() -> float:
        return (ticket.max_valid_until - datetime.now(UTC)).total_seconds()

    # Authoritative initial check + catch-up drain before emitting `ready`.
    if remaining_lifetime_seconds() <= 0:
        await close_once(
            4000,
            reason="max_lifetime_reached",
            pre_close_frame={"type": "reauth_required", "reason": "max_lifetime_reached"},
        )
        return

    initial = await validate_session_and_drain_events(
        session_factory,
        user_id=ticket.user_id,
        session_id=ticket.session_id,
        task_id=ticket.task_id,
        after_sequence=after_sequence,
        drain_events=True,
    )
    if not initial.auth_ok:
        await close_once(
            4401,
            reason="session_invalid",
            error_frame=("SESSION_INVALID", "Session is no longer valid."),
        )
        return
    if not initial.access_ok:
        await close_once(
            4403,
            reason="forbidden",
            error_frame=("FORBIDDEN", "Access denied to requested task."),
        )
        return

    ready_ok = await send_json_locked(
        {
            "type": "ready",
            "task_id": str(ticket.task_id),
            "latest_sequence": initial.latest_sequence,
            "server_time": _utc_iso(),
        }
    )
    if not ready_ok:
        return

    last_sequence, _ = await emit_events(initial.events, max(0, int(after_sequence)))
    if closed_state["client_disconnected"] or stop_event.is_set():
        return

    if initial.task_status in PERMANENTLY_TERMINAL_TASK_STATUSES:
        # One quick tail drain catches events committed concurrently with initial send.
        tail = await validate_session_and_drain_events(
            session_factory,
            user_id=ticket.user_id,
            session_id=ticket.session_id,
            task_id=ticket.task_id,
            after_sequence=last_sequence,
            drain_events=True,
        )
        if not tail.auth_ok:
            await close_once(
                4401,
                reason="session_invalid",
                error_frame=("SESSION_INVALID", "Session is no longer valid."),
            )
            return
        if tail.access_ok and tail.events:
            last_sequence, _ = await emit_events(tail.events, last_sequence)
        await close_once(1000, reason="task_terminal")
        return

    channel = f"{TASK_EVENT_CHANNEL_PREFIX}{ticket.task_id}"

    async def pubsub_listener() -> None:
        backoff = 0.5
        while not stop_event.is_set():
            if redis is None:
                return
            pubsub = None
            try:
                pubsub = redis.pubsub()
                await pubsub.subscribe(channel)
                backoff = 0.5
                while not stop_event.is_set():
                    message = await pubsub.get_message(
                        ignore_subscribe_messages=True, timeout=0.25
                    )
                    if message is not None:
                        # Wake-up hint only; never forward or log raw pub/sub payloads.
                        wakeup_event.set()
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                logger.warning(
                    "realtime_pubsub_error",
                    task_id=str(ticket.task_id),
                    error_type=type(exc).__name__,
                )
                with contextlib.suppress(Exception):
                    await asyncio.wait_for(stop_event.wait(), timeout=backoff)
                backoff = min(backoff * 2.0, 5.0)
            finally:
                if pubsub is not None:
                    with anyio.CancelScope(shield=True):
                        with contextlib.suppress(Exception):
                            await pubsub.unsubscribe(channel)
                        with contextlib.suppress(Exception):
                            await pubsub.aclose()

    async def wait_for_wakeup_or_timeout(timeout_seconds: float) -> bool:
        if wakeup_event.is_set():
            wakeup_event.clear()
            return True
        if stop_event.is_set():
            return False
        wake_task = asyncio.create_task(wakeup_event.wait())
        stop_task = asyncio.create_task(stop_event.wait())
        try:
            done, pending = await asyncio.wait(
                {wake_task, stop_task},
                timeout=max(0.01, timeout_seconds),
                return_when=asyncio.FIRST_COMPLETED,
            )
            for task in pending:
                task.cancel()
            if pending:
                await asyncio.gather(*pending, return_exceptions=True)
            if wake_task in done and not stop_event.is_set():
                wakeup_event.clear()
                return True
            return False
        except asyncio.CancelledError:
            wake_task.cancel()
            stop_task.cancel()
            await asyncio.gather(wake_task, stop_task, return_exceptions=True)
            raise

    async def drain_reconcile_loop() -> None:
        nonlocal last_sequence
        recheck_pending = False
        last_auth_check = time.monotonic()

        while not stop_event.is_set():
            remaining = remaining_lifetime_seconds()
            if remaining <= 0:
                await close_once(
                    4000,
                    reason="max_lifetime_reached",
                    pre_close_frame={"type": "reauth_required", "reason": "max_lifetime_reached"},
                )
                return

            elapsed_since_check = time.monotonic() - last_auth_check
            recheck_due = max(0.01, settings.realtime_session_recheck_seconds - elapsed_since_check)
            base_wait = (
                settings.realtime_empty_wakeup_recheck_ms / 1000.0
                if recheck_pending
                else settings.realtime_reconcile_interval_seconds
            )
            wait_timeout = min(base_wait, recheck_due, remaining)

            woken_by_pubsub = await wait_for_wakeup_or_timeout(wait_timeout)
            if stop_event.is_set():
                return

            if remaining_lifetime_seconds() <= 0:
                await close_once(
                    4000,
                    reason="max_lifetime_reached",
                    pre_close_frame={"type": "reauth_required", "reason": "max_lifetime_reached"},
                )
                return

            result = await validate_session_and_drain_events(
                session_factory,
                user_id=ticket.user_id,
                session_id=ticket.session_id,
                task_id=ticket.task_id,
                after_sequence=last_sequence,
                drain_events=True,
            )
            last_auth_check = time.monotonic()

            if not result.auth_ok:
                await close_once(
                    4401,
                    reason="session_invalid",
                    error_frame=("SESSION_INVALID", "Session is no longer valid."),
                )
                return
            if not result.access_ok:
                await close_once(
                    4403,
                    reason="forbidden",
                    error_frame=("FORBIDDEN", "Access denied to requested task."),
                )
                return

            last_sequence, emitted = await emit_events(result.events, last_sequence)
            if stop_event.is_set():
                return

            if result.task_status in PERMANENTLY_TERMINAL_TASK_STATUSES:
                await close_once(1000, reason="task_terminal")
                return

            # F2: If a Redis wake-up ran before DB commit became visible, schedule one
            # coalesced 150ms follow-up drain so clients do not stall for the 5s reconcile tick.
            recheck_pending = woken_by_pubsub and emitted == 0

    async def heartbeat_and_lifetime_loop() -> None:
        while not stop_event.is_set():
            remaining = remaining_lifetime_seconds()
            if remaining <= 0:
                await close_once(
                    4000,
                    reason="max_lifetime_reached",
                    pre_close_frame={"type": "reauth_required", "reason": "max_lifetime_reached"},
                )
                return

            sleep_for = min(settings.realtime_heartbeat_interval_seconds, remaining)
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(stop_event.wait(), timeout=max(0.01, sleep_for))
            if stop_event.is_set():
                return

            if remaining_lifetime_seconds() <= 0:
                await close_once(
                    4000,
                    reason="max_lifetime_reached",
                    pre_close_frame={"type": "reauth_required", "reason": "max_lifetime_reached"},
                )
                return

            await send_json_locked({"type": "heartbeat", "server_time": _utc_iso()})

    async def inbound_receive_loop() -> None:
        while not stop_event.is_set():
            try:
                message = await websocket.receive()
            except (WebSocketDisconnect, RuntimeError):
                closed_state["client_disconnected"] = True
                stop_event.set()
                return

            if message.get("type") == "websocket.disconnect":
                closed_state["client_disconnected"] = True
                stop_event.set()
                return

            text = message.get("text")
            if message.get("bytes") is not None or text is None:
                await close_once(
                    4400,
                    reason="protocol_error",
                    error_frame=("PROTOCOL_ERROR", "Only UTF-8 JSON text frames are accepted."),
                )
                return

            if len(text.encode("utf-8")) > MAX_REALTIME_FRAME_BYTES:
                await close_once(
                    4400,
                    reason="frame_too_large",
                    error_frame=("FRAME_TOO_LARGE", "Frame exceeds maximum allowed size."),
                )
                return

            try:
                TaskStreamPingFrame.model_validate_json(text)
            except (PydanticValidationError, ValueError):
                await close_once(
                    4400,
                    reason="protocol_error",
                    error_frame=("PROTOCOL_ERROR", "Unsupported client frame."),
                )
                return

            await send_json_locked({"type": "heartbeat", "server_time": _utc_iso()})

    tasks = [
        asyncio.create_task(pubsub_listener()),
        asyncio.create_task(drain_reconcile_loop()),
        asyncio.create_task(heartbeat_and_lifetime_loop()),
        asyncio.create_task(inbound_receive_loop()),
    ]
    try:
        await stop_event.wait()
    finally:
        with anyio.CancelScope(shield=True):
            stop_event.set()
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
