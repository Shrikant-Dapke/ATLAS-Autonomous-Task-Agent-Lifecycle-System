"use client";

import type { TaskPlanItem, TaskSummary } from "@atlas/shared-types";
import type { MissionDagModel } from "@/lib/mission-dag";
import { getAvailableTaskActions } from "@/lib/task-actions";

export function FailureRecoveryCard({
  task,
  dag,
  activePlan,
  currentUserId,
  permissions,
  onSelectStep,
}: {
  task: TaskSummary;
  dag: MissionDagModel | null;
  activePlan: TaskPlanItem | null;
  currentUserId: string | null | undefined;
  permissions: readonly string[] | null | undefined;
  onSelectStep?: (stepKey: string) => void;
}) {
  const validationErrors = Array.isArray(activePlan?.validation_errors_json)
    ? activePlan.validation_errors_json
    : [];
  const isFailed = task.status === "failed";
  const hasValidationErrors = validationErrors.length > 0;

  if (!isFailed && !hasValidationErrors) return null;

  const failedNodes = dag
    ? dag.nodes.filter((n) => n.visualStatus === "failed")
    : [];
  const blockedCount = dag?.progress?.blocked ?? 0;
  const hints = getAvailableTaskActions(task, currentUserId, permissions);

  const retriesLeft = Math.max(0, task.max_retries - task.retry_count);
  const replansLeft = Math.max(0, task.max_replans - task.replan_count);

  return (
    <section
      aria-label="Failure Diagnosis and Recovery"
      className="space-y-3 rounded-2xl border border-[var(--atlas-status-danger)]/50 bg-[var(--atlas-bg-surface)] p-5 text-xs"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <p className="font-mono text-[11px] font-semibold uppercase tracking-wider text-[var(--atlas-status-danger)]">
            Failure Diagnosis
          </p>
          <h2 className="text-sm font-semibold text-[var(--atlas-text-primary)]">
            {isFailed
              ? "Mission halted due to execution failure"
              : "Plan validation reported blocking issues"}
          </h2>
        </div>

        <span className="rounded-md border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-elevated)] px-2.5 py-1 font-mono text-[10px] tabular-nums text-[var(--atlas-text-secondary)]">
          Retries left: {retriesLeft}/{task.max_retries} &middot; Replans left:{" "}
          {replansLeft}/{task.max_replans}
        </span>
      </div>

      {failedNodes.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-[var(--atlas-text-secondary)]">
            Failed step{failedNodes.length === 1 ? "" : "s"}
            {blockedCount > 0
              ? ` (${blockedCount} downstream ${blockedCount === 1 ? "step is" : "steps are"} blocked)`
              : ""}
            :
          </p>
          <div className="flex flex-wrap gap-1.5">
            {failedNodes.map((node) => (
              <button
                key={node.stepKey}
                type="button"
                onClick={() => onSelectStep?.(node.stepKey)}
                className="rounded-md border border-[var(--atlas-status-danger)]/45 bg-[var(--atlas-status-danger-soft)] px-2.5 py-1 font-mono text-[11px] text-[var(--atlas-status-danger)] transition hover:brightness-110"
              >
                {node.stepKey}: {node.title}
              </button>
            ))}
          </div>
        </div>
      )}

      {!hints.isReadOnlyForeign && isFailed && (
        <div className="grid gap-2.5 border-t border-[var(--atlas-border-subtle)] pt-3 sm:grid-cols-2">
          <div className="rounded-lg border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/60 p-3 space-y-1">
            <p className="font-semibold text-[var(--atlas-text-primary)]">
              Retry Failed Steps
            </p>
            <p className="text-[11px] leading-relaxed text-[var(--atlas-text-secondary)]">
              {hints.canRetry
                ? "Re-runs only eligible failed steps against the existing validated DAG plan."
                : retriesLeft === 0
                  ? "Retry budget exhausted for this mission."
                  : "Requires update and tool execution permissions."}
            </p>
          </div>
          <div className="rounded-lg border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/60 p-3 space-y-1">
            <p className="font-semibold text-[var(--atlas-text-primary)]">
              Retry with Replan
            </p>
            <p className="text-[11px] leading-relaxed text-[var(--atlas-text-secondary)]">
              {hints.canRetryWithReplan
                ? "Generates a new validated plan revision and supersedes the failed plan."
                : replansLeft === 0
                  ? "Replan budget exhausted for this mission."
                  : retriesLeft === 0
                    ? "Retry budget exhausted for this mission."
                    : "Requires update permissions."}
            </p>
          </div>
        </div>
      )}

      {hints.isReadOnlyForeign && (
        <p className="text-[11px] text-[var(--atlas-text-muted)]">
          Recovery actions are restricted to the mission owner.
        </p>
      )}
    </section>
  );
}
