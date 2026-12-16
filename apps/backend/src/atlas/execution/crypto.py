"""Canonical JSON hashing, secret redaction, and AES-256-GCM execution input encryption."""

import hashlib
import hmac
import json
import os
import re
import uuid
from typing import Any

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from atlas.core.config import Settings
from atlas.core.logging import SENSITIVE_KEYS

_NONCE_BYTES = 12
_MIN_CIPHERTEXT_BYTES = _NONCE_BYTES + 16  # 12-byte nonce + 16-byte GCM tag

_SECRET_VALUE_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"Bearer\s+[A-Za-z0-9._~+/=-]{8,}", re.IGNORECASE),
    re.compile(r"\b(sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{16,}|AIza[A-Za-z0-9_-]{16,}|re_[A-Za-z0-9_-]{12,})\b"),
    re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----"),
)


def canonicalize_json(payload: dict[str, Any]) -> bytes:
    """Serialize `payload` into deterministic UTF-8 canonical JSON bytes."""
    return json.dumps(
        payload,
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
        allow_nan=False,
    ).encode("utf-8")


def compute_sha256_hex(data: bytes) -> str:
    """Compute SHA-256 hex digest of raw bytes."""
    return hashlib.sha256(data).hexdigest()


def _scrub_string(value: str) -> str:
    for pattern in _SECRET_VALUE_PATTERNS:
        if pattern.search(value):
            return "[REDACTED]"
    return value


def redact_input_payload(payload: Any) -> Any:
    """Recursively redact sensitive keys and secret-like string values for safe DB/log views."""
    if isinstance(payload, dict):
        return {
            key: (
                "[REDACTED]"
                if str(key).lower() in SENSITIVE_KEYS
                else redact_input_payload(val)
            )
            for key, val in payload.items()
        }
    if isinstance(payload, list):
        return [redact_input_payload(item) for item in payload]
    if isinstance(payload, str):
        return _scrub_string(payload)
    return payload


def build_input_aad(
    *,
    execution_id: uuid.UUID,
    user_id: uuid.UUID,
    tool_name: str,
    tool_version: str,
    input_hash: str,
) -> bytes:
    """Build domain-separated AAD binding ciphertext to execution, owner, tool, and hash."""
    return (
        f"atlas:exec-input:v1:{execution_id}:{user_id}:{tool_name}:{tool_version}:{input_hash}"
    ).encode()


def build_step_input_aad(
    *,
    step_id: uuid.UUID,
    task_id: uuid.UUID,
    user_id: uuid.UUID,
    tool_name: str,
    tool_version: str,
    input_hash: str,
) -> bytes:
    """Build domain-separated AAD binding ciphertext to task step, task, owner, tool & hash."""
    return (
        f"atlas:step-input:v1:{step_id}:{task_id}:{user_id}:{tool_name}:{tool_version}:"
        f"{input_hash}"
    ).encode()


def _encrypt_with_aad(
    canonical_bytes: bytes,
    *,
    aad: bytes,
    settings: Settings,
) -> tuple[bytes, str]:
    key, key_version = settings.get_execution_input_key_material()
    nonce = os.urandom(_NONCE_BYTES)
    ciphertext = AESGCM(key).encrypt(nonce, canonical_bytes, aad)
    return nonce + ciphertext, key_version


def _decrypt_with_aad(
    ciphertext_blob: bytes,
    *,
    aad: bytes,
    expected_input_hash: str,
    settings: Settings,
) -> dict[str, Any]:
    if len(ciphertext_blob) < _MIN_CIPHERTEXT_BYTES:
        raise ValueError("Execution input ciphertext is malformed or truncated.")

    nonce = ciphertext_blob[:_NONCE_BYTES]
    ciphertext = ciphertext_blob[_NONCE_BYTES:]
    key, _ = settings.get_execution_input_key_material()
    try:
        plaintext = AESGCM(key).decrypt(nonce, ciphertext, aad)
    except InvalidTag as exc:
        raise ValueError("Execution input ciphertext failed AEAD authentication.") from exc

    actual_hash = compute_sha256_hex(plaintext)
    if not hmac.compare_digest(actual_hash, expected_input_hash):
        raise ValueError("Decrypted execution input hash mismatch.")

    parsed = json.loads(plaintext.decode("utf-8"))
    if not isinstance(parsed, dict):
        raise ValueError("Decrypted execution input payload must be a JSON object.")
    return parsed


def encrypt_execution_input(
    payload: dict[str, Any],
    *,
    execution_id: uuid.UUID,
    user_id: uuid.UUID,
    tool_name: str,
    tool_version: str,
    settings: Settings,
) -> tuple[bytes, str, str]:
    """Canonicalize, hash, and AES-256-GCM encrypt execution input arguments.

    Returns `(ciphertext_blob, input_hash, key_version)`.
    """
    canonical_bytes = canonicalize_json(payload)
    input_hash = compute_sha256_hex(canonical_bytes)
    aad = build_input_aad(
        execution_id=execution_id,
        user_id=user_id,
        tool_name=tool_name,
        tool_version=tool_version,
        input_hash=input_hash,
    )
    blob, key_version = _encrypt_with_aad(canonical_bytes, aad=aad, settings=settings)
    return blob, input_hash, key_version


def decrypt_execution_input(
    ciphertext_blob: bytes,
    *,
    execution_id: uuid.UUID,
    user_id: uuid.UUID,
    tool_name: str,
    tool_version: str,
    expected_input_hash: str,
    settings: Settings,
) -> dict[str, Any]:
    """Decrypt and integrity-verify persisted execution input arguments."""
    aad = build_input_aad(
        execution_id=execution_id,
        user_id=user_id,
        tool_name=tool_name,
        tool_version=tool_version,
        input_hash=expected_input_hash,
    )
    return _decrypt_with_aad(
        ciphertext_blob, aad=aad, expected_input_hash=expected_input_hash, settings=settings
    )


def encrypt_step_input(
    payload: dict[str, Any],
    *,
    step_id: uuid.UUID,
    task_id: uuid.UUID,
    user_id: uuid.UUID,
    tool_name: str,
    tool_version: str,
    settings: Settings,
) -> tuple[bytes, str, str]:
    """Canonicalize, hash, and AES-256-GCM encrypt planned task-step input arguments."""
    canonical_bytes = canonicalize_json(payload)
    input_hash = compute_sha256_hex(canonical_bytes)
    aad = build_step_input_aad(
        step_id=step_id,
        task_id=task_id,
        user_id=user_id,
        tool_name=tool_name,
        tool_version=tool_version,
        input_hash=input_hash,
    )
    blob, key_version = _encrypt_with_aad(canonical_bytes, aad=aad, settings=settings)
    return blob, input_hash, key_version


def decrypt_step_input(
    ciphertext_blob: bytes,
    *,
    step_id: uuid.UUID,
    task_id: uuid.UUID,
    user_id: uuid.UUID,
    tool_name: str,
    tool_version: str,
    expected_input_hash: str,
    settings: Settings,
) -> dict[str, Any]:
    """Decrypt and integrity-verify persisted task-step input arguments."""
    aad = build_step_input_aad(
        step_id=step_id,
        task_id=task_id,
        user_id=user_id,
        tool_name=tool_name,
        tool_version=tool_version,
        input_hash=expected_input_hash,
    )
    return _decrypt_with_aad(
        ciphertext_blob, aad=aad, expected_input_hash=expected_input_hash, settings=settings
    )
