"use client";

import Link from "next/link";
import { useId, useRef, useState } from "react";
import type { ApprovalItem, ExecutionSummary } from "@atlas/shared-types";
import { AtlasApiError } from "@/lib/api-client";
import { formatDateTime, formatDurationBetween } from "@/lib/format";
import { getAvailableExecutionActions } from "@/lib/task-actions";
import {
  ConfirmDialog,
  HashChip,
  JsonTextViewer,
  RiskBadge,
  StatusBadge,
} from "@/components/ui";

type ExecutionAction = "cancel" | "retry" | "reapproval";

interface ActionFeedback {
  kind: "success" | "error";
  title: string;
  message: string;
  code?: string;
  requestId?: string;
  approvalId?: string;
}

export function ExecutionOverview({
  execution,
  currentUserId,
  permissions,
  onCancel,
  onRetry,
  onRequestReapproval,
  onRefresh,
}: {
  execution: ExecutionSummary;
  currentUserId: string | null | undefined;
  permissions: readonly string[] | null | undefined;
  onCancel: (payload: { reason?: string }) => Promise<ExecutionSummary>;
  onRetry: () => Promise<ExecutionSummary>;
  onRequestReapproval: () => Promise<ApprovalItem>;
  onRefresh: () => Promise<unknown>;
}) {
  const reasonId = useId();
  const [cancelReason, setCancelReason] = useState("");
  const [confirmAction, setConfirmAction] = useState<ExecutionAction | null>(
    null,
  );
  const [activeAction, setActiveAction] = useState<ExecutionAction | null>(
    null,
  );
  const [feedback, setFeedback] = useState<ActionFeedback | null>(null);
  const submittingRef = useRef(false);

  const hints = getAvailableExecutionActions(
    execution,
    currentUserId,
    permissions,
  );
  const isSubmitting = activeAction !== null;
  const hasActionButtons =
    hints.canCancel || hints.canRetry || hints.canRequestReapproval;

  const submitAction = async (action: ExecutionAction) => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setActiveAction(action);
    setFeedback(null);

    try {
      if (action === "cancel") {
        const trimmed = cancelReason.trim();
        await onCancel(trimmed.length > 0 ? { reason: trimmed } : {});
        setCancelReason("");
        setConfirmAction(null);
        setFeedback({
          kind: "success",
          title: "Execution Cancelled",
          message: "The cancellation request was recorded.",
        });
      } else if (action === "retry") {
        await onRetry();
        setConfirmAction(null);
        setFeedback({
          kind: "success",
          title: "Execution Retry Submitted",
          message: "A new execution attempt has been scheduled.",
        });
      } else {
        const approval = await onRequestReapproval();
        setConfirmAction(null);
        setFeedback({
          kind: "success",
          title: "Re-approval Requested",
          message: "Review and authorize the new pending approval request.",
          approvalId: approval.id,
        });
      }
      await onRefresh();
    } catch (err) {
      setConfirmAction(null);
      if (err instanceof AtlasApiError) {
        const requestId =
          err.requestId && err.requestId !== "unknown"
            ? err.requestId
            : undefined;
        setFeedback({
          kind: "error",
          title:
            err.status === 409
              ? "Execution State Conflict"
              : err.status >= 500
                ? "Server Error - State Refreshing"
                : err.status === 403
                  ? "Authorization Denied"
                  : "Action Failed",
          message: err.message,
          code: err.code,
          requestId,
        });
        if (err.status === 409 || err.status >= 500) {
          void onRefresh();
        }
      } else {
        setFeedback({
          kind: "error",
          title: "Action Failed",
          message:
            err instanceof Error
              ? err.message
              : "An unexpected error occurred while updating the execution.",
        });
      }
    } finally {
      submittingRef.current = false;
      setActiveAction(null);
    }
  };

  return (
    <section
      aria-label="Execution Overview"
      className="rounded-2xl border border-slate-800 bg-slate-900/60 p-6 space-y-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-800 pb-4">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-xl font-semibold text-white">
              {execution.tool_name}
              <span className="ml-2 font-mono text-sm font-normal text-slate-400">
                v{execution.tool_version}
              </span>
            </h2>
            <span className="rounded border border-slate-700 bg-slate-950 px-2 py-0.5 font-mono text-[11px] text-slate-300">
              Attempt #{execution.attempt}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={execution.status} domain="execution" />
            <RiskBadge riskClass={execution.risk_class} />
            <span className="rounded border border-slate-700 bg-slate-950 px-2 py-0.5 font-mono text-[11px] text-slate-300">
              {execution.execution_location}
            </span>
          </div>
        </div>
        <div className="space-y-1 text-xs text-slate-400 sm:text-right">
          <div>
            <span className="text-slate-500">Execution ID:</span>{" "}
            <span className="font-mono text-slate-300 break-all">
              {execution.id}
            </span>
          </div>
          <div>
            <span className="text-slate-500">Created:</span>{" "}
            <span className="text-slate-200">
              {formatDateTime(execution.created_at)}
            </span>
          </div>
        </div>
      </div>

      {feedback && (
        <div
          role={feedback.kind === "success" ? "status" : "alert"}
          aria-live="polite"
          className={`rounded-xl border p-4 text-xs space-y-1.5 ${
            feedback.kind === "success"
              ? "border-emerald-700/70 bg-emerald-950/30 text-emerald-100"
              : "border-rose-800/70 bg-rose-950/30 text-rose-100"
          }`}
        >
          <p
            className={`font-semibold ${
              feedback.kind === "success" ? "text-emerald-200" : "text-rose-200"
            }`}
          >
            {feedback.title}
          </p>
          <p>{feedback.message}</p>
          {(feedback.code || feedback.requestId) && (
            <p className="font-mono text-[11px] text-rose-300">
              {feedback.code ? `Code: ${feedback.code}` : ""}
              {feedback.code && feedback.requestId ? " | " : ""}
              {feedback.requestId ? `Request ID: ${feedback.requestId}` : ""}
            </p>
          )}
          {feedback.approvalId && (
            <Link
              href={`/approvals/${encodeURIComponent(feedback.approvalId)}`}
              className="inline-block font-medium text-cyan-300 hover:underline"
            >
              Review Approval
            </Link>
          )}
        </div>
      )}

      {hints.isReadOnlyForeign && (
        <div className="rounded-xl border border-slate-700 bg-slate-950/60 p-4 text-xs text-slate-300">
          Read-only view: this execution belongs to another user. Lifecycle
          actions are restricted to the execution owner.
        </div>
      )}

      {hints.isTaskManaged && execution.task_id && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-cyan-800/60 bg-cyan-950/25 p-4 text-xs text-cyan-100">
          <p>
            This execution is managed by a task. Retry and re-approval must be
            performed from the parent task.
          </p>
          <Link
            href={`/tasks/${encodeURIComponent(execution.task_id)}`}
            prefetch={false}
            className="shrink-0 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-3 py-1.5 font-medium text-cyan-200 hover:bg-cyan-500/25"
          >
            Manage via Parent Task
          </Link>
        </div>
      )}

      {(execution.status === "queued" || execution.status === "running") && (
        <div className="rounded-lg border border-slate-800 bg-slate-950/50 px-4 py-2.5 text-xs text-slate-300">
          Tool output is persisted and displayed upon completion.
        </div>
      )}

      {hasActionButtons && (
        <div className="flex flex-wrap items-center gap-2.5">
          {hints.canCancel && (
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => setConfirmAction("cancel")}
              className="rounded-lg border border-amber-500/60 bg-amber-600/20 px-4 py-2 text-xs font-medium text-amber-200 hover:bg-amber-600/30 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {activeAction === "cancel" ? "Cancelling..." : "Cancel Execution"}
            </button>
          )}
          {hints.canRetry && (
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => setConfirmAction("retry")}
              className="rounded-lg border border-cyan-500/60 bg-cyan-600/20 px-4 py-2 text-xs font-medium text-cyan-200 hover:bg-cyan-600/30 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {activeAction === "retry" ? "Retrying..." : "Retry Execution"}
            </button>
          )}
          {hints.canRequestReapproval && (
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => setConfirmAction("reapproval")}
              className="rounded-lg border border-emerald-500/60 bg-emerald-600/20 px-4 py-2 text-xs font-medium text-emerald-200 hover:bg-emerald-600/30 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {activeAction === "reapproval"
                ? "Requesting..."
                : "Request Re-approval"}
            </button>
          )}
        </div>
      )}

      <dl className="grid grid-cols-1 gap-4 text-xs sm:grid-cols-2 lg:grid-cols-3">
        <div className="rounded-lg border border-slate-800/80 bg-slate-950/50 p-3">
          <dt className="text-slate-400">Execution Location</dt>
          <dd className="mt-1 font-mono text-slate-100">
            {execution.execution_location}
          </dd>
        </div>
        <div className="rounded-lg border border-slate-800/80 bg-slate-950/50 p-3">
          <dt className="text-slate-400">Data Classification</dt>
          <dd className="mt-1 font-medium text-slate-100">
            {execution.data_classification}
          </dd>
        </div>
        <div className="rounded-lg border border-slate-800/80 bg-slate-950/50 p-3">
          <dt className="text-slate-400">Autonomy Level</dt>
          <dd className="mt-1 font-medium text-slate-100">
            {execution.autonomy_level}
          </dd>
        </div>
        <div className="rounded-lg border border-slate-800/80 bg-slate-950/50 p-3">
          <dt className="text-slate-400">Timeout</dt>
          <dd className="mt-1 font-mono text-slate-100">
            {execution.timeout_seconds}s
          </dd>
        </div>
        <div className="rounded-lg border border-slate-800/80 bg-slate-950/50 p-3">
          <dt className="text-slate-400">Duration</dt>
          <dd className="mt-1 font-mono text-slate-100">
            {formatDurationBetween(execution.started_at, execution.finished_at)}
          </dd>
        </div>
        <div className="rounded-lg border border-slate-800/80 bg-slate-950/50 p-3">
          <dt className="text-slate-400">Input Hash (SHA-256)</dt>
          <dd className="mt-1">
            <HashChip hash={execution.input_hash} />
          </dd>
        </div>
        <div className="rounded-lg border border-slate-800/80 bg-slate-950/50 p-3">
          <dt className="text-slate-400">Created At</dt>
          <dd className="mt-1 text-slate-200">
            {formatDateTime(execution.created_at)}
          </dd>
        </div>
        <div className="rounded-lg border border-slate-800/80 bg-slate-950/50 p-3">
          <dt className="text-slate-400">Started At</dt>
          <dd className="mt-1 text-slate-200">
            {formatDateTime(execution.started_at)}
          </dd>
        </div>
        <div className="rounded-lg border border-slate-800/80 bg-slate-950/50 p-3">
          <dt className="text-slate-400">Finished At</dt>
          <dd className="mt-1 text-slate-200">
            {formatDateTime(execution.finished_at)}
          </dd>
        </div>
        <div className="rounded-lg border border-slate-800/80 bg-slate-950/50 p-3">
          <dt className="text-slate-400">Owner ID</dt>
          <dd className="mt-1 font-mono text-slate-200 break-all">
            {execution.user_id}
          </dd>
        </div>
        <div className="rounded-lg border border-slate-800/80 bg-slate-950/50 p-3">
          <dt className="text-slate-400">Device ID</dt>
          <dd className="mt-1 font-mono text-slate-200 break-all">
            {execution.device_id ?? "None"}
          </dd>
        </div>
        <div className="rounded-lg border border-slate-800/80 bg-slate-950/50 p-3">
          <dt className="text-slate-400">Workspace ID</dt>
          <dd className="mt-1 font-mono text-slate-200 break-all">
            {execution.workspace_id ?? "None"}
          </dd>
        </div>
        <div className="rounded-lg border border-slate-800/80 bg-slate-950/50 p-3">
          <dt className="text-slate-400">Task ID</dt>
          <dd className="mt-1 font-mono break-all">
            {execution.task_id ? (
              <Link
                href={`/tasks/${encodeURIComponent(execution.task_id)}`}
                prefetch={false}
                className="text-cyan-300 hover:underline"
              >
                {execution.task_id}
              </Link>
            ) : (
              <span className="text-slate-500">Direct execution</span>
            )}
          </dd>
        </div>
        <div className="rounded-lg border border-slate-800/80 bg-slate-950/50 p-3">
          <dt className="text-slate-400">Step ID</dt>
          <dd className="mt-1 font-mono text-slate-200 break-all">
            {execution.step_id ?? "None"}
          </dd>
        </div>
        <div className="rounded-lg border border-slate-800/80 bg-slate-950/50 p-3">
          <dt className="text-slate-400">Agent Version ID</dt>
          <dd className="mt-1 font-mono text-slate-200 break-all">
            {execution.agent_version_id ?? "None"}
          </dd>
        </div>
      </dl>

      <div className="space-y-3">
        <JsonTextViewer
          data={execution.input_redacted_json}
          title="Redacted Execution Input"
          defaultExpanded={true}
          showSensitiveNotice={true}
          emptyLabel="No redacted input recorded."
        />
        <JsonTextViewer
          data={execution.output_json}
          title="Execution Output"
          defaultExpanded={false}
          showSensitiveNotice={true}
          emptyLabel="No execution output recorded."
        />
        {execution.error_json !== null && (
          <JsonTextViewer
            data={execution.error_json}
            title="Execution Error"
            defaultExpanded={false}
            showSensitiveNotice={true}
            emptyLabel="No error details recorded."
          />
        )}
      </div>

      <ConfirmDialog
        open={confirmAction === "cancel"}
        title="Cancel Execution"
        description="Cancelling stops this execution and cancels any pending approval tied to it."
        confirmLabel="Confirm Cancellation"
        tone="warning"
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
            placeholder="Optional note recorded in the execution audit log..."
            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none disabled:opacity-50"
          />
        </div>
      </ConfirmDialog>

      <ConfirmDialog
        open={confirmAction === "retry"}
        title="Retry Execution"
        description="This submits a new attempt for this direct execution using its persisted encrypted input."
        confirmLabel="Confirm Retry"
        tone="primary"
        isSubmitting={activeAction === "retry"}
        onCancel={() => {
          if (!isSubmitting) setConfirmAction(null);
        }}
        onConfirm={() => void submitAction("retry")}
      />

      <ConfirmDialog
        open={confirmAction === "reapproval"}
        title="Request Re-approval"
        description="This creates a new pending approval request for this expired direct execution."
        confirmLabel="Confirm Request"
        tone="warning"
        isSubmitting={activeAction === "reapproval"}
        onCancel={() => {
          if (!isSubmitting) setConfirmAction(null);
        }}
        onConfirm={() => void submitAction("reapproval")}
      />
    </section>
  );
}
