"use client";

import Link from "next/link";
import { useId, useRef, useState, type ReactNode } from "react";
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

export interface ExecutionDagStepRef {
  step_key: string;
  step_order: number;
  title: string;
}

export function ExecutionOverview({
  execution,
  currentUserId,
  permissions,
  onCancel,
  onRetry,
  onRequestReapproval,
  onRefresh,
  taskTitle,
  dagStep,
  agentLabel,
  liveStatusBadge,
}: {
  execution: ExecutionSummary;
  currentUserId: string | null | undefined;
  permissions: readonly string[] | null | undefined;
  onCancel: (payload: { reason?: string }) => Promise<ExecutionSummary>;
  onRetry: () => Promise<ExecutionSummary>;
  onRequestReapproval: () => Promise<ApprovalItem>;
  onRefresh: () => Promise<unknown>;
  taskTitle?: string | null;
  dagStep?: ExecutionDagStepRef | null;
  agentLabel?: string | null;
  liveStatusBadge?: ReactNode;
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
      className="rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-5 sm:p-6 space-y-5"
    >
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[var(--atlas-border-subtle)] pb-4">
        <div className="space-y-2.5 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-xl font-semibold tracking-tight text-[var(--atlas-text-primary)] break-words">
              {execution.tool_name}
              <span className="ml-2 font-mono text-sm font-normal text-[var(--atlas-text-muted)]">
                v{execution.tool_version}
              </span>
            </h2>
            <span className="rounded-md border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-2 py-0.5 font-mono text-[11px] tabular-nums text-[var(--atlas-text-secondary)]">
              Attempt #{execution.attempt}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={execution.status} domain="execution" />
            <RiskBadge riskClass={execution.risk_class} />
            <span className="rounded-md border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-2 py-0.5 font-mono text-[11px] text-[var(--atlas-text-primary)]">
              {execution.execution_location}
            </span>
            {agentLabel && (
              <span className="rounded-md border border-[var(--atlas-accent-secondary)]/35 bg-[var(--atlas-accent-secondary)]/10 px-2 py-0.5 text-[11px] font-medium text-[var(--atlas-accent-secondary)]">
                {agentLabel}
              </span>
            )}
            {liveStatusBadge}
          </div>
        </div>
        <div className="space-y-1 text-xs text-[var(--atlas-text-secondary)] sm:text-right shrink-0">
          <div>
            <span className="text-[var(--atlas-text-muted)]">Created:</span>{" "}
            <span className="tabular-nums text-[var(--atlas-text-primary)]">
              {formatDateTime(execution.created_at)}
            </span>
          </div>
          <div>
            <span className="text-[var(--atlas-text-muted)]">Duration:</span>{" "}
            <span className="font-mono tabular-nums text-[var(--atlas-text-primary)]">
              {formatDurationBetween(execution.started_at, execution.finished_at)}
            </span>
          </div>
        </div>
      </div>

      {/* Cross-navigation Mission & DAG Step strip */}
      {execution.task_id && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/60 px-4 py-3 text-xs">
          <div className="min-w-0 space-y-0.5">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-[var(--atlas-text-muted)]">
              Mission Context
            </p>
            <p className="font-medium text-[var(--atlas-text-primary)] break-words">
              {taskTitle ?? "Linked Mission"}
              {dagStep && (
                <span className="ml-2 font-normal text-[var(--atlas-text-secondary)]">
                  &middot; Step {dagStep.step_order}: {dagStep.title}
                </span>
              )}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {dagStep && (
              <Link
                href={`/tasks/${encodeURIComponent(execution.task_id)}?step=${encodeURIComponent(dagStep.step_key)}`}
                prefetch={false}
                className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] px-3 py-1.5 font-medium text-[var(--atlas-text-primary)] transition-colors hover:border-[var(--atlas-accent-primary)]/50 hover:text-[var(--atlas-accent-primary)]"
              >
                Inspect DAG Node
              </Link>
            )}
            <Link
              href={`/tasks/${encodeURIComponent(execution.task_id)}`}
              prefetch={false}
              className="rounded-lg border border-[var(--atlas-accent-primary)]/40 bg-[var(--atlas-accent-primary-soft)] px-3 py-1.5 font-medium text-[var(--atlas-accent-primary)] transition-colors hover:bg-[var(--atlas-accent-primary)]/20"
            >
              Open Mission
            </Link>
          </div>
        </div>
      )}

      {feedback && (
        <div
          role={feedback.kind === "success" ? "status" : "alert"}
          aria-live="polite"
          className={`rounded-xl border p-4 text-xs space-y-1.5 ${
            feedback.kind === "success"
              ? "border-[var(--atlas-status-ok)]/45 bg-[var(--atlas-status-ok-soft)] text-[var(--atlas-status-ok)]"
              : "border-[var(--atlas-status-danger)]/45 bg-[var(--atlas-status-danger-soft)] text-[var(--atlas-status-danger)]"
          }`}
        >
          <p className="font-semibold">{feedback.title}</p>
          <p>{feedback.message}</p>
          {(feedback.code || feedback.requestId) && (
            <p className="font-mono text-[11px] opacity-90">
              {feedback.code ? `Code: ${feedback.code}` : ""}
              {feedback.code && feedback.requestId ? " | " : ""}
              {feedback.requestId ? `Request ID: ${feedback.requestId}` : ""}
            </p>
          )}
          {feedback.approvalId && (
            <Link
              href={`/approvals/${encodeURIComponent(feedback.approvalId)}`}
              className="inline-block font-medium text-[var(--atlas-accent-primary)] hover:underline"
            >
              Review Approval
            </Link>
          )}
        </div>
      )}

      {hints.isReadOnlyForeign && (
        <div className="rounded-xl border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-elevated)]/70 p-4 text-xs text-[var(--atlas-text-secondary)]">
          Read-only view: this execution belongs to another user. Lifecycle
          actions are restricted to the execution owner.
        </div>
      )}

      {hints.isTaskManaged && execution.task_id && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--atlas-accent-primary)]/35 bg-[var(--atlas-accent-primary-soft)] p-4 text-xs text-[var(--atlas-text-primary)]">
          <p className="text-[var(--atlas-text-secondary)]">
            This execution is managed by a task. Retry and re-approval must be
            performed from the parent task.
          </p>
          <Link
            href={`/tasks/${encodeURIComponent(execution.task_id)}`}
            prefetch={false}
            className="shrink-0 rounded-lg border border-[var(--atlas-accent-primary)]/45 bg-[var(--atlas-bg-surface)] px-3 py-1.5 font-medium text-[var(--atlas-accent-primary)] hover:bg-[var(--atlas-bg-elevated)]"
          >
            Manage via Parent Task
          </Link>
        </div>
      )}

      {(execution.status === "queued" || execution.status === "running") && (
        <div className="rounded-lg border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/60 px-4 py-2.5 text-xs text-[var(--atlas-text-secondary)]">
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
              className="rounded-lg border border-[var(--atlas-status-warn)]/50 bg-[var(--atlas-status-warn-soft)] px-4 py-2 text-xs font-medium text-[var(--atlas-status-warn)] transition-colors hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {activeAction === "cancel" ? "Cancelling..." : "Cancel Execution"}
            </button>
          )}
          {hints.canRetry && (
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => setConfirmAction("retry")}
              className="rounded-lg border border-[var(--atlas-accent-primary)]/50 bg-[var(--atlas-accent-primary-soft)] px-4 py-2 text-xs font-medium text-[var(--atlas-accent-primary)] hover:bg-[var(--atlas-accent-primary)]/20 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {activeAction === "retry" ? "Retrying..." : "Retry Execution"}
            </button>
          )}
          {hints.canRequestReapproval && (
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => setConfirmAction("reapproval")}
              className="rounded-lg border border-[var(--atlas-status-ok)]/50 bg-[var(--atlas-status-ok-soft)] px-4 py-2 text-xs font-medium text-[var(--atlas-status-ok)] transition-colors hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {activeAction === "reapproval"
                ? "Requesting..."
                : "Request Re-approval"}
            </button>
          )}
        </div>
      )}

      {/* Telemetry Summary Grid */}
      <dl className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-3 lg:grid-cols-6">
        <div className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/60 p-3">
          <dt className="text-[11px] uppercase tracking-wider text-[var(--atlas-text-muted)]">
            Location
          </dt>
          <dd className="mt-1 font-mono text-[var(--atlas-text-primary)]">
            {execution.execution_location}
          </dd>
        </div>
        <div className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/60 p-3">
          <dt className="text-[11px] uppercase tracking-wider text-[var(--atlas-text-muted)]">
            Classification
          </dt>
          <dd className="mt-1 font-medium text-[var(--atlas-text-primary)]">
            {execution.data_classification}
          </dd>
        </div>
        <div className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/60 p-3">
          <dt className="text-[11px] uppercase tracking-wider text-[var(--atlas-text-muted)]">
            Autonomy
          </dt>
          <dd className="mt-1 font-medium text-[var(--atlas-text-primary)]">
            {execution.autonomy_level}
          </dd>
        </div>
        <div className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/60 p-3">
          <dt className="text-[11px] uppercase tracking-wider text-[var(--atlas-text-muted)]">
            Timeout
          </dt>
          <dd className="mt-1 font-mono tabular-nums text-[var(--atlas-text-primary)]">
            {execution.timeout_seconds}s
          </dd>
        </div>
        <div className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/60 p-3">
          <dt className="text-[11px] uppercase tracking-wider text-[var(--atlas-text-muted)]">
            Started
          </dt>
          <dd className="mt-1 tabular-nums text-[var(--atlas-text-primary)]">
            {formatDateTime(execution.started_at)}
          </dd>
        </div>
        <div className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/60 p-3">
          <dt className="text-[11px] uppercase tracking-wider text-[var(--atlas-text-muted)]">
            Finished
          </dt>
          <dd className="mt-1 tabular-nums text-[var(--atlas-text-primary)]">
            {formatDateTime(execution.finished_at)}
          </dd>
        </div>
      </dl>

      {/* Sensitive payloads — ALL strictly collapsed by default (T12/T13) */}
      <div className="space-y-3">
        <JsonTextViewer
          data={execution.input_redacted_json}
          title="Redacted Execution Input"
          defaultExpanded={false}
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

      {/* Collapsible Technical Identifiers */}
      <details className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/50 px-4 py-3 text-xs">
        <summary className="cursor-pointer select-none font-medium text-[var(--atlas-text-secondary)] hover:text-[var(--atlas-text-primary)]">
          Technical Identifiers
        </summary>
        <dl className="mt-3 grid grid-cols-1 gap-3 border-t border-[var(--atlas-border-subtle)] pt-3 sm:grid-cols-2 lg:grid-cols-3">
          <div>
            <dt className="text-[var(--atlas-text-muted)]">Execution ID</dt>
            <dd className="mt-0.5 font-mono text-[var(--atlas-text-primary)] break-all">
              {execution.id}
            </dd>
          </div>
          <div>
            <dt className="text-[var(--atlas-text-muted)]">Owner ID</dt>
            <dd className="mt-0.5 font-mono text-[var(--atlas-text-primary)] break-all">
              {execution.user_id}
            </dd>
          </div>
          <div>
            <dt className="text-[var(--atlas-text-muted)]">Task ID</dt>
            <dd className="mt-0.5 font-mono break-all">
              {execution.task_id ? (
                <Link
                  href={`/tasks/${encodeURIComponent(execution.task_id)}`}
                  prefetch={false}
                  className="text-[var(--atlas-accent-primary)] hover:underline"
                >
                  {execution.task_id}
                </Link>
              ) : (
                <span className="text-[var(--atlas-text-muted)]">
                  Direct execution
                </span>
              )}
            </dd>
          </div>
          <div>
            <dt className="text-[var(--atlas-text-muted)]">Step ID</dt>
            <dd className="mt-0.5 font-mono text-[var(--atlas-text-primary)] break-all">
              {execution.step_id ?? "None"}
            </dd>
          </div>
          <div>
            <dt className="text-[var(--atlas-text-muted)]">Agent Version ID</dt>
            <dd className="mt-0.5 font-mono text-[var(--atlas-text-primary)] break-all">
              {execution.agent_version_id ?? "None"}
            </dd>
          </div>
          <div>
            <dt className="text-[var(--atlas-text-muted)]">Device ID</dt>
            <dd className="mt-0.5 font-mono text-[var(--atlas-text-primary)] break-all">
              {execution.device_id ?? "None"}
            </dd>
          </div>
          <div>
            <dt className="text-[var(--atlas-text-muted)]">Workspace ID</dt>
            <dd className="mt-0.5 font-mono text-[var(--atlas-text-primary)] break-all">
              {execution.workspace_id ?? "None"}
            </dd>
          </div>
          <div>
            <dt className="text-[var(--atlas-text-muted)]">Idempotency Key</dt>
            <dd className="mt-0.5 font-mono text-[var(--atlas-text-primary)] break-all">
              {execution.idempotency_key ?? "None"}
            </dd>
          </div>
          <div>
            <dt className="text-[var(--atlas-text-muted)]">
              Input Hash (SHA-256)
            </dt>
            <dd className="mt-1">
              <HashChip hash={execution.input_hash} />
            </dd>
          </div>
        </dl>
      </details>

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
            className="block text-xs font-medium text-[var(--atlas-text-secondary)]"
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
            className="w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-2 text-xs text-[var(--atlas-text-primary)] placeholder:text-[var(--atlas-text-muted)] focus:border-[var(--atlas-accent-primary)] focus:outline-none disabled:opacity-50"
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
