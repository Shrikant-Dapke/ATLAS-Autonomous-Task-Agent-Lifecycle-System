"use client";

import { useId, useRef, useState } from "react";
import type { TaskDetailResponse, TaskSummary } from "@atlas/shared-types";
import { AtlasApiError } from "@/lib/api-client";
import { getAvailableTaskActions } from "@/lib/task-actions";
import { ConfirmDialog } from "@/components/ui";

type TaskActionType =
  | "plan"
  | "replan"
  | "execute"
  | "retry"
  | "retry_replan"
  | "cancel";

interface ControlFeedback {
  kind: "success" | "warning" | "error";
  title: string;
  message: string;
  code?: string;
  requestId?: string;
}

export function TaskControls({
  task,
  currentUserId,
  permissions,
  onPlan,
  onExecute,
  onRetry,
  onCancel,
  onRefresh,
}: {
  task: TaskSummary;
  currentUserId: string | null | undefined;
  permissions: readonly string[] | null | undefined;
  onPlan: (replan: boolean) => Promise<TaskDetailResponse>;
  onExecute: () => Promise<TaskDetailResponse>;
  onRetry: (replan: boolean) => Promise<TaskDetailResponse>;
  onCancel: (payload: { reason?: string }) => Promise<TaskSummary>;
  onRefresh: () => Promise<unknown>;
}) {
  const reasonId = useId();
  const [cancelReason, setCancelReason] = useState("");
  const [confirmAction, setConfirmAction] = useState<TaskActionType | null>(
    null,
  );
  const [activeAction, setActiveAction] = useState<TaskActionType | null>(null);
  const [feedback, setFeedback] = useState<ControlFeedback | null>(null);
  const submittingRef = useRef(false);

  const hints = getAvailableTaskActions(task, currentUserId, permissions);
  const isSubmitting = activeAction !== null;
  const hasButtons =
    hints.canPlan ||
    hints.canReplan ||
    hints.canExecute ||
    hints.canRetry ||
    hints.canRetryWithReplan ||
    hints.canCancel;

  const submitAction = async (action: TaskActionType) => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setActiveAction(action);
    setFeedback(null);

    try {
      if (action === "plan") {
        await onPlan(false);
        setFeedback({
          kind: "success",
          title: "Plan Generated",
          message: "Review the validated execution plan before running.",
        });
      } else if (action === "replan") {
        await onPlan(true);
        setFeedback({
          kind: "success",
          title: "New Plan Revision Generated",
          message: "The updated plan is ready for review.",
        });
      } else if (action === "execute") {
        await onExecute();
        setFeedback({
          kind: "success",
          title: "Task Execution Started",
          message: "Steps have been dispatched according to autonomy policy.",
        });
      } else if (action === "retry") {
        await onRetry(false);
        setFeedback({
          kind: "success",
          title: "Retry Scheduled",
          message: "Failed steps are being retried.",
        });
      } else if (action === "retry_replan") {
        await onRetry(true);
        setFeedback({
          kind: "success",
          title: "Retry with Replan Scheduled",
          message: "A new plan revision has been generated for retry.",
        });
      } else {
        const trimmed = cancelReason.trim();
        await onCancel(trimmed.length > 0 ? { reason: trimmed } : {});
        setCancelReason("");
        setFeedback({
          kind: "success",
          title: "Task Cancelled",
          message: "Active work and pending approvals are being stopped.",
        });
      }
      setConfirmAction(null);
      await onRefresh();
    } catch (err) {
      setConfirmAction(null);
      if (err instanceof AtlasApiError) {
        const requestId =
          err.requestId && err.requestId !== "unknown"
            ? err.requestId
            : undefined;
        if (err.status === 504 && (action === "plan" || action === "replan")) {
          setFeedback({
            kind: "warning",
            title: "Planning In Progress",
            message:
              "Planning request timed out at the proxy. Refresh to check the persisted task status.",
            code: err.code,
            requestId,
          });
          void onRefresh();
        } else if (err.code === "REPLAN_BUDGET_EXCEEDED") {
          setFeedback({
            kind: "error",
            title: "Replan Budget Exceeded",
            message:
              "This task has reached its maximum allowed replan revisions.",
            code: err.code,
            requestId,
          });
          void onRefresh();
        } else {
          setFeedback({
            kind: "error",
            title:
              err.status === 409
                ? "Task State Conflict"
                : err.status === 403
                  ? "Authorization Denied"
                  : "Task Action Failed",
            message: err.message,
            code: err.code,
            requestId,
          });
          if (err.status === 409 || err.status >= 500) {
            void onRefresh();
          }
        }
      } else {
        setFeedback({
          kind: "error",
          title: "Task Action Failed",
          message:
            err instanceof Error
              ? err.message
              : "An unexpected error occurred.",
        });
      }
    } finally {
      submittingRef.current = false;
      setActiveAction(null);
    }
  };

  return (
    <section
      aria-label="Task Controls"
      className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5 space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-white">Task Lifecycle</h2>
        <span className="text-xs text-slate-400">
          Retries: {task.retry_count}/{task.max_retries} &middot; Replans:{" "}
          {task.replan_count}/{task.max_replans}
        </span>
      </div>

      {feedback && (
        <div
          role={feedback.kind === "success" ? "status" : "alert"}
          aria-live="polite"
          className={`rounded-xl border p-4 text-xs space-y-1 ${
            feedback.kind === "success"
              ? "border-emerald-700/70 bg-emerald-950/30 text-emerald-100"
              : feedback.kind === "warning"
                ? "border-amber-700/70 bg-amber-950/30 text-amber-100"
                : "border-rose-800/70 bg-rose-950/30 text-rose-100"
          }`}
        >
          <p className="font-semibold">{feedback.title}</p>
          <p>{feedback.message}</p>
          {(feedback.code || feedback.requestId) && (
            <p className="font-mono text-[11px] opacity-85">
              {feedback.code ? `Code: ${feedback.code}` : ""}
              {feedback.code && feedback.requestId ? " | " : ""}
              {feedback.requestId ? `Request ID: ${feedback.requestId}` : ""}
            </p>
          )}
        </div>
      )}

      {hints.isReadOnlyForeign && (
        <div className="rounded-xl border border-slate-700 bg-slate-950/60 p-4 text-xs text-slate-300">
          Read-only view: this task belongs to another user. Planning,
          execution, retry, and cancellation controls are restricted to the task
          owner.
        </div>
      )}

      {!hints.isReadOnlyForeign && !hasButtons && (
        <p className="text-xs text-slate-400">
          No lifecycle actions are currently available for status{" "}
          <strong className="text-slate-200">{task.status}</strong>.
        </p>
      )}

      {hasButtons && (
        <div className="flex flex-wrap items-center gap-2.5">
          {hints.canPlan && (
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => void submitAction("plan")}
              className="rounded-lg border border-cyan-500/60 bg-cyan-500/20 px-4 py-2 text-xs font-semibold text-cyan-100 hover:bg-cyan-500/30 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {activeAction === "plan" ? "Generating Plan..." : "Generate Plan"}
            </button>
          )}
          {hints.canExecute && (
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => void submitAction("execute")}
              className="rounded-lg border border-emerald-500/60 bg-emerald-600/90 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {activeAction === "execute" ? "Starting..." : "Execute Task"}
            </button>
          )}
          {hints.canRetry && (
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => void submitAction("retry")}
              className="rounded-lg border border-cyan-500/60 bg-cyan-600/20 px-4 py-2 text-xs font-medium text-cyan-200 hover:bg-cyan-600/30 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {activeAction === "retry" ? "Retrying..." : "Retry Failed Steps"}
            </button>
          )}
          {hints.canRetryWithReplan && (
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => setConfirmAction("retry_replan")}
              className="rounded-lg border border-amber-500/50 bg-amber-600/20 px-4 py-2 text-xs font-medium text-amber-200 hover:bg-amber-600/30 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {activeAction === "retry_replan"
                ? "Replanning..."
                : "Retry with Replan"}
            </button>
          )}
          {hints.canReplan && (
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => setConfirmAction("replan")}
              className="rounded-lg border border-slate-600 bg-slate-800 px-4 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {activeAction === "replan" ? "Replanning..." : "Replan"}
            </button>
          )}
          {hints.canCancel && (
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => setConfirmAction("cancel")}
              className="rounded-lg border border-rose-500/60 bg-rose-600/20 px-4 py-2 text-xs font-medium text-rose-200 hover:bg-rose-600/30 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {activeAction === "cancel" ? "Cancelling..." : "Cancel Task"}
            </button>
          )}
        </div>
      )}

      <ConfirmDialog
        open={confirmAction === "replan" || confirmAction === "retry_replan"}
        title={
          confirmAction === "retry_replan"
            ? "Retry Task with Replan"
            : "Generate New Plan Revision"
        }
        description="This consumes one replan budget unit, supersedes the current plan, and cancels any non-terminal step executions from the prior revision."
        confirmLabel={
          confirmAction === "retry_replan"
            ? "Confirm Retry with Replan"
            : "Confirm Replan"
        }
        tone="warning"
        isSubmitting={
          activeAction === "replan" || activeAction === "retry_replan"
        }
        onCancel={() => {
          if (!isSubmitting) setConfirmAction(null);
        }}
        onConfirm={() => {
          if (confirmAction) void submitAction(confirmAction);
        }}
      />

      <ConfirmDialog
        open={confirmAction === "cancel"}
        title="Cancel Task"
        description="Cancelling stops this task and cancels active sibling executions and pending approvals."
        confirmLabel="Confirm Cancellation"
        tone="danger"
        isSubmitting={activeAction === "cancel"}
        onCancel={() => {
          if (!isSubmitting) setConfirmAction(null);
        }}
        onConfirm={() => void submitAction("cancel")}
      >
        <div className="space-y-1.5">
          <label
            htmlFor={reasonId}
            className="block text-xs font-medium text-slate-300"
          >
            Cancellation reason (optional)
          </label>
          <textarea
            id={reasonId}
            rows={2}
            maxLength={500}
            disabled={isSubmitting}
            value={cancelReason}
            onChange={(e) => setCancelReason(e.target.value)}
            placeholder="Optional note recorded in the task event timeline..."
            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none disabled:opacity-50"
          />
        </div>
      </ConfirmDialog>
    </section>
  );
}
