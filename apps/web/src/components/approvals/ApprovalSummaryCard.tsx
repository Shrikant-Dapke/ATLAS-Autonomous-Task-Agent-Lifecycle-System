"use client";

import Link from "next/link";
import type {
  ApprovalItem,
  ExecutionDetailResponse,
  TaskDetailResponse,
} from "@atlas/shared-types";
import { formatDateTime, isApprovalOverduePending } from "@/lib/format";
import {
  ExpiryCountdown,
  HashChip,
  JsonTextViewer,
  RiskBadge,
  StatusBadge,
} from "@/components/ui";
import { extractActionSummaryFields } from "./action-summary";

export function ApprovalSummaryCard({
  approval,
  executionDetail,
  taskDetail,
  secondaryNotice,
  isLocallyExpired,
  onExpire,
}: {
  approval: ApprovalItem;
  executionDetail: ExecutionDetailResponse | null;
  taskDetail: TaskDetailResponse | null;
  secondaryNotice: string | null;
  isLocallyExpired: boolean;
  onExpire: () => void;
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

  return (
    <section
      aria-label="Approval Summary"
      className="rounded-2xl border border-slate-800 bg-slate-900/60 p-6 space-y-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-800 pb-4">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-xl font-semibold text-white">
              {summary.toolName}
              {summary.toolVersion && (
                <span className="ml-2 font-mono text-sm font-normal text-slate-400">
                  v{summary.toolVersion}
                </span>
              )}
            </h2>
            <span className="rounded border border-slate-700 bg-slate-950 px-2 py-0.5 font-mono text-[11px] text-slate-300">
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
        <div className="text-xs text-slate-400 space-y-1 sm:text-right">
          <div>
            <span className="text-slate-500">Approval ID:</span>{" "}
            <span className="font-mono text-slate-300 break-all">
              {approval.id}
            </span>
          </div>
          <div>
            <span className="text-slate-500">Expires:</span>{" "}
            <span className="text-slate-200">
              {formatDateTime(approval.expires_at)}
            </span>
          </div>
        </div>
      </div>

      {secondaryNotice && (
        <div
          role="status"
          className="rounded-lg border border-amber-700/60 bg-amber-950/30 px-4 py-2.5 text-xs text-amber-200"
        >
          {secondaryNotice}
        </div>
      )}

      <dl className="grid grid-cols-1 gap-4 text-xs sm:grid-cols-2 lg:grid-cols-3">
        <div className="rounded-lg border border-slate-800/80 bg-slate-950/50 p-3">
          <dt className="text-slate-400">Resolved Target</dt>
          <dd className="mt-1 font-mono text-slate-100 break-words">
            {summary.resolvedTarget ?? execution?.execution_location ?? "—"}
          </dd>
        </div>
        <div className="rounded-lg border border-slate-800/80 bg-slate-950/50 p-3">
          <dt className="text-slate-400">Data Classification</dt>
          <dd className="mt-1 font-medium text-slate-100">
            {summary.dataClassification ?? execution?.data_classification ?? "—"}
          </dd>
        </div>
        <div className="rounded-lg border border-slate-800/80 bg-slate-950/50 p-3">
          <dt className="text-slate-400">Autonomy Level</dt>
          <dd className="mt-1 font-medium text-slate-100">
            {execution?.autonomy_level ?? "—"}
          </dd>
        </div>
        <div className="rounded-lg border border-slate-800/80 bg-slate-950/50 p-3">
          <dt className="text-slate-400">Execution</dt>
          <dd className="mt-1 flex flex-wrap items-center gap-2">
            {execution && (
              <StatusBadge status={execution.status} domain="execution" />
            )}
            <Link
              href={`/executions/${encodeURIComponent(approval.execution_id)}`}
              prefetch={false}
              className="font-mono text-cyan-300 hover:underline break-all"
            >
              {approval.execution_id}
            </Link>
          </dd>
        </div>
        <div className="rounded-lg border border-slate-800/80 bg-slate-950/50 p-3">
          <dt className="text-slate-400">Owner ID</dt>
          <dd className="mt-1 font-mono text-slate-200 break-all">
            {approval.user_id}
          </dd>
        </div>
        <div className="rounded-lg border border-slate-800/80 bg-slate-950/50 p-3">
          <dt className="text-slate-400">Action Hash (SHA-256)</dt>
          <dd className="mt-1">
            <HashChip hash={approval.action_hash} />
          </dd>
        </div>
      </dl>

      {(taskDetail || execution?.task_id) && (
        <div className="rounded-xl border border-slate-800 bg-slate-950/50 p-4 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-300">
              Associated Task
            </h3>
            <Link
              href={`/tasks/${encodeURIComponent(taskDetail?.task.id ?? execution!.task_id!)}`}
              prefetch={false}
              className="text-xs font-medium text-cyan-300 hover:underline"
            >
              View Task
            </Link>
          </div>
          {taskDetail ? (
            <div className="space-y-2 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-medium text-white">
                  {taskDetail.task.title}
                </span>
                <StatusBadge status={taskDetail.task.status} domain="task" />
                <span className="rounded border border-slate-800 bg-slate-900 px-2 py-0.5 text-[11px] text-slate-300">
                  {taskDetail.task.autonomy_level}
                </span>
                <span className="rounded border border-slate-800 bg-slate-900 px-2 py-0.5 text-[11px] text-slate-300">
                  {taskDetail.task.data_classification}
                </span>
              </div>
              <p className="text-slate-300 whitespace-pre-wrap break-words">
                {taskDetail.task.objective}
              </p>
              {matchedStep && (
                <div className="rounded-lg border border-slate-800/80 bg-slate-900/60 px-3 py-2 text-[11px] text-slate-300">
                  <span className="font-semibold text-slate-200">
                    Step {matchedStep.step_order}: {matchedStep.title}
                  </span>{" "}
                  <span className="font-mono text-slate-400">
                    ({matchedStep.tool_name})
                  </span>
                </div>
              )}
            </div>
          ) : (
            <p className="font-mono text-xs text-slate-300 break-all">
              Task ID: {execution!.task_id}
            </p>
          )}
        </div>
      )}

      <JsonTextViewer
        data={inputData}
        title="Redacted Action Input"
        defaultExpanded={true}
        showSensitiveNotice={true}
        emptyLabel="No redacted input arguments provided."
      />

      {(approval.status !== "pending" ||
        approval.decided_at ||
        approval.consumed_at) && (
        <div className="rounded-xl border border-slate-800 bg-slate-950/50 p-4 space-y-2 text-xs">
          <h3 className="font-semibold uppercase tracking-wide text-slate-300">
            Decision &amp; Consumption Audit
          </h3>
          <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <dt className="text-slate-500">Requested At</dt>
              <dd className="text-slate-200">
                {formatDateTime(approval.requested_at)}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Expires At</dt>
              <dd className="text-slate-200">
                {formatDateTime(approval.expires_at)}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Decided At</dt>
              <dd className="text-slate-200">
                {formatDateTime(approval.decided_at)}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Decided By</dt>
              <dd className="font-mono text-slate-200 break-all">
                {approval.decided_by ?? "—"}
              </dd>
            </div>
            {approval.consumed_at && (
              <div>
                <dt className="text-slate-500">Consumed At</dt>
                <dd className="text-slate-200">
                  {formatDateTime(approval.consumed_at)}
                  {approval.consumed_by_attempt !== null
                    ? ` (attempt ${approval.consumed_by_attempt})`
                    : ""}
                </dd>
              </div>
            )}
            <div className="sm:col-span-2">
              <dt className="text-slate-500">Decision Reason</dt>
              <dd className="mt-0.5 text-slate-200 whitespace-pre-wrap break-words">
                {approval.decision_reason ?? "—"}
              </dd>
            </div>
          </dl>
        </div>
      )}
    </section>
  );
}
