"use client";

import Link from "next/link";
import type { DashboardSummary } from "@atlas/shared-types";
import { ExpiryCountdown } from "@/components/ui";
import { formatDateTime } from "@/lib/format";
import { TASK_STATUS_META } from "@/lib/status-maps";
import { TaskLifecycleBar } from "./TaskLifecycleBar";

const ACTIVE_BREAKDOWN_KEYS = [
  "running",
  "awaiting_approval",
  "planning",
  "ready",
  "verifying",
  "replanning",
  "understanding",
  "created",
] as const;

function safeCount(record: Record<string, number>, key: string): number {
  const value = record[key];
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

export function SummaryCards({ summary }: { summary: DashboardSummary }) {
  const taskCounts = summary.tasks.by_status ?? {};
  const completedTasks = safeCount(taskCounts, "completed");
  const failedTasks = safeCount(taskCounts, "failed");
  const cancelledExpiredTasks =
    safeCount(taskCounts, "cancelled") + safeCount(taskCounts, "expired");

  const activeBreakdown = ACTIVE_BREAKDOWN_KEYS.map((key) => ({
    key,
    label: TASK_STATUS_META[key]?.label ?? key,
    count: safeCount(taskCounts, key),
  })).filter((item) => item.count > 0);

  const approvalSummary = summary.approvals;
  const execSummary = summary.executions;

  const visibleColumns = approvalSummary !== null ? "lg:grid-cols-4" : "lg:grid-cols-3";

  return (
    <section aria-label="Dashboard summary" className="space-y-3">
      {/* Unified Mission Overview Telemetry Strip */}
      <div
        className={`grid grid-cols-1 divide-y divide-[var(--atlas-border-subtle)] overflow-hidden rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] sm:grid-cols-2 sm:divide-y-0 ${visibleColumns}`}
      >
        <Link
          href="/tasks"
          className="group flex flex-col justify-between p-4 transition hover:bg-[var(--atlas-bg-elevated)]/60 sm:border-r sm:border-b sm:border-[var(--atlas-border-subtle)] lg:border-b-0 sm:p-5"
        >
          <p className="font-mono text-[11px] font-medium uppercase tracking-wider text-[var(--atlas-text-muted)]">
            Active Missions
          </p>
          <p className="mt-2 font-mono text-2xl font-semibold tabular-nums text-[var(--atlas-text-primary)] group-hover:text-[var(--atlas-accent-primary)] sm:text-3xl">
            {summary.tasks.active_total}
          </p>
          <p className="mt-1.5 text-xs text-[var(--atlas-text-secondary)]">
            {activeBreakdown.length > 0
              ? activeBreakdown
                  .slice(0, 3)
                  .map((item) => `${item.count} ${item.label.toLowerCase()}`)
                  .join(" · ")
              : "No active missions"}
          </p>
        </Link>

        {approvalSummary !== null && (
          <Link
            href="/approvals"
            className="group flex flex-col justify-between p-4 transition hover:bg-[var(--atlas-bg-elevated)]/60 sm:border-b sm:border-[var(--atlas-border-subtle)] lg:border-r lg:border-b-0 sm:p-5"
          >
            <p className="font-mono text-[11px] font-medium uppercase tracking-wider text-[var(--atlas-text-muted)]">
              Awaiting Approval
            </p>
            <p
              className={`mt-2 font-mono text-2xl font-semibold tabular-nums sm:text-3xl ${
                approvalSummary.pending_total > 0
                  ? "text-[var(--atlas-status-warn)]"
                  : "text-[var(--atlas-text-primary)]"
              }`}
            >
              {approvalSummary.pending_total}
            </p>
            <div className="mt-1.5 text-xs text-[var(--atlas-text-secondary)]">
              {approvalSummary.next_expires_at ? (
                <span
                  title={`Soonest expiry: ${formatDateTime(approvalSummary.next_expires_at)}`}
                  className="inline-flex flex-wrap items-center gap-1.5"
                >
                  <span>Next expires:</span>
                  <ExpiryCountdown
                    expiresAt={approvalSummary.next_expires_at}
                    status="pending"
                  />
                </span>
              ) : (
                <span>No pending approvals</span>
              )}
            </div>
          </Link>
        )}

        <Link
          href="/tasks?status=completed"
          className="group flex flex-col justify-between p-4 transition hover:bg-[var(--atlas-bg-elevated)]/60 sm:border-r sm:border-[var(--atlas-border-subtle)] sm:p-5"
        >
          <p className="font-mono text-[11px] font-medium uppercase tracking-wider text-[var(--atlas-text-muted)]">
            Completed
          </p>
          <p className="mt-2 font-mono text-2xl font-semibold tabular-nums text-[var(--atlas-status-ok)] sm:text-3xl">
            {completedTasks}
          </p>
          <p className="mt-1.5 text-xs text-[var(--atlas-text-secondary)]">
            {cancelledExpiredTasks > 0
              ? `${cancelledExpiredTasks} cancelled / expired`
              : "Finished missions"}
          </p>
        </Link>

        <Link
          href={failedTasks > 0 ? "/tasks?status=failed" : execSummary !== null ? "/executions" : "/tasks"}
          className="group flex flex-col justify-between p-4 transition hover:bg-[var(--atlas-bg-elevated)]/60 sm:p-5"
        >
          <p className="font-mono text-[11px] font-medium uppercase tracking-wider text-[var(--atlas-text-muted)]">
            Failed
          </p>
          <p
            className={`mt-2 font-mono text-2xl font-semibold tabular-nums sm:text-3xl ${
              failedTasks > 0
                ? "text-[var(--atlas-status-danger)]"
                : "text-[var(--atlas-text-primary)]"
            }`}
          >
            {failedTasks}
          </p>
          <p className="mt-1.5 text-xs text-[var(--atlas-text-secondary)]">
            {execSummary !== null
              ? `${execSummary.active_total} active execution${execSummary.active_total === 1 ? "" : "s"}`
              : failedTasks > 0
                ? "Open to retry or replan"
                : "All missions healthy"}
          </p>
        </Link>
      </div>

      <TaskLifecycleBar byStatus={taskCounts} />
    </section>
  );
}
