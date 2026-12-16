"""Outbound WebSocket bridge connection manager with Redis presence & cross-worker dispatch."""

import asyncio
import json
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

from redis.asyncio import Redis

from atlas.bridge.schemas import BridgeFrame
from atlas.core.errors import BridgeUnavailableError, ExecutionTimeoutError, ValidationError

MAX_BRIDGE_FRAME_BYTES = 262_144
BRIDGE_ONLINE_PREFIX = "bridge:online:"
BRIDGE_DISPATCH_PREFIX = "bridge:dispatch:"
BRIDGE_REPLY_PREFIX = "bridge:reply:"

SendFrameFn = Callable[[str], Awaitable[None]]


@dataclass
class ActiveBridgeSession:
    device_id: uuid.UUID
    user_id: uuid.UUID
    session_id: uuid.UUID
    send_text: SendFrameFn


class BridgeConnectionManager:
    """Coordinates live outbound desktop WS sessions and strict no-fallback local dispatch."""

    def __init__(self, *, presence_ttl_seconds: int = 45) -> None:
        self._presence_ttl_seconds = presence_ttl_seconds
        self._connections: dict[uuid.UUID, ActiveBridgeSession] = {}
        self._pending: dict[uuid.UUID, tuple[uuid.UUID, asyncio.Future[dict[str, Any]]]] = {}

    async def register_connection(
        self,
        *,
        device_id: uuid.UUID,
        user_id: uuid.UUID,
        session_id: uuid.UUID,
        send_text: SendFrameFn,
        redis: Redis | None = None,
    ) -> None:
        self._connections[device_id] = ActiveBridgeSession(
            device_id=device_id,
            user_id=user_id,
            session_id=session_id,
            send_text=send_text,
        )
        if redis is not None:
            await redis.set(
                f"{BRIDGE_ONLINE_PREFIX}{device_id}",
                str(user_id),
                ex=self._presence_ttl_seconds,
            )

    async def refresh_presence(
        self, device_id: uuid.UUID, *, redis: Redis | None = None
    ) -> None:
        if redis is not None and device_id in self._connections:
            await redis.expire(f"{BRIDGE_ONLINE_PREFIX}{device_id}", self._presence_ttl_seconds)

    async def unregister_connection(
        self, device_id: uuid.UUID, *, redis: Redis | None = None
    ) -> None:
        self._connections.pop(device_id, None)
        for corr_id, (expected_device_id, fut) in list(self._pending.items()):
            if expected_device_id == device_id:
                self._pending.pop(corr_id, None)
                if not fut.done():
                    fut.set_exception(
                        BridgeUnavailableError(
                            message="Desktop device disconnected during execution.",
                            code="LOCAL_DEVICE_OFFLINE",
                            details={"device_id": str(device_id)},
                        )
                    )
        if redis is not None:
            await redis.delete(f"{BRIDGE_ONLINE_PREFIX}{device_id}")

    async def is_device_online(
        self, device_id: uuid.UUID, *, redis: Redis | None = None
    ) -> bool:
        if device_id in self._connections:
            return True
        if redis is not None:
            return bool(await redis.exists(f"{BRIDGE_ONLINE_PREFIX}{device_id}"))
        return False

    async def handle_incoming_frame(
        self,
        *,
        device_id: uuid.UUID,
        raw_text: str,
        redis: Redis | None = None,
    ) -> BridgeFrame:
        """Validate frame bounds/schema and resolve matching pending execution futures."""
        if len(raw_text.encode("utf-8")) > MAX_BRIDGE_FRAME_BYTES:
            raise ValidationError(
                message="Bridge WebSocket frame exceeded 256 KiB limit.",
                code="BRIDGE_FRAME_TOO_LARGE",
            )
        frame = BridgeFrame.model_validate_json(raw_text)

        if frame.type in ("exec.result", "exec.error"):
            entry = self._pending.get(frame.correlation_id)
            envelope = {"type": frame.type, "payload": frame.payload}
            if entry is not None:
                expected_device_id, fut = entry
                if expected_device_id != device_id:
                    raise ValidationError(
                        message="Correlation ID does not belong to this device.",
                        code="BRIDGE_CORRELATION_MISMATCH",
                    )
                if not fut.done():
                    fut.set_result(envelope)
            elif redis is not None:
                await redis.publish(
                    f"{BRIDGE_REPLY_PREFIX}{device_id}:{frame.correlation_id}",
                    json.dumps(envelope),
                )
        return frame

    async def dispatch_execution(
        self,
        *,
        device_id: uuid.UUID,
        execution_id: uuid.UUID,
        idempotency_key: str,
        tool_name: str,
        tool_version: str,
        workspace_id: uuid.UUID,
        root_path_hash: str,
        arguments: dict[str, Any],
        timeout_seconds: int,
        redis: Redis | None = None,
    ) -> dict[str, Any]:
        """Dispatch a tool execution strictly to the target local device (zero fallback)."""
        correlation_id = uuid.uuid4()
        frame = BridgeFrame(
            message_id=uuid.uuid4(),
            correlation_id=correlation_id,
            type="exec.request",
            timestamp=datetime.now(UTC),
            payload={
                "execution_id": str(execution_id),
                "idempotency_key": idempotency_key,
                "tool_name": tool_name,
                "tool_version": tool_version,
                "workspace_id": str(workspace_id),
                "root_path_hash": root_path_hash,
                "arguments": arguments,
                "timeout_seconds": timeout_seconds,
            },
        )
        encoded = frame.model_dump_json()
        if len(encoded.encode("utf-8")) > MAX_BRIDGE_FRAME_BYTES:
            raise ValidationError(
                message="Serialized execution request exceeded bridge 256 KiB frame limit.",
                code="BRIDGE_FRAME_TOO_LARGE",
            )

        conn = self._connections.get(device_id)
        if conn is not None:
            loop = asyncio.get_running_loop()
            fut: asyncio.Future[dict[str, Any]] = loop.create_future()
            self._pending[correlation_id] = (device_id, fut)
            try:
                await conn.send_text(encoded)
                return await asyncio.wait_for(fut, timeout=float(timeout_seconds))
            except TimeoutError as exc:
                await self.cancel_execution(
                    device_id=device_id,
                    execution_id=execution_id,
                    correlation_id=correlation_id,
                    redis=redis,
                )
                raise ExecutionTimeoutError(
                    message="Local desktop execution exceeded timeout limit.",
                    code="EXECUTION_TIMEOUT",
                ) from exc
            finally:
                self._pending.pop(correlation_id, None)

        # Cross-process ARQ-worker dispatch over Redis pub/sub when device is on another worker
        if redis is not None and await redis.exists(f"{BRIDGE_ONLINE_PREFIX}{device_id}"):
            reply_channel = f"{BRIDGE_REPLY_PREFIX}{device_id}:{correlation_id}"
            pubsub = redis.pubsub()
            await pubsub.subscribe(reply_channel)
            try:
                await redis.publish(f"{BRIDGE_DISPATCH_PREFIX}{device_id}", encoded)
                deadline = asyncio.get_running_loop().time() + float(timeout_seconds)
                while True:
                    remaining = deadline - asyncio.get_running_loop().time()
                    if remaining <= 0:
                        await self.cancel_execution(
                            device_id=device_id,
                            execution_id=execution_id,
                            correlation_id=correlation_id,
                            redis=redis,
                        )
                        raise ExecutionTimeoutError(
                            message="Local desktop execution exceeded timeout limit.",
                            code="EXECUTION_TIMEOUT",
                        )
                    msg = await pubsub.get_message(
                        ignore_subscribe_messages=True,
                        timeout=min(0.25, remaining),
                    )
                    if msg and msg.get("type") == "message":
                        return json.loads(str(msg["data"]))
                    await asyncio.sleep(0.01)
            finally:
                await pubsub.unsubscribe(reply_channel)
                await pubsub.aclose()

        # Hard Invariant #8: Local execution MUST NEVER silently fall back to cloud/sandbox.
        raise BridgeUnavailableError(
            message="Target desktop device is offline; local execution cannot fall back to cloud.",
            code="LOCAL_DEVICE_OFFLINE",
            details={"device_id": str(device_id)},
        )

    async def cancel_execution(
        self,
        *,
        device_id: uuid.UUID,
        execution_id: uuid.UUID,
        correlation_id: uuid.UUID,
        redis: Redis | None = None,
    ) -> None:
        frame = BridgeFrame(
            message_id=uuid.uuid4(),
            correlation_id=correlation_id,
            type="exec.cancel",
            timestamp=datetime.now(UTC),
            payload={"execution_id": str(execution_id)},
        )
        encoded = frame.model_dump_json()
        conn = self._connections.get(device_id)
        if conn is not None:
            await conn.send_text(encoded)
        elif redis is not None:
            await redis.publish(f"{BRIDGE_DISPATCH_PREFIX}{device_id}", encoded)
