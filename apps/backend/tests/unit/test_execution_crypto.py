"""Unit tests for canonical JSON, input redaction, and AES-256-GCM execution input crypto."""

import uuid

import pytest

from atlas.core.config import Settings
from atlas.execution.crypto import (
    canonicalize_json,
    compute_sha256_hex,
    decrypt_execution_input,
    encrypt_execution_input,
    redact_input_payload,
)


def test_canonicalize_json_and_sha256_are_deterministic() -> None:
    payload_a = {"b": 2, "a": {"z": True, "x": "hello"}}
    payload_b = {"a": {"x": "hello", "z": True}, "b": 2}
    bytes_a = canonicalize_json(payload_a)
    bytes_b = canonicalize_json(payload_b)
    assert bytes_a == bytes_b
    assert compute_sha256_hex(bytes_a) == compute_sha256_hex(bytes_b)


def test_encrypt_decrypt_roundtrip_and_aad_binding() -> None:
    cfg_derived = Settings(
        app_env="test",
        jwt_secret_key="test-jwt-secret-key-at-least-32-bytes-long",
    )
    cfg_explicit = Settings(
        app_env="test",
        jwt_secret_key="test-jwt-secret-key-at-least-32-bytes-long",
        execution_input_encryption_key="explicit-exec-input-key-at-least-32-bytes-long",
        execution_input_key_version="v2",
    )

    execution_id = uuid.uuid4()
    user_id = uuid.uuid4()
    payload = {"command": "echo hi", "nested": {"count": 3, "items": ["a", "b"]}}

    for cfg, expected_prefix in ((cfg_derived, "derived:v1"), (cfg_explicit, "explicit:v2")):
        blob, input_hash, key_version = encrypt_execution_input(
            payload,
            execution_id=execution_id,
            user_id=user_id,
            tool_name="terminal.execute",
            tool_version="1.0.0",
            settings=cfg,
        )
        assert key_version == expected_prefix
        assert len(blob) > 28
        decrypted = decrypt_execution_input(
            blob,
            execution_id=execution_id,
            user_id=user_id,
            tool_name="terminal.execute",
            tool_version="1.0.0",
            expected_input_hash=input_hash,
            settings=cfg,
        )
        assert decrypted == payload

    # AAD tampering & ciphertext bit-flip checks
    blob, input_hash, _ = encrypt_execution_input(
        payload,
        execution_id=execution_id,
        user_id=user_id,
        tool_name="terminal.execute",
        tool_version="1.0.0",
        settings=cfg_explicit,
    )

    # Wrong execution_id
    with pytest.raises(ValueError, match="AEAD"):
        decrypt_execution_input(
            blob,
            execution_id=uuid.uuid4(),
            user_id=user_id,
            tool_name="terminal.execute",
            tool_version="1.0.0",
            expected_input_hash=input_hash,
            settings=cfg_explicit,
        )

    # Wrong user_id
    with pytest.raises(ValueError, match="AEAD"):
        decrypt_execution_input(
            blob,
            execution_id=execution_id,
            user_id=uuid.uuid4(),
            tool_name="terminal.execute",
            tool_version="1.0.0",
            expected_input_hash=input_hash,
            settings=cfg_explicit,
        )

    # Wrong tool version
    with pytest.raises(ValueError, match="AEAD"):
        decrypt_execution_input(
            blob,
            execution_id=execution_id,
            user_id=user_id,
            tool_name="terminal.execute",
            tool_version="2.0.0",
            expected_input_hash=input_hash,
            settings=cfg_explicit,
        )

    # Wrong input hash
    with pytest.raises(ValueError, match="AEAD"):
        decrypt_execution_input(
            blob,
            execution_id=execution_id,
            user_id=user_id,
            tool_name="terminal.execute",
            tool_version="1.0.0",
            expected_input_hash="0" * 64,
            settings=cfg_explicit,
        )

    # Bit-flipped ciphertext
    tampered = bytearray(blob)
    tampered[-1] ^= 0xFF
    with pytest.raises(ValueError, match="AEAD"):
        decrypt_execution_input(
            bytes(tampered),
            execution_id=execution_id,
            user_id=user_id,
            tool_name="terminal.execute",
            tool_version="1.0.0",
            expected_input_hash=input_hash,
            settings=cfg_explicit,
        )

    # Truncated ciphertext
    with pytest.raises(ValueError, match="truncated"):
        decrypt_execution_input(
            b"short",
            execution_id=execution_id,
            user_id=user_id,
            tool_name="terminal.execute",
            tool_version="1.0.0",
            expected_input_hash=input_hash,
            settings=cfg_explicit,
        )


def test_redact_input_payload_scrubs_keys_and_secret_patterns() -> None:
    raw = {
        "url": "https://example.com/docs",
        "headers": {"Authorization": "Bearer super-secret-jwt-token-value", "Accept": "text/html"},
        "api_key": "plaintext-secret",
        "stdin": "secret-input",
        "nested": [
            {"raw_content": "private", "note": "sk-proj-1234567890abcdef"},
            {"key_pem": "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----"},
        ],
    }
    redacted = redact_input_payload(raw)
    assert redacted["url"] == "https://example.com/docs"
    assert redacted["headers"]["Authorization"] == "[REDACTED]"
    assert redacted["headers"]["Accept"] == "text/html"
    assert redacted["api_key"] == "[REDACTED]"
    assert redacted["stdin"] == "[REDACTED]"
    assert redacted["nested"][0]["raw_content"] == "[REDACTED]"
    assert redacted["nested"][0]["note"] == "[REDACTED]"
    assert redacted["nested"][1]["key_pem"] == "[REDACTED]"
