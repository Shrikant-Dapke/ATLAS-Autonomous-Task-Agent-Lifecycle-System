"""Outbound desktop WebSocket bridge endpoint with Ed25519 challenge-response auth."""

from __future__ import annotations

import asyncio
import contextlib
import ipaddress
import secrets
import uuid
from datetime import UTC, datetime

import anyio
import sqlalchemy as sa
from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from atlas.auth.models import User, UserSession
from atlas.auth.security import as_utc
from atlas.bridge.manager import (
    BRIDGE_DISPATCH_PREFIX,
    MAX_BRIDGE_FRAME_BYTES,
    BridgeConnectionManager,
)
from atlas.bridge.models import Device
from atlas.bridge.schemas import BridgeFrame
from atlas.bridge.service import (
    BRIDGE_DISCONNECT_CHANNEL_PREFIX,
    BridgeService,
    verify_device_signature,
)
from atlas.core.config import Settings, get_settings
from atlas.core.errors import ValidationError
from atlas.core.logging import get_logger
from atlas.db.redis import get_redis_client
from atlas.db.session import get_session_factory
from atlas.rbac.permissions import PermissionCode
from atlas.rbac.service import RBACService
from atlas.tools.enums import DeviceStatus
from atlas.users.events import SecurityEventRecorder

logger = get_logger(__name__)
router = APIRouter(tags=["desktop-bridge-ws"])


def _is_secure_ws_transport(websocket: WebSocket, settings: Settings) -> bool:
    if websocket.url.scheme == "wss":
        return True
    peer_host = websocket.client.host if websocket.client else None
    if peer_host:
        try:
            peer_ip = ipaddress.ip_address(peer_host.strip())
            trusted = settings.get_trusted_proxy_networks()
            if trusted and any(peer_ip in net for net in trusted):
                proto = websocket.headers.get("x-forwarded-proto", "").lower()
                if proto in ("https", "wss"):
                    return True
        except ValueError:
            pass
    return False


@router.websocket("/ws/bridge")
async def desktop_bridge_ws(websocket: WebSocket) -> None:
    app = websocket.app
    settings: Settings = getattr(app.state, "settings", None) or get_settings()
    if settings.is_bridge_wss_required() and not _is_secure_ws_transport(websocket, settings):
        await websocket.close(code=4403, reason="wss_required")
        return

    # Browser WebSocket connections send Origin header; reject browser origin on desktop bridge.
    if websocket.headers.get("origin"):
        await websocket.close(code=4003, reason="origin_not_allowed")
        return

    redis = getattr(app.state, "redis", None) or get_redis_client()
    session_factory: async_sessionmaker[AsyncSession] = (
        getattr(app.state, "session_factory", None) or get_session_factory()
    )
    bridge_manager: BridgeConnectionManager | None = getattr(app.state, "bridge_manager", None)
    if bridge_manager is None:
        bridge_manager = BridgeConnectionManager(
            presence_ttl_seconds=settings.bridge_presence_ttl_seconds
        )
        app.state.bridge_manager = bridge_manager

    await websocket.accept()
    handshake_timeout = float(settings.bridge_handshake_timeout_seconds)

    try:
        raw_init = await asyncio.wait_for(websocket.receive_text(), timeout=handshake_timeout)
        if len(raw_init.encode("utf-8")) > MAX_BRIDGE_FRAME_BYTES:
            await websocket.close(code=4001, reason="frame_too_large")
            return
        init_frame = BridgeFrame.model_validate_json(raw_init)
    except (TimeoutError, ValueError, WebSocketDisconnect):
        with contextlib.suppress(Exception):
            await websocket.close(code=4401, reason="invalid_auth_init")
        return

    if init_frame.type != "auth.init":
        await websocket.close(code=4401, reason="expected_auth_init")
        return

    raw_ticket = str(init_frame.payload.get("ticket", "")).strip()
    consumed = await BridgeService.consume_bridge_ticket(redis, raw_ticket)
    if consumed is None:
        await websocket.close(code=4401, reason="invalid_or_expired_ticket")
        return

    async with session_factory() as db:
        user = await db.scalar(sa.select(User).where(User.id == consumed.user_id))
        session = await db.scalar(
            sa.select(UserSession).where(
                UserSession.id == consumed.session_id,
                UserSession.user_id == consumed.user_id,
            )
        )
        device = await db.scalar(
            sa.select(Device).where(
                Device.id == consumed.device_id,
                Device.user_id == consumed.user_id,
            )
        )
        now = datetime.now(UTC)
        sess_exp = as_utc(session.expires_at) if session is not None else None
        if (
            user is None
            or not user.is_active
            or user.account_status != "active"
            or session is None
            or session.revoked_at is not None
            or sess_exp is None
            or sess_exp <= now
            or device is None
            or device.status == DeviceStatus.REVOKED.value
        ):
            await websocket.close(code=4401, reason="invalid_session_or_device")
            return

        _, perms = await RBACService.get_user_roles_and_permissions(db, user.id)
        if PermissionCode.BRIDGE_CONNECT_OWN.value not in perms:
            await websocket.close(code=4403, reason="bridge_permission_denied")
            return

        nonce = secrets.token_urlsafe(24)
        challenge_frame = BridgeFrame(
            message_id=uuid.uuid4(),
            correlation_id=init_frame.correlation_id,
            type="auth.challenge",
            timestamp=datetime.now(UTC),
            payload={"nonce": nonce},
        )
        await websocket.send_text(challenge_frame.model_dump_json())

        try:
            raw_resp = await asyncio.wait_for(websocket.receive_text(), timeout=handshake_timeout)
            if len(raw_resp.encode("utf-8")) > MAX_BRIDGE_FRAME_BYTES:
                await websocket.close(code=4001, reason="frame_too_large")
                return
            resp_frame = BridgeFrame.model_validate_json(raw_resp)
        except (TimeoutError, ValueError, WebSocketDisconnect):
            with contextlib.suppress(Exception):
                await websocket.close(code=4401, reason="auth_challenge_timeout")
            return

        if (
            resp_frame.type != "auth.response"
            or resp_frame.correlation_id != init_frame.correlation_id
        ):
            await websocket.close(code=4401, reason="expected_auth_response")
            return

        sig_b64 = str(resp_frame.payload.get("signature", ""))
        if not verify_device_signature(
            device.public_key,
            nonce=nonce,
            device_id=device.id,
            ticket_hash=consumed.ticket_hash,
            signature_b64=sig_b64,
        ):
            await SecurityEventRecorder.record(
                db,
                user_id=user.id,
                event_type="bridge.auth_failed",
                severity="warning",
                metadata={"device_id": str(device.id), "reason": "bad_ed25519_signature"},
            )
            await db.commit()
            await websocket.close(code=4401, reason="invalid_device_signature")
            return

        device.status = DeviceStatus.ONLINE.value
        device.last_seen_at = datetime.now(UTC)
        await db.commit()

    device_id = consumed.device_id
    user_id = consumed.user_id
    session_id = consumed.session_id

    async def _send_text(encoded: str) -> None:
        await websocket.send_text(encoded)

    await bridge_manager.register_connection(
        device_id=device_id,
        user_id=user_id,
        session_id=session_id,
        send_text=_send_text,
        redis=redis,
    )
    ok_frame = BridgeFrame(
        message_id=uuid.uuid4(),
        correlation_id=resp_frame.correlation_id,
        type="auth.ok",
        timestamp=datetime.now(UTC),
        payload={"heartbeat_interval_seconds": settings.bridge_heartbeat_interval_seconds},
    )
    await websocket.send_text(ok_frame.model_dump_json())

    async def _heartbeat_loop() -> None:
        interval = float(settings.bridge_heartbeat_interval_seconds)
        while True:
            await asyncio.sleep(interval)
            ping = BridgeFrame(
                message_id=uuid.uuid4(),
                correlation_id=uuid.uuid4(),
                type="heartbeat.ping",
                timestamp=datetime.now(UTC),
                payload={},
            )
            await websocket.send_text(ping.model_dump_json())
            await bridge_manager.refresh_presence(device_id, redis=redis)

    async def _redis_pubsub_loop() -> None:
        if redis is None:
            return
        pubsub = redis.pubsub()
        dispatch_ch = f"{BRIDGE_DISPATCH_PREFIX}{device_id}"
        disconnect_ch = f"{BRIDGE_DISCONNECT_CHANNEL_PREFIX}{device_id}"
        await pubsub.subscribe(dispatch_ch, disconnect_ch)
        try:
            while True:
                msg = await pubsub.get_message(ignore_subscribe_messages=True, timeout=0.5)
                if not msg or msg.get("type") != "message":
                    await asyncio.sleep(0.05)
                    continue
                channel = str(msg.get("channel", ""))
                data = str(msg.get("data", ""))
                if channel == disconnect_ch:
                    await websocket.close(code=4401, reason="device_revoked")
                    return
                if channel == dispatch_ch and data:
                    await websocket.send_text(data)
        finally:
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await pubsub.unsubscribe(dispatch_ch, disconnect_ch)
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await pubsub.aclose()

    hb_task = asyncio.create_task(_heartbeat_loop())
    pubsub_task = asyncio.create_task(_redis_pubsub_loop())

    try:
        while True:
            raw_text = await websocket.receive_text()
            try:
                frame = await bridge_manager.handle_incoming_frame(
                    device_id=device_id, raw_text=raw_text, redis=redis
                )
            except (ValidationError, ValueError) as exc:
                logger.warning("bridge_invalid_frame", device_id=str(device_id), error=str(exc))
                continue
            if frame.type == "heartbeat.pong":
                await bridge_manager.refresh_presence(device_id, redis=redis)
    except (WebSocketDisconnect, asyncio.CancelledError):
        pass
    finally:
        hb_task.cancel()
        pubsub_task.cancel()
        with anyio.CancelScope(shield=True):
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await hb_task
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await pubsub_task
            with contextlib.suppress(Exception):
                await bridge_manager.unregister_connection(device_id, redis=redis)
            try:
                async with session_factory() as cleanup_db:
                    dev = await cleanup_db.scalar(sa.select(Device).where(Device.id == device_id))
                    if dev is not None and dev.status == DeviceStatus.ONLINE.value:
                        dev.status = DeviceStatus.OFFLINE.value
                        await cleanup_db.commit()
            except Exception as exc:
                logger.warning(
                    "bridge_cleanup_offline_failed",
                    device_id=str(device_id),
                    error=str(exc),
                )
