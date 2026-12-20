import type {
  ApprovalItem,
  ExecutionSummary,
  TaskSummary,
} from "@atlas/shared-types";
import { isApprovalOverduePending } from "./format";
import { hasPermission } from "./validation";

/**
 * Display-only action hint helpers.
 * FastAPI remains the sole authority for authorization and state transitions.
 */

export interface ApprovalActionHints {
  isOwner: boolean;
  isOverduePending: boolean;
  canApprove: boolean;
  canReject: boolean;
  canCancel: boolean;
  isReadOnlyForeign: boolean;
}

export function getAvailableApprovalActions(
  approval: Pick<ApprovalItem, "user_id" | "status" | "expires_at">,
  currentUserId: string | null | undefined,
  permissions: readonly string[] | null | undefined,
  nowMs: number = Date.now(),
): ApprovalActionHints {
  const isOwner = Boolean(currentUserId && approval.user_id === currentUserId);
  const isPending = approval.status === "pending";
  const isOverduePending = isApprovalOverduePending(
    approval.status,
    approval.expires_at,
    nowMs,
  );
  const perms = permissions ?? undefined;
  const canDecideOwn = hasPermission(perms, "approvals:decide:own");
  const canCancelAny = hasPermission(perms, "approvals:cancel:any");

  const canApprove = isOwner && isPending && !isOverduePending && canDecideOwn;
  const canReject = isOwner && isPending && !isOverduePending && canDecideOwn;
  // SUPER_ADMIN may cancel pending approvals (D4); owner may cancel pending approvals.
  const canCancel = isPending && ((isOwner && canDecideOwn) || canCancelAny);

  return {
    isOwner,
    isOverduePending,
    canApprove,
    canReject,
    canCancel,
    isReadOnlyForeign: !isOwner,
  };
}

export interface ExecutionActionHints {
  isOwner: boolean;
  isTaskManaged: boolean;
  canCancel: boolean;
  canRetry: boolean;
  canRequestReapproval: boolean;
  canDownloadArtifacts: boolean;
  isReadOnlyForeign: boolean;
}

const NON_TERMINAL_EXECUTION_STATUSES = new Set([
  "created",
  "evaluating",
  "awaiting_approval",
  "queued",
  "running",
]);

export function getAvailableExecutionActions(
  execution: Pick<ExecutionSummary, "user_id" | "task_id" | "status">,
  currentUserId: string | null | undefined,
  permissions: readonly string[] | null | undefined,
): ExecutionActionHints {
  const perms = permissions ?? undefined;
  const isOwner = Boolean(currentUserId && execution.user_id === currentUserId);
  const isTaskManaged = execution.task_id !== null;
  const canCancel =
    isOwner &&
    NON_TERMINAL_EXECUTION_STATUSES.has(execution.status) &&
    hasPermission(perms, "executions:cancel:own");
  // R6: task-linked executions must be retried/recovered via Task Detail, never directly.
  const canRetry =
    isOwner &&
    !isTaskManaged &&
    (execution.status === "failed" || execution.status === "timed_out") &&
    hasPermission(perms, "tools:execute");
  const canRequestReapproval =
    isOwner &&
    !isTaskManaged &&
    execution.status === "expired" &&
    hasPermission(perms, "approvals:decide:own");
  // F17: artifact list/download endpoints are strictly owner-only.
  const canDownloadArtifacts =
    isOwner && hasPermission(perms, "artifacts:read:own");

  return {
    isOwner,
    isTaskManaged,
    canCancel,
    canRetry,
    canRequestReapproval,
    canDownloadArtifacts,
    isReadOnlyForeign: !isOwner,
  };
}

export interface TaskActionHints {
  isOwner: boolean;
  canPlan: boolean;
  canReplan: boolean;
  canExecute: boolean;
  canCancel: boolean;
  canRetry: boolean;
  canRetryWithReplan: boolean;
  isReadOnlyForeign: boolean;
}

const CANCELLABLE_TASK_STATUSES = new Set([
  "created",
  "understanding",
  "planning",
  "ready",
  "running",
  "awaiting_approval",
  "replanning",
  "verifying",
  "failed",
]);

const REPLAN_TASK_STATUSES = new Set([
  "ready",
  "running",
  "awaiting_approval",
  "failed",
]);

export function getAvailableTaskActions(
  task: Pick<
    TaskSummary,
    "user_id" | "status" | "retry_count" | "max_retries" | "replan_count" | "max_replans" | "current_plan_id"
  >,
  currentUserId: string | null | undefined,
  permissions: readonly string[] | null | undefined,
): TaskActionHints {
  const perms = permissions ?? undefined;
  const isOwner = Boolean(currentUserId && task.user_id === currentUserId);
  const canUpdate = hasPermission(perms, "tasks:update:own");
  const canCancelPerm = hasPermission(perms, "tasks:cancel:own");
  const canExecuteTool = hasPermission(perms, "tools:execute");
  const hasRetryBudget = task.retry_count < task.max_retries;
  const hasReplanBudget = task.replan_count < task.max_replans;

  return {
    isOwner,
    canPlan: isOwner && canUpdate && task.status === "created",
    canReplan:
      isOwner &&
      canUpdate &&
      hasReplanBudget &&
      REPLAN_TASK_STATUSES.has(task.status),
    canExecute:
      isOwner &&
      canUpdate &&
      canExecuteTool &&
      Boolean(task.current_plan_id) &&
      (task.status === "ready" || task.status === "running"),
    canCancel:
      isOwner && canCancelPerm && CANCELLABLE_TASK_STATUSES.has(task.status),
    canRetry:
      isOwner &&
      canUpdate &&
      canExecuteTool &&
      task.status === "failed" &&
      Boolean(task.current_plan_id) &&
      hasRetryBudget,
    canRetryWithReplan:
      isOwner &&
      canUpdate &&
      task.status === "failed" &&
      hasRetryBudget &&
      hasReplanBudget,
    isReadOnlyForeign: !isOwner,
  };
}
