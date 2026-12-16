"""Canonical M3-B Execution state machine and validated transition helper."""

from __future__ import annotations

from atlas.core.errors import ConflictError
from atlas.execution.models import Execution
from atlas.tools.enums import ExecutionStatus

ALLOWED_EXECUTION_TRANSITIONS: dict[ExecutionStatus, frozenset[ExecutionStatus]] = {
    ExecutionStatus.CREATED: frozenset(
        {
            ExecutionStatus.EVALUATING,
            ExecutionStatus.DENIED,
            ExecutionStatus.CANCELLED,
        }
    ),
    ExecutionStatus.EVALUATING: frozenset(
        {
            ExecutionStatus.AWAITING_APPROVAL,
            ExecutionStatus.QUEUED,
            ExecutionStatus.DENIED,
            ExecutionStatus.CANCELLED,
        }
    ),
    ExecutionStatus.AWAITING_APPROVAL: frozenset(
        {
            ExecutionStatus.QUEUED,
            ExecutionStatus.DENIED,
            ExecutionStatus.EXPIRED,
            ExecutionStatus.CANCELLED,
        }
    ),
    ExecutionStatus.QUEUED: frozenset(
        {
            ExecutionStatus.RUNNING,
            ExecutionStatus.DENIED,
            ExecutionStatus.CANCELLED,
            ExecutionStatus.EXPIRED,
            ExecutionStatus.FAILED,
        }
    ),
    ExecutionStatus.RUNNING: frozenset(
        {
            ExecutionStatus.COMPLETED,
            ExecutionStatus.FAILED,
            ExecutionStatus.TIMED_OUT,
            ExecutionStatus.CANCELLED,
            ExecutionStatus.DENIED,
        }
    ),
    ExecutionStatus.FAILED: frozenset(
        {
            ExecutionStatus.EVALUATING,
            ExecutionStatus.CANCELLED,
        }
    ),
    ExecutionStatus.TIMED_OUT: frozenset(
        {
            ExecutionStatus.EVALUATING,
            ExecutionStatus.CANCELLED,
        }
    ),
    ExecutionStatus.EXPIRED: frozenset(
        {
            ExecutionStatus.AWAITING_APPROVAL,
            ExecutionStatus.CANCELLED,
        }
    ),
    ExecutionStatus.COMPLETED: frozenset(),
    ExecutionStatus.DENIED: frozenset(),
    ExecutionStatus.CANCELLED: frozenset(),
}


def transition_execution_status(execution: Execution, target: ExecutionStatus) -> None:
    """Validate and apply an execution state transition or raise `ConflictError`."""
    current = ExecutionStatus(execution.status)
    allowed = ALLOWED_EXECUTION_TRANSITIONS.get(current, frozenset())
    if target not in allowed:
        raise ConflictError(
            message=(
                f"Invalid execution state transition from '{current.value}' to '{target.value}'."
            ),
            code="INVALID_EXECUTION_TRANSITION",
        )
    execution.status = target.value
