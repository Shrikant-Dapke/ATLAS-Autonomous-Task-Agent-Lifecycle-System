"use client";

import Link from "next/link";
import type { DashboardSummary } from "@atlas/shared-types";
import { ExpiryCountdown, StatusBadge } from "@/components/ui";
import { formatDateTime } from "@/lib/format";
import { EXECUTION_STATUS_META, TASK_STATUS_META } from "@/lib/status-maps";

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

  const allTaskStatusKeys = Array.from(
    new Set([...Object.keys(TASK_STATUS_META), ...Object.keys(taskCounts)]),
  );
  const totalTasks = allTaskStatusKeys.reduce(
    (sum, key) => sum + safeCount(taskCounts, key),
    0,
  );

  const execSummary = summary.executions;
  const exec24hCounts = execSummary?.last_24h_by_status ?? {};
  const exec24hKeys = Array.from(
    new Set([
      ...Object.keys(EXECUTION_STATUS_META),
      ...Object.keys(exec24hCounts),
    ]),
  );
  const exec24hTotal = exec24hKeys.reduce(
    (sum, key) => sum + safeCount(exec24hCounts, key),
    0,
  );
  const exec24hNonZero = exec24hKeys
    .map((key) => ({ key, count: safeCount(exec24hCounts, key) }))
    .filter((entry) => entry.count > 0);

  const approvalSummary = summary.approvals;

  return (
    <section aria-label="Dashboard summary" className="space-y-4">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Link
          href="/tasks"
          className="group rounded-xl border border-slate-800 bg-slate-900/60 p-5 transition hover:border-cyan-500/40 hover:bg-slate-900"
        >
          <p className="text-xs font-medium uppercase tracking-wide text-slate-400">
            Active Tasks
          </p>
          <p className="mt-2 text-3xl font-semibold text-slate-100 group-hover:text-cyan-200">
            {summary.tasks.active_total}
          </p>
          <div className="mt-2 text-xs text-slate-400">
            {activeBreakdown.length > 0 ? (
              <span>
                {activeBreakdown
                  .slice(0, 3)
                  .map((item) => `${item.count} ${item.label.toLowerCase()}`)
                  .join(" | ")}
              </span>
            ) : (
              <span>No active tasks</span>
            )}
          </div>
        </Link>

        <Link
          href="/tasks"
          className="group rounded-xl border border-slate-800 bg-slate-900/60 p-5 transition hover:border-cyan-500/40 hover:bg-slate-900"
        >
          <p className="text-xs font-medium uppercase tracking-wide text-slate-400">
            Task Outcomes
          </p>
          <p className="mt-2 text-3xl font-semibold text-emerald-300">
            {completedTasks}
          </p>
          <p className="mt-2 text-xs text-slate-400">
            Completed &middot; {failedTasks} failed &middot;{" "}
            {cancelledExpiredTasks} cancelled/expired
          </p>
        </Link>

        {approvalSummary !== null && (
          <Link
            href="/approvals"
            className="group rounded-xl border border-slate-800 bg-slate-900/60 p-5 transition hover:border-amber-500/40 hover:bg-slate-900"
          >
            <p className="text-xs font-medium uppercase tracking-wide text-slate-400">
              Pending Approvals
            </p>
            <p
              className={`mt-2 text-3xl font-semibold ${
                approvalSummary.pending_total > 0
                  ? "text-amber-300"
                  : "text-slate-100"
              }`}
            >
              {approvalSummary.pending_total}
            </p>
            <div className="mt-2 text-xs text-slate-400">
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

        {execSummary !== null && (
          <Link
            href="/executions"
            className="group rounded-xl border border-slate-800 bg-slate-900/60 p-5 transition hover:border-cyan-500/40 hover:bg-slate-900"
          >
            <p className="text-xs font-medium uppercase tracking-wide text-slate-400">
              Executions (24h)
            </p>
            <div className="mt-2 flex items-baseline gap-2">
              <span className="text-3xl font-semibold text-cyan-300">
                {execSummary.active_total}
              </span>
              <span className="text-xs text-slate-400">active now</span>
            </div>
            <p className="mt-2 text-xs text-slate-400">
              {exec24hTotal} in 24h &middot;{" "}
              {safeCount(exec24hCounts, "completed")} ok &middot;{" "}
              {safeCount(exec24hCounts, "failed")} failed &middot;{" "}
              {safeCount(exec24hCounts, "denied")} denied &middot;{" "}
              {safeCount(exec24hCounts, "timed_out")} timed out
            </p>
          </Link>
        )}
      </div>

      <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-100">
            Task Lifecycle Distribution
          </h2>
          <span className="text-xs text-slate-400">
            {totalTasks} total {totalTasks === 1 ? "task" : "tasks"}
          </span>
        </div>
        {totalTasks === 0 ? (
          <p className="mt-3 text-xs text-slate-400">
            No tasks recorded yet. Status counts will populate as tasks progress.
          </p>
        ) : (
          <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
            {allTaskStatusKeys.map((status) => {
              const count = safeCount(taskCounts, status);
              return (
                <div
                  key={status}
                  className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 ${
                    count > 0
                      ? "border-slate-700 bg-slate-900/90"
                      : "border-slate-800/70 bg-slate-950/40 opacity-65"
                  }`}
                >
                  <StatusBadge status={status} domain="task" />
                  <span className="font-mono text-xs font-semibold text-slate-100">
                    {count}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {execSummary !== null && (
        <div className="rounded-xl border border-slate-800 bg-slate-900/50 px-5 py-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-100">
              Executions Last 24h Distribution
            </h2>
            <span className="text-xs text-slate-400">
              {exec24hTotal} {exec24hTotal === 1 ? "execution" : "executions"}
            </span>
          </div>
          {exec24hNonZero.length === 0 ? (
            <p className="mt-2 text-xs text-slate-400">
              No executions recorded in the last 24 hours.
            </p>
          ) : (
            <div className="mt-3 flex flex-wrap gap-2.5">
              {exec24hNonZero.map(({ key, count }) => (
                <div
                  key={key}
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-900/90 px-3 py-1.5"
                >
                  <StatusBadge status={key} domain="execution" />
                  <span className="font-mono text-xs font-semibold text-slate-100">
                    {count}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
