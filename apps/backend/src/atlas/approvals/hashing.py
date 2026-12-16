"""Canonical SHA-256 action_hash computation for human approval integrity."""

import uuid

from atlas.execution.crypto import canonicalize_json, compute_sha256_hex
from atlas.execution.models import Execution


def compute_action_hash(
    *,
    user_id: uuid.UUID,
    execution_id: uuid.UUID,
    tool_name: str,
    tool_version: str,
    resolved_target: str,
    device_id: uuid.UUID | None,
    workspace_id: uuid.UUID | None,
    input_hash: str,
    risk_class: str,
) -> str:
    """Compute a deterministic SHA-256 digest binding an approval to exact execution parameters."""
    payload = {
        "schema_version": 1,
        "user_id": str(user_id),
        "execution_id": str(execution_id),
        "tool_name": tool_name,
        "tool_version": tool_version,
        "resolved_target": resolved_target,
        "device_id": str(device_id) if device_id is not None else None,
        "workspace_id": str(workspace_id) if workspace_id is not None else None,
        "input_hash": input_hash,
        "risk_class": risk_class,
    }
    return compute_sha256_hex(canonicalize_json(payload))


def compute_execution_action_hash(execution: Execution) -> str:
    """Recompute the canonical `action_hash` directly from a persisted `Execution` record."""
    return compute_action_hash(
        user_id=execution.user_id,
        execution_id=execution.id,
        tool_name=execution.tool_name,
        tool_version=execution.tool_version,
        resolved_target=execution.execution_location,
        device_id=execution.device_id,
        workspace_id=execution.workspace_id,
        input_hash=execution.input_hash,
        risk_class=execution.risk_class,
    )
