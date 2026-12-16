"""Shared Milestone 3 enumerations for tools, execution, policy, approvals, and bridge."""

from enum import StrEnum


class RiskClass(StrEnum):
    LOW = "low"
    MEDIUM = "medium"
    HIGH = "high"
    CRITICAL = "critical"


class ExecutionTarget(StrEnum):
    REMOTE = "remote"
    SANDBOX_PYTHON = "sandbox_python"
    SANDBOX_TERMINAL = "sandbox_terminal"
    LOCAL_DESKTOP = "local_desktop"


class DataClassification(StrEnum):
    PUBLIC = "public"
    INTERNAL = "internal"
    CONFIDENTIAL = "confidential"
    LOCAL_PRIVATE = "local_private"


class ToolAvailability(StrEnum):
    AVAILABLE = "available"
    DEGRADED = "degraded"
    DISABLED = "disabled"


class ExecutionStatus(StrEnum):
    CREATED = "created"
    EVALUATING = "evaluating"
    AWAITING_APPROVAL = "awaiting_approval"
    QUEUED = "queued"
    RUNNING = "running"
    COMPLETED = "completed"
    FAILED = "failed"
    DENIED = "denied"
    CANCELLED = "cancelled"
    TIMED_OUT = "timed_out"
    EXPIRED = "expired"


class ApprovalStatus(StrEnum):
    PENDING = "pending"
    APPROVED = "approved"
    REJECTED = "rejected"
    EXPIRED = "expired"
    CANCELLED = "cancelled"


class PolicyDecisionType(StrEnum):
    ALLOW = "allow"
    REQUIRE_APPROVAL = "require_approval"
    DENY = "deny"


class DeviceStatus(StrEnum):
    OFFLINE = "offline"
    ONLINE = "online"
    REVOKED = "revoked"


class WorkspaceAccessMode(StrEnum):
    READ_ONLY = "read_only"
    READ_WRITE = "read_write"
