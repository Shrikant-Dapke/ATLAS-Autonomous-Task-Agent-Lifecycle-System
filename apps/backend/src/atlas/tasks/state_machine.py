"""Task lifecycle state machine implementing Blueprint Section 8.1 & 8.2 rules."""

from __future__ import annotations

from atlas.core.errors import ConflictError
from atlas.tasks.enums import TaskStatus
from atlas.tasks.models import Task

ALLOWED_TASK_TRANSITIONS: dict[TaskStatus, frozenset[TaskStatus]] = {
    TaskStatus.CREATED: frozenset(
        {
            TaskStatus.UNDERSTANDING,
            TaskStatus.PLANNING,
            TaskStatus.CANCELLED,
            TaskStatus.FAILED,
        }
    ),
    TaskStatus.UNDERSTANDING: frozenset(
        {
            TaskStatus.PLANNING,
            TaskStatus.FAILED,
            TaskStatus.CANCELLED,
        }
    ),
    TaskStatus.PLANNING: frozenset(
        {
            TaskStatus.READY,
            TaskStatus.AWAITING_APPROVAL,
            TaskStatus.FAILED,
            TaskStatus.CANCELLED,
        }
    ),
    TaskStatus.AWAITING_APPROVAL: frozenset(
        {
            TaskStatus.RUNNING,
            TaskStatus.AWAITING_APPROVAL,
            TaskStatus.REPLANNING,
            TaskStatus.FAILED,
            TaskStatus.CANCELLED,
            TaskStatus.EXPIRED,
        }
    ),
    TaskStatus.READY: frozenset(
        {
            TaskStatus.UNDERSTANDING,
            TaskStatus.REPLANNING,
            TaskStatus.RUNNING,
            TaskStatus.AWAITING_APPROVAL,
            TaskStatus.FAILED,
            TaskStatus.CANCELLED,
        }
    ),
    TaskStatus.RUNNING: frozenset(
        {
            TaskStatus.RUNNING,
            TaskStatus.AWAITING_APPROVAL,
            TaskStatus.REPLANNING,
            TaskStatus.VERIFYING,
            TaskStatus.FAILED,
            TaskStatus.CANCELLED,
            TaskStatus.EXPIRED,
        }
    ),
    TaskStatus.REPLANNING: frozenset(
        {
            TaskStatus.UNDERSTANDING,
            TaskStatus.PLANNING,
            TaskStatus.READY,
            TaskStatus.FAILED,
            TaskStatus.CANCELLED,
        }
    ),
    TaskStatus.VERIFYING: frozenset(
        {
            TaskStatus.COMPLETED,
            TaskStatus.RUNNING,
            TaskStatus.FAILED,
            TaskStatus.CANCELLED,
        }
    ),
    TaskStatus.FAILED: frozenset(
        {
            TaskStatus.READY,
            TaskStatus.REPLANNING,
            TaskStatus.UNDERSTANDING,
            TaskStatus.CANCELLED,
        }
    ),
    # Terminal states: completed, cancelled, expired never silently return to running.
    TaskStatus.COMPLETED: frozenset(),
    TaskStatus.CANCELLED: frozenset(),
    TaskStatus.EXPIRED: frozenset(),
}


def transition_task_status(task: Task, target: TaskStatus) -> None:
    """Validate and apply a canonical TaskStatus transition or raise `ConflictError`."""
    current = TaskStatus(task.status)
    allowed = ALLOWED_TASK_TRANSITIONS.get(current, frozenset())
    if target not in allowed:
        raise ConflictError(
            message=f"Invalid task state transition from '{current.value}' to '{target.value}'.",
            code="INVALID_TASK_TRANSITION",
        )
    task.status = target.value
