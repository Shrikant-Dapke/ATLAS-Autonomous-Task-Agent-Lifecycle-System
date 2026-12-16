"""Deterministic action risk classification for ATLAS M3-C."""

from __future__ import annotations

import re
from typing import Any

from atlas.tools.base import ToolDefinition
from atlas.tools.enums import DataClassification, ExecutionTarget, RiskClass

RISK_ORDER: dict[RiskClass, int] = {
    RiskClass.LOW: 0,
    RiskClass.MEDIUM: 1,
    RiskClass.HIGH: 2,
    RiskClass.CRITICAL: 3,
}

_DESTRUCTIVE_CMD_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"\brm\s+-[a-z]*r[a-z]*f\b", re.IGNORECASE),
    re.compile(r"\brm\s+-rf\b", re.IGNORECASE),
    re.compile(r"\bmkfs(?:\.[a-z0-9]+)?\b", re.IGNORECASE),
    re.compile(r"\bdd\s+if=", re.IGNORECASE),
    re.compile(r":\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:", re.IGNORECASE),
    re.compile(r"\bchmod\s+-r\s+777\b", re.IGNORECASE),
    re.compile(r"\b(shutdown|reboot|poweroff|halt)\b", re.IGNORECASE),
    re.compile(r">\s*/dev/(sd|nvme|vd|hd)", re.IGNORECASE),
)

_ELEVATED_PYTHON_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"\bctypes\b"),
    re.compile(r"/proc/"),
    re.compile(r"\bsubprocess\b"),
)


def _escalate(current: RiskClass, minimum: RiskClass) -> RiskClass:
    return minimum if RISK_ORDER[minimum] > RISK_ORDER[current] else current


def classify_risk(
    tool: ToolDefinition,
    arguments: dict[str, Any],
    resolved_target: ExecutionTarget,
    data_classification: DataClassification,
) -> tuple[RiskClass, list[str]]:
    """Classify effective action risk monotonically from tool, payload, target, and data."""
    risk = tool.default_risk_class
    reasons: list[str] = [f"BASE_RISK_{risk.value.upper()}"]

    if tool.name == "fs.write" and arguments.get("mode") == "overwrite":
        risk = _escalate(risk, RiskClass.HIGH)
        reasons.append("FS_WRITE_OVERWRITE")

    if tool.name == "terminal.execute":
        command = str(arguments.get("command", ""))
        if any(pattern.search(command) for pattern in _DESTRUCTIVE_CMD_PATTERNS):
            risk = _escalate(risk, RiskClass.CRITICAL)
            reasons.append("DESTRUCTIVE_COMMAND_PATTERN")

    if tool.name == "python.execute":
        code = str(arguments.get("code", ""))
        if len(code) > 16_384 or any(p.search(code) for p in _ELEVATED_PYTHON_PATTERNS):
            risk = _escalate(risk, RiskClass.HIGH)
            reasons.append("ELEVATED_SCRIPT_RISK")

    if (
        data_classification == DataClassification.CONFIDENTIAL
        and resolved_target == ExecutionTarget.REMOTE
    ):
        risk = _escalate(risk, RiskClass.HIGH)
        reasons.append("CONFIDENTIAL_REMOTE_EGRESS")

    return risk, reasons
