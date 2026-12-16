"""Desktop device enrollment, workspace authorization, and Ed25519 bridge authentication."""

import base64
import hashlib
import json
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime

import sqlalchemy as sa
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from cryptography.hazmat.primitives.serialization import (
    Encoding,
    PublicFormat,
    load_pem_public_key,
)
from redis.asyncio import Redis
from sqlalchemy.ext.asyncio import AsyncSession

from atlas.audit.service import AuditService
from atlas.auth.security import generate_opaque_token, hash_token
from atlas.bridge.models import Device, UserWorkspace
from atlas.core.config import Settings
from atlas.core.errors import AuthorizationError, ConflictError, NotFoundError, ValidationError
from atlas.tools.enums import DeviceStatus, WorkspaceAccessMode
from atlas.users.events import SecurityEventRecorder

BRIDGE_TICKET_PREFIX = "bridge:ticket:"
BRIDGE_DISCONNECT_CHANNEL_PREFIX = "bridge:disconnect:"


@dataclass(frozen=True)
class ConsumedBridgeTicket:
    user_id: uuid.UUID
    session_id: uuid.UUID
    device_id: uuid.UUID
    ticket_hash: str


def parse_ed25519_public_key(raw_key: str) -> tuple[Ed25519PublicKey, str, str]:
    """Parse PEM or base64 Ed25519 public key into `(key_obj, canonical_b64, sha256)`."""
    cleaned = raw_key.strip()
    key_obj: Ed25519PublicKey
    if cleaned.startswith("-----BEGIN "):
        try:
            loaded = load_pem_public_key(cleaned.encode("utf-8"))
        except Exception as exc:
            raise ValidationError(
                message="Invalid PEM Ed25519 public key.",
                code="INVALID_DEVICE_KEY",
            ) from exc
        if not isinstance(loaded, Ed25519PublicKey):
            raise ValidationError(
                message="Device public key must use Ed25519.",
                code="INVALID_DEVICE_KEY",
            )
        key_obj = loaded
    else:
        try:
            raw_bytes = base64.b64decode(cleaned, validate=True)
            key_obj = Ed25519PublicKey.from_public_bytes(raw_bytes)
        except Exception as exc:
            raise ValidationError(
                message="Invalid base64 Ed25519 public key.",
                code="INVALID_DEVICE_KEY",
            ) from exc

    raw_pub = key_obj.public_bytes(Encoding.Raw, PublicFormat.Raw)
    canonical_b64 = base64.b64encode(raw_pub).decode("ascii")
    fingerprint = hashlib.sha256(raw_pub).hexdigest()
    return key_obj, canonical_b64, fingerprint


def build_bridge_auth_message(*, nonce: str, device_id: uuid.UUID, ticket_hash: str) -> bytes:
    """Canonical challenge payload signed by the desktop device's Ed25519 private key."""
    return f"atlas-bridge-auth:v1:{nonce}:{device_id}:{ticket_hash}".encode()


def verify_device_signature(
    public_key_str: str,
    *,
    nonce: str,
    device_id: uuid.UUID,
    ticket_hash: str,
    signature_b64: str,
) -> bool:
    """Verify Ed25519 challenge signature for an enrolled desktop device."""
    try:
        key_obj, _, _ = parse_ed25519_public_key(public_key_str)
        sig_bytes = base64.b64decode(signature_b64.strip(), validate=True)
        message = build_bridge_auth_message(
            nonce=nonce, device_id=device_id, ticket_hash=ticket_hash
        )
        key_obj.verify(sig_bytes, message)
        return True
    except (ValidationError, InvalidSignature, ValueError):
        return False


class BridgeService:
    """Manages desktop device identities, authorized workspaces, and single-use WS tickets."""

    @staticmethod
    async def enroll_device(
        db: AsyncSession,
        *,
        user_id: uuid.UUID,
        name: str,
        platform: str,
        public_key: str,
        ip_address: str | None = None,
        user_agent: str | None = None,
    ) -> Device:
        _, canonical_b64, fingerprint = parse_ed25519_public_key(public_key)
        existing = await db.scalar(
            sa.select(Device).where(
                Device.user_id == user_id,
                Device.key_fingerprint == fingerprint,
            )
        )
        if existing is not None:
            if existing.status == DeviceStatus.REVOKED.value:
                raise ConflictError(
                    message="This device key has been revoked; generate a new keypair.",
                    code="DEVICE_REVOKED",
                )
            existing.name = name.strip()
            existing.platform = platform
            await db.flush()
            return existing

        device = Device(
            user_id=user_id,
            name=name.strip(),
            platform=platform,
            public_key=canonical_b64,
            key_fingerprint=fingerprint,
            status=DeviceStatus.OFFLINE.value,
        )
        db.add(device)
        await db.flush()
        await AuditService.record(
            db,
            "device.enrolled",
            user_id=user_id,
            resource_type="device",
            resource_id=device.id,
            ip_address=ip_address,
            user_agent=user_agent,
            metadata={"platform": platform, "fingerprint": fingerprint},
        )
        return device

    @staticmethod
    async def list_devices(db: AsyncSession, *, user_id: uuid.UUID) -> list[Device]:
        return list(
            (
                await db.scalars(
                    sa.select(Device)
                    .where(Device.user_id == user_id)
                    .order_by(Device.created_at.desc())
                )
            ).all()
        )

    @staticmethod
    async def revoke_device(
        db: AsyncSession,
        *,
        user_id: uuid.UUID,
        device_id: uuid.UUID,
        redis: Redis | None = None,
        ip_address: str | None = None,
        user_agent: str | None = None,
    ) -> Device:
        device = await db.scalar(
            sa.select(Device)
            .where(Device.id == device_id, Device.user_id == user_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if device is None:
            raise NotFoundError(message="Device not found.", code="DEVICE_NOT_FOUND")

        now = datetime.now(UTC)
        device.status = DeviceStatus.REVOKED.value
        device.revoked_at = now
        await AuditService.record(
            db,
            "device.revoked",
            user_id=user_id,
            resource_type="device",
            resource_id=device.id,
            ip_address=ip_address,
            user_agent=user_agent,
        )
        await SecurityEventRecorder.record(
            db,
            user_id=user_id,
            event_type="device.revoked",
            severity="warning",
            ip_address=ip_address,
            user_agent=user_agent,
            metadata={"device_id": str(device.id), "name": device.name},
        )
        await db.flush()
        if redis is not None:
            await redis.publish(
                f"{BRIDGE_DISCONNECT_CHANNEL_PREFIX}{device.id}",
                json.dumps({"reason": "device_revoked"}),
            )
            await redis.delete(f"bridge:online:{device.id}")
        return device

    @staticmethod
    async def register_workspace(
        db: AsyncSession,
        *,
        user_id: uuid.UUID,
        device_id: uuid.UUID,
        label: str,
        root_path_hash: str,
        display_path: str,
        access_mode: WorkspaceAccessMode,
        ip_address: str | None = None,
        user_agent: str | None = None,
    ) -> UserWorkspace:
        device = await db.scalar(
            sa.select(Device).where(Device.id == device_id, Device.user_id == user_id)
        )
        if device is None:
            raise NotFoundError(message="Target device not found.", code="DEVICE_NOT_FOUND")
        if device.status == DeviceStatus.REVOKED.value:
            raise AuthorizationError(
                message="Cannot register a workspace on a revoked device.",
                code="DEVICE_REVOKED",
            )

        existing = await db.scalar(
            sa.select(UserWorkspace).where(
                UserWorkspace.user_id == user_id,
                UserWorkspace.device_id == device_id,
                UserWorkspace.root_path_hash == root_path_hash,
            )
        )
        if existing is not None:
            existing.label = label.strip()
            existing.display_path = display_path.strip()
            existing.access_mode = access_mode.value
            existing.is_active = True
            await db.flush()
            return existing

        workspace = UserWorkspace(
            user_id=user_id,
            device_id=device_id,
            label=label.strip(),
            root_path_hash=root_path_hash,
            display_path=display_path.strip(),
            access_mode=access_mode.value,
            is_active=True,
        )
        db.add(workspace)
        await db.flush()
        await AuditService.record(
            db,
            "workspace.authorized",
            user_id=user_id,
            resource_type="workspace",
            resource_id=workspace.id,
            ip_address=ip_address,
            user_agent=user_agent,
            metadata={
                "device_id": str(device_id),
                "access_mode": access_mode.value,
                "root_path_hash": root_path_hash,
            },
        )
        return workspace

    @staticmethod
    async def list_workspaces(
        db: AsyncSession, *, user_id: uuid.UUID, active_only: bool = True
    ) -> list[UserWorkspace]:
        stmt = sa.select(UserWorkspace).where(UserWorkspace.user_id == user_id)
        if active_only:
            stmt = stmt.where(UserWorkspace.is_active.is_(True))
        stmt = stmt.order_by(UserWorkspace.created_at.desc())
        return list((await db.scalars(stmt)).all())

    @staticmethod
    async def deactivate_workspace(
        db: AsyncSession,
        *,
        user_id: uuid.UUID,
        workspace_id: uuid.UUID,
        ip_address: str | None = None,
        user_agent: str | None = None,
    ) -> UserWorkspace:
        ws = await db.scalar(
            sa.select(UserWorkspace).where(
                UserWorkspace.id == workspace_id,
                UserWorkspace.user_id == user_id,
            )
        )
        if ws is None:
            raise NotFoundError(message="Workspace not found.", code="WORKSPACE_NOT_FOUND")
        ws.is_active = False
        await AuditService.record(
            db,
            "workspace.deactivated",
            user_id=user_id,
            resource_type="workspace",
            resource_id=ws.id,
            ip_address=ip_address,
            user_agent=user_agent,
        )
        await db.flush()
        return ws

    @staticmethod
    async def issue_bridge_ticket(
        db: AsyncSession,
        *,
        redis: Redis,
        user_id: uuid.UUID,
        session_id: uuid.UUID,
        device_id: uuid.UUID,
        settings: Settings,
    ) -> tuple[str, int]:
        """Issue a short-lived single-use opaque ticket for outbound bridge WebSocket auth."""
        device = await db.scalar(
            sa.select(Device).where(Device.id == device_id, Device.user_id == user_id)
        )
        if device is None:
            raise NotFoundError(message="Device not found.", code="DEVICE_NOT_FOUND")
        if device.status == DeviceStatus.REVOKED.value:
            raise AuthorizationError(message="Device has been revoked.", code="DEVICE_REVOKED")

        raw_ticket = generate_opaque_token(32)
        ticket_hash = hash_token(raw_ticket)
        payload = json.dumps(
            {
                "user_id": str(user_id),
                "session_id": str(session_id),
                "device_id": str(device_id),
                "ticket_hash": ticket_hash,
            }
        )
        await redis.set(
            f"{BRIDGE_TICKET_PREFIX}{ticket_hash}",
            payload,
            ex=settings.bridge_ticket_ttl_seconds,
        )
        return raw_ticket, settings.bridge_ticket_ttl_seconds

    @staticmethod
    async def consume_bridge_ticket(
        redis: Redis, raw_ticket: str
    ) -> ConsumedBridgeTicket | None:
        """Atomically consume a single-use bridge ticket via Redis GETDEL."""
        if not raw_ticket.strip():
            return None
        ticket_hash = hash_token(raw_ticket.strip())
        raw_payload = await redis.getdel(f"{BRIDGE_TICKET_PREFIX}{ticket_hash}")
        if not raw_payload:
            return None
        data = json.loads(raw_payload)
        return ConsumedBridgeTicket(
            user_id=uuid.UUID(data["user_id"]),
            session_id=uuid.UUID(data["session_id"]),
            device_id=uuid.UUID(data["device_id"]),
            ticket_hash=str(data["ticket_hash"]),
        )
