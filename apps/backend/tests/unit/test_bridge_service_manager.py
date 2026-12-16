"""Unit tests for BridgeService (Ed25519 enrollment, tickets) and BridgeConnectionManager."""

import asyncio
import base64
import json
import uuid

import fakeredis.aioredis
import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from sqlalchemy.ext.asyncio import AsyncSession

from atlas.auth.models import User
from atlas.bridge.manager import BridgeConnectionManager
from atlas.bridge.schemas import BridgeFrame
from atlas.bridge.service import BridgeService, build_bridge_auth_message, verify_device_signature
from atlas.core.config import Settings
from atlas.core.errors import (
    AuthorizationError,
    BridgeUnavailableError,
    ExecutionTimeoutError,
    ValidationError,
)
from atlas.tools.enums import WorkspaceAccessMode


def _generate_ed25519_pair() -> tuple[Ed25519PrivateKey, str]:
    priv = Ed25519PrivateKey.generate()
    pub_b64 = base64.b64encode(
        priv.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)
    ).decode("ascii")
    return priv, pub_b64


@pytest.mark.asyncio
async def test_device_enrollment_ticket_single_use_and_ed25519_challenge(
    db_session: AsyncSession,
    fake_redis: fakeredis.aioredis.FakeRedis,
    test_settings: Settings,
) -> None:
    user = User(id=uuid.uuid4(), email="bridge-user@example.com")
    db_session.add(user)
    await db_session.commit()

    priv_key, pub_b64 = _generate_ed25519_pair()
    device = await BridgeService.enroll_device(
        db_session,
        user_id=user.id,
        name="My Windows Laptop",
        platform="windows",
        public_key=pub_b64,
    )
    await db_session.commit()
    assert device.status == "offline"

    ws = await BridgeService.register_workspace(
        db_session,
        user_id=user.id,
        device_id=device.id,
        label="Project Repo",
        root_path_hash="a" * 64,
        display_path="D:/work/repo",
        access_mode=WorkspaceAccessMode.READ_WRITE,
    )
    await db_session.commit()
    assert ws.access_mode == "read_write"

    # Single-use bridge ticket + Ed25519 signature verification
    session_id = uuid.uuid4()
    raw_ticket, ttl = await BridgeService.issue_bridge_ticket(
        db_session,
        redis=fake_redis,
        user_id=user.id,
        session_id=session_id,
        device_id=device.id,
        settings=test_settings,
    )
    assert ttl == test_settings.bridge_ticket_ttl_seconds

    consumed = await BridgeService.consume_bridge_ticket(fake_redis, raw_ticket)
    assert consumed is not None
    assert consumed.device_id == device.id
    # Second consume fails (single-use GETDEL)
    assert await BridgeService.consume_bridge_ticket(fake_redis, raw_ticket) is None

    nonce = "challenge-nonce-xyz"
    msg = build_bridge_auth_message(
        nonce=nonce, device_id=device.id, ticket_hash=consumed.ticket_hash
    )
    sig_b64 = base64.b64encode(priv_key.sign(msg)).decode("ascii")
    assert verify_device_signature(
        device.public_key,
        nonce=nonce,
        device_id=device.id,
        ticket_hash=consumed.ticket_hash,
        signature_b64=sig_b64,
    )
    assert not verify_device_signature(
        device.public_key,
        nonce="wrong-nonce",
        device_id=device.id,
        ticket_hash=consumed.ticket_hash,
        signature_b64=sig_b64,
    )

    # Revoking device blocks future ticket issuance & workspace registration
    await BridgeService.revoke_device(
        db_session, user_id=user.id, device_id=device.id, redis=fake_redis
    )
    await db_session.commit()
    with pytest.raises(AuthorizationError) as rev_err:
        await BridgeService.issue_bridge_ticket(
            db_session,
            redis=fake_redis,
            user_id=user.id,
            session_id=session_id,
            device_id=device.id,
            settings=test_settings,
        )
    assert rev_err.value.code == "DEVICE_REVOKED"


@pytest.mark.asyncio
async def test_bridge_manager_dispatch_correlation_timeout_and_no_fallback(
    fake_redis: fakeredis.aioredis.FakeRedis,
) -> None:
    mgr = BridgeConnectionManager(presence_ttl_seconds=45)
    device_id = uuid.uuid4()
    user_id = uuid.uuid4()
    session_id = uuid.uuid4()

    # Offline device fails explicitly with LOCAL_DEVICE_OFFLINE (zero cloud fallback)
    with pytest.raises(BridgeUnavailableError) as offline_err:
        await mgr.dispatch_execution(
            device_id=device_id,
            execution_id=uuid.uuid4(),
            idempotency_key="idem-1",
            tool_name="fs.read",
            tool_version="1.0.0",
            workspace_id=uuid.uuid4(),
            root_path_hash="b" * 64,
            arguments={"operation": "list_dir", "relative_path": "."},
            timeout_seconds=2,
            redis=fake_redis,
        )
    assert offline_err.value.code == "LOCAL_DEVICE_OFFLINE"

    sent_frames: list[str] = []

    async def _fake_send(raw_frame: str) -> None:
        sent_frames.append(raw_frame)
        parsed = json.loads(raw_frame)
        if parsed["type"] == "exec.request":
            reply = BridgeFrame(
                message_id=uuid.uuid4(),
                correlation_id=uuid.UUID(parsed["correlation_id"]),
                type="exec.result",
                timestamp=parsed["timestamp"],
                payload={"status": "completed", "output": {"ok": True}},
            )
            asyncio.create_task(
                mgr.handle_incoming_frame(
                    device_id=device_id,
                    raw_text=reply.model_dump_json(),
                    redis=fake_redis,
                )
            )

    await mgr.register_connection(
        device_id=device_id,
        user_id=user_id,
        session_id=session_id,
        send_text=_fake_send,
        redis=fake_redis,
    )
    assert await mgr.is_device_online(device_id, redis=fake_redis) is True

    result = await mgr.dispatch_execution(
        device_id=device_id,
        execution_id=uuid.uuid4(),
        idempotency_key="idem-2",
        tool_name="fs.read",
        tool_version="1.0.0",
        workspace_id=uuid.uuid4(),
        root_path_hash="b" * 64,
        arguments={"operation": "list_dir", "relative_path": "."},
        timeout_seconds=5,
        redis=fake_redis,
    )
    assert result["type"] == "exec.result"
    assert result["payload"]["output"] == {"ok": True}

    # Timeout triggers exec.cancel and ExecutionTimeoutError
    silent_frames: list[str] = []

    async def _silent_send(raw_frame: str) -> None:
        silent_frames.append(raw_frame)

    await mgr.register_connection(
        device_id=device_id,
        user_id=user_id,
        session_id=session_id,
        send_text=_silent_send,
        redis=fake_redis,
    )
    with pytest.raises(ExecutionTimeoutError):
        await mgr.dispatch_execution(
            device_id=device_id,
            execution_id=uuid.uuid4(),
            idempotency_key="idem-3",
            tool_name="fs.read",
            tool_version="1.0.0",
            workspace_id=uuid.uuid4(),
            root_path_hash="b" * 64,
            arguments={"operation": "read_file", "relative_path": "a.txt"},
            timeout_seconds=1,
            redis=fake_redis,
        )
    assert any(json.loads(f)["type"] == "exec.cancel" for f in silent_frames)


@pytest.mark.asyncio
async def test_bridge_manager_rejects_cross_device_spoof_and_unblocks_disconnect(
    fake_redis: fakeredis.aioredis.FakeRedis,
) -> None:
    mgr = BridgeConnectionManager(presence_ttl_seconds=45)
    victim_device = uuid.uuid4()
    attacker_device = uuid.uuid4()
    user_id = uuid.uuid4()
    victim_sent: list[str] = []

    async def _victim_send(raw_frame: str) -> None:
        victim_sent.append(raw_frame)

    await mgr.register_connection(
        device_id=victim_device,
        user_id=user_id,
        session_id=uuid.uuid4(),
        send_text=_victim_send,
        redis=fake_redis,
    )

    dispatch_task = asyncio.create_task(
        mgr.dispatch_execution(
            device_id=victim_device,
            execution_id=uuid.uuid4(),
            idempotency_key="idem-spoof",
            tool_name="fs.read",
            tool_version="1.0.0",
            workspace_id=uuid.uuid4(),
            root_path_hash="b" * 64,
            arguments={"operation": "list_dir", "relative_path": "."},
            timeout_seconds=5,
            redis=fake_redis,
        )
    )
    await asyncio.sleep(0.05)
    assert len(victim_sent) == 1
    corr_id = uuid.UUID(json.loads(victim_sent[0])["correlation_id"])

    spoof_reply = BridgeFrame(
        message_id=uuid.uuid4(),
        correlation_id=corr_id,
        type="exec.result",
        timestamp="2026-12-15T00:00:00Z",
        payload={"status": "completed", "output": {"spoofed": True}},
    )
    with pytest.raises(ValidationError) as spoof_err:
        await mgr.handle_incoming_frame(
            device_id=attacker_device,
            raw_text=spoof_reply.model_dump_json(),
            redis=fake_redis,
        )
    assert spoof_err.value.code == "BRIDGE_CORRELATION_MISMATCH"
    assert not dispatch_task.done()

    # Unregistering the victim device immediately fails the in-flight dispatch cleanly
    await mgr.unregister_connection(victim_device, redis=fake_redis)
    with pytest.raises(BridgeUnavailableError) as disc_err:
        await dispatch_task
    assert disc_err.value.code == "LOCAL_DEVICE_OFFLINE"
