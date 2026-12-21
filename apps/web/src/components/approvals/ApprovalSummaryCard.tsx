"use client";

import Link from "next/link";
import type {
  ApprovalItem,
  ExecutionDetailResponse,
  TaskDetailResponse,
} from "@atlas/shared-types";
import { formatDateTime, isApprovalOverduePending } from "@/lib/format";
import { TONE_BADGE_CLASSES } from "@/lib/status-maps";
import {
  ExpiryCountdown,
  HashChip,
  JsonTextViewer,
  RiskBadge,
  StatusBadge,
} from "@/components/ui";
import { extractActionSummaryFields } from "./action-summary";
import { describeRiskClass } from "./policy-reasons";

export function ApprovalSummaryCard({
  approval,
  executionDetail,
  taskDetail,
  secondaryNotice,
  isLocallyExpired,
  onExpire,
  agentLabel,
}: {
  approval: ApprovalItem;
  executionDetail: ExecutionDetailResponse | null;
  taskDetail: TaskDetailResponse | null;
  secondaryNotice: string | null;
  isLocallyExpired: boolean;
  onExpire: () => void;
  agentLabel?: string | null;
}) {
  const summary = extractActionSummaryFields(approval.action_summary_json);
  const execution = executionDetail?.execution ?? null;
  const overdue =
    isLocallyExpired ||
    isApprovalOverduePending(approval.status, approval.expires_at);
  const matchedStep =
    execution?.step_id && taskDetail
      ? taskDetail.steps.find((step) => step.id === execution.step_id) ?? null
      : null;

  const inputData =
    summary.redactedInput !== null
      ? summary.redactedInput
      : execution?.input_redacted_json ?? approval.action_summary_json;

  const riskInfo = describeRiskClass(approval.risk_class);
  const resolvedTaskId = taskDetail?.task.id ?? execution?.task_id ?? null;

  const riskBorderClass =
    approval.risk_class === "critical"
      ? "border-[var(--atlas-status-danger)]/45 bg-[var(--atlas-status-danger-soft)]/50"
      : approval.risk_class === "high"
        ? "border-[var(--atlas-status-high)]/45 bg-[var(--atlas-status-high-soft)]/50"
        : approval.risk_class === "medium"
          ? "border-[var(--atlas-status-warn)]/40 bg-[var(--atlas-status-warn-soft)]/45"
          : "border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/60";

  return (
    <section
      aria-label="Approval Summary"
      className="rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-5 sm:p-6 space-y-5"
    >
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[var(--atlas-border-subtle)] pb-4">
        <div className="space-y-2.5 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-xl font-semibold tracking-tight text-[var(--atlas-text-primary)] break-words">
              {summary.toolName}
              {summary.toolVersion && (
                <span className="ml-2 font-mono text-sm font-normal text-[var(--atlas-text-muted)]">
                  v{summary.toolVersion}
                </span>
              )}
            </h2>
            <span className="rounded-md border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-2 py-0.5 font-mono text-[11px] tabular-nums text-[var(--atlas-text-secondary)]">
              Request #{approval.request_sequence}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge
              status={approval.status}
              domain="approval"
              labelOverride={overdue ? "Expired (awaiting sweep)" : undefined}
            />
            <RiskBadge riskClass={approval.risk_class} />
            <ExpiryCountdown
              expiresAt={approval.expires_at}
              status={approval.status}
              onExpire={onExpire}
            />
          </div>
        </div>
        <div className="text-xs text-[var(--atlas-text-secondary)] space-y-1 sm:text-right shrink-0">
          <div>
            <span className="text-[var(--atlas-text-muted)]">Requested:</span>{" "}
            <span className="tabular-nums text-[var(--atlas-text-primary)]">
              {formatDateTime(approval.requested_at)}
            </span>
          </div>
          <div>
            <span className="text-[var(--atlas-text-muted)]">Expires:</span>{" "}
            <span className="tabular-nums text-[var(--atlas-text-primary)]">
              {formatDateTime(approval.expires_at)}
            </span>
          </div>
        </div>
      </div>

      {secondaryNotice && (
        <div
          role="status"
          className="rounded-xl border border-[var(--atlas-status-warn)]/45 bg-[var(--atlas-status-warn-soft)] px-4 py-2.5 text-xs text-[var(--atlas-status-warn)]"
        >
          {secondaryNotice}
        </div>
      )}

      {/* Risk Rationale */}
      <div className={`rounded-xl border p-4 space-y-1.5 ${riskBorderClass}`}>
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold ${TONE_BADGE_CLASSES[riskInfo.tone]}`}
          >
            {riskInfo.title}
          </span>
          <span className="text-xs font-medium text-[var(--atlas-text-primary)]">
            {riskInfo.summary}
          </span>
        </div>
        <p className="text-[11px] text-[var(--atlas-text-secondary)]">
          {riskInfo.guidance}
        </p>
      </div>

      {/* Key Operational Metadata */}
      <dl className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2 lg:grid-cols-3">
        <div className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/60 p-3">
          <dt className="text-[11px] uppercase tracking-wider text-[var(--atlas-text-muted)]">
            Resolved Target
          </dt>
          <dd className="mt-1 font-mono text-[var(--atlas-text-primary)] break-words">
            {summary.resolvedTarget ?? execution?.execution_location ?? "—"}
          </dd>
        </div>
        <div className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/60 p-3">
          <dt className="text-[11px] uppercase tracking-wider text-[var(--atlas-text-muted)]">
            Data Classification
          </dt>
          <dd className="mt-1 font-medium text-[var(--atlas-text-primary)]">
            {summary.dataClassification ?? execution?.data_classification ?? "—"}
          </dd>
        </div>
        <div className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/60 p-3">
          <dt className="text-[11px] uppercase tracking-wider text-[var(--atlas-text-muted)]">
            Autonomy Level
          </dt>
          <dd className="mt-1 font-medium text-[var(--atlas-text-primary)]">
            {execution?.autonomy_level ?? "—"}
          </dd>
        </div>
        <div className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/60 p-3">
          <dt className="text-[11px] uppercase tracking-wider text-[var(--atlas-text-muted)]">
            Requesting Agent
          </dt>
          <dd className="mt-1 text-[var(--atlas-text-primary)] break-words">
            {agentLabel ? (
              <span className="font-medium">{agentLabel}</span>
            ) : execution?.agent_version_id ? (
              <span className="font-mono text-[11px] text-[var(--atlas-text-secondary)]">
                {execution.agent_version_id}
              </span>
            ) : (
              <span className="text-[var(--atlas-text-muted)]">Direct tool action</span>
            )}
          </dd>
        </div>
        <div className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/60 p-3 sm:col-span-2">
          <dt className="text-[11px] uppercase tracking-wider text-[var(--atlas-text-muted)]">
            Linked Execution
          </dt>
          <dd className="mt-1 flex flex-wrap items-center gap-2">
            {execution && (
              <StatusBadge status={execution.status} domain="execution" />
            )}
            <Link
              href={`/executions/${encodeURIComponent(approval.execution_id)}`}
              prefetch={false}
              className="font-mono text-[var(--atlas-accent-primary)] hover:underline break-all"
            >
              {approval.execution_id}
            </Link>
          </dd>
        </div>
      </dl>

      {/* Associated Mission & DAG Step Context */}
      {resolvedTaskId && (
        <div className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/60 p-4 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[var(--atlas-text-secondary)]">
              Associated Mission
            </h3>
            <div className="flex flex-wrap items-center gap-2">
              {matchedStep && (
                <Link
                  href={`/tasks/${encodeURIComponent(resolvedTaskId)}?step=${encodeURIComponent(matchedStep.step_key)}`}
                  prefetch={false}
                  className="rounded-md border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--atlas-text-primary)] transition-colors hover:border-[var(--atlas-accent-primary)]/50 hover:text-[var(--atlas-accent-primary)]"
                >
                  Inspect DAG Node
                </Link>
              )}
              <Link
                href={`/tasks/${encodeURIComponent(resolvedTaskId)}`}
                prefetch={false}
                className="text-xs font-medium text-[var(--atlas-accent-primary)] hover:underline"
              >
                View Task
              </Link>
            </div>
          </div>
          {taskDetail ? (
            <div className="space-y-2 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-semibold text-[var(--atlas-text-primary)]">
                  {taskDetail.task.title}
                </span>
                <StatusBadge status={taskDetail.task.status} domain="task" />
                <span className="rounded-md border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-elevated)] px-2 py-0.5 text-[11px] text-[var(--atlas-text-secondary)]">
                  {taskDetail.task.autonomy_level}
                </span>
                <span className="rounded-md border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-elevated)] px-2 py-0.5 text-[11px] text-[var(--atlas-text-secondary)]">
                  {taskDetail.task.data_classification}
                </span>
              </div>
              <p className="text-[var(--atlas-text-secondary)] whitespace-pre-wrap break-words">
                {taskDetail.task.objective}
              </p>
              {matchedStep && (
                <div className="rounded-lg border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] px-3 py-2 text-[11px] text-[var(--atlas-text-secondary)]">
                  <span className="font-semibold text-[var(--atlas-text-primary)]">
                    Step {matchedStep.step_order}: {matchedStep.title}
                  </span>{" "}
                  <span className="font-mono text-[var(--atlas-text-muted)]">
                    ({matchedStep.tool_name})
                  </span>
                </div>
              )}
            </div>
          ) : (
            <p className="font-mono text-xs text-[var(--atlas-text-secondary)] break-all">
              Task ID: {resolvedTaskId}
            </p>
          )}
        </div>
      )}

      {/* Sensitive Action Input — strictly collapsed by default (T12/T13) */}
      <JsonTextViewer
        data={inputData}
        title="Redacted Action Input"
        defaultExpanded={false}
        showSensitiveNotice={true}
        emptyLabel="No redacted input arguments provided."
      />

      {/* Collapsible Technical Identifiers & Action Hash */}
      <details className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/50 px-4 py-3 text-xs">
        <summary className="cursor-pointer select-none font-medium text-[var(--atlas-text-secondary)] hover:text-[var(--atlas-text-primary)]">
          Technical Details &amp; Action Hash
        </summary>
        <dl className="mt-3 grid grid-cols-1 gap-3 border-t border-[var(--atlas-border-subtle)] pt-3 sm:grid-cols-2">
          <div>
            <dt className="text-[var(--atlas-text-muted)]">Approval ID</dt>
            <dd className="mt-0.5 font-mono text-[var(--atlas-text-primary)] break-all">
              {approval.id}
            </dd>
          </div>
          <div>
            <dt className="text-[var(--atlas-text-muted)]">Owner ID</dt>
            <dd className="mt-0.5 font-mono text-[var(--atlas-text-primary)] break-all">
              {approval.user_id}
            </dd>
          </div>
          <div className="sm:col-span-2">
            <dt className="text-[var(--atlas-text-muted)]">
              Action Hash (SHA-256)
            </dt>
            <dd className="mt-1">
              <HashChip hash={approval.action_hash} />
            </dd>
          </div>
        </dl>
      </details>

      {/* Decision & Consumption Audit */}
      {(approval.status !== "pending" ||
        approval.decided_at ||
        approval.consumed_at) && (
        <div className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/60 p-4 space-y-2.5 text-xs">
          <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[var(--atlas-text-secondary)]">
            Decision &amp; Consumption Audit
          </h3>
          <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <dt className="text-[var(--atlas-text-muted)]">Requested At</dt>
              <dd className="mt-0.5 text-[var(--atlas-text-primary)]">
                {formatDateTime(approval.requested_at)}
              </dd>
            </div>
            <div>
              <dt className="text-[var(--atlas-text-muted)]">Expires At</dt>
              <dd className="mt-0.5 text-[var(--atlas-text-primary)]">
                {formatDateTime(approval.expires_at)}
              </dd>
            </div>
            <div>
              <dt className="text-[var(--atlas-text-muted)]">Decided At</dt>
              <dd className="mt-0.5 text-[var(--atlas-text-primary)]">
                {formatDateTime(approval.decided_at)}
              </dd>
            </div>
            <div>
              <dt className="text-[var(--atlas-text-muted)]">Decided By</dt>
              <dd className="mt-0.5 font-mono text-[var(--atlas-text-primary)] break-all">
                {approval.decided_by ?? "—"}
              </dd>
            </div>
            {approval.consumed_at && (
              <div>
                <dt className="text-[var(--atlas-text-muted)]">Consumed At</dt>
                <dd className="mt-0.5 text-[var(--atlas-text-primary)]">
                  {formatDateTime(approval.consumed_at)}
                  {approval.consumed_by_attempt !== null
                    ? ` (attempt ${approval.consumed_by_attempt})`
                    : ""}
                </dd>
              </div>
            )}
            <div className="sm:col-span-2">
              <dt className="text-[var(--atlas-text-muted)]">Decision Reason</dt>
              <dd className="mt-0.5 text-[var(--atlas-text-primary)] whitespace-pre-wrap break-words">
                {approval.decision_reason ?? "—"}
              </dd>
            </div>
          </dl>
        </div>
      )}
    </section>
  );
}
