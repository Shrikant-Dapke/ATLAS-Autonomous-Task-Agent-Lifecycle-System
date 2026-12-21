"use client";

import Link from "next/link";
import { getStatusMeta, TASK_STATUS_META } from "@/lib/status-maps";

const LIFECYCLE_ORDER = [
  "running",
  "awaiting_approval",
  "planning",
  "replanning",
  "verifying",
  "ready",
  "understanding",
  "created",
  "completed",
  "failed",
  "cancelled",
  "expired",
] as const;

const SEGMENT_COLOR_BY_STATUS: Record<string, string> = {
  running: "var(--atlas-accent-primary)",
  awaiting_approval: "var(--atlas-status-warn)",
  planning: "var(--atlas-accent-ai)",
  replanning: "var(--atlas-accent-ai)",
  verifying: "var(--atlas-accent-primary)",
  ready: "#38BDF8",
  understanding: "var(--atlas-accent-ai)",
  created: "var(--atlas-text-muted)",
  completed: "var(--atlas-status-ok)",
  failed: "var(--atlas-status-danger)",
  cancelled: "#64748B",
  expired: "#475569",
};

function safeCount(record: Record<string, number>, key: string): number {
  const value = record[key];
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : 0;
}

export function TaskLifecycleBar({
  byStatus,
}: {
  byStatus: Record<string, number>;
}) {
  const orderedKeys = Array.from(
    new Set([
      ...LIFECYCLE_ORDER,
      ...Object.keys(TASK_STATUS_META),
      ...Object.keys(byStatus ?? {}),
    ]),
  );

  const segments = orderedKeys
    .map((status) => {
      const count = safeCount(byStatus ?? {}, status);
      const meta = getStatusMeta(status, "task");
      return {
        status,
        label: meta.label,
        count,
        color: SEGMENT_COLOR_BY_STATUS[status] ?? "var(--atlas-text-muted)",
      };
    })
    .filter((segment) => segment.count > 0);

  const totalTasks = segments.reduce((sum, segment) => sum + segment.count, 0);

  const ariaBreakdown = segments
    .map((segment) => `${segment.count} ${segment.label.toLowerCase()}`)
    .join(", ");

  return (
    <div className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] px-4 py-3.5 sm:px-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-mono text-[11px] font-semibold uppercase tracking-wider text-[var(--atlas-text-secondary)]">
          Mission Lifecycle
        </h3>
        <span className="font-mono text-xs tabular-nums text-[var(--atlas-text-muted)]">
          {totalTasks} total {totalTasks === 1 ? "mission" : "missions"}
        </span>
      </div>

      {totalTasks === 0 ? (
        <p className="mt-2 text-xs text-[var(--atlas-text-muted)]">
          No missions recorded yet. Lifecycle distribution appears once your first mission is created.
        </p>
      ) : (
        <div className="mt-3 space-y-3">
          <div
            role="img"
            aria-label={`Mission lifecycle distribution: ${ariaBreakdown}`}
            className="flex h-2.5 w-full gap-0.5 overflow-hidden rounded-full bg-[var(--atlas-bg-elevated)]"
          >
            {segments.map((segment) => {
              const widthPct = (segment.count / totalTasks) * 100;
              return (
                <div
                  key={segment.status}
                  title={`${segment.label}: ${segment.count} (${Math.round(widthPct)}%)`}
                  style={{
                    width: `${widthPct}%`,
                    backgroundColor: segment.color,
                  }}
                  className="h-full min-w-[4px] transition-all duration-300"
                />
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {segments.map((segment) => (
              <Link
                key={segment.status}
                href={`/tasks?status=${encodeURIComponent(segment.status)}`}
                className="inline-flex items-center gap-1.5 rounded-md border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-elevated)]/65 px-2.5 py-1 text-xs transition hover:border-[var(--atlas-border-strong)]"
              >
                <span
                  aria-hidden="true"
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: segment.color }}
                />
                <span className="text-[var(--atlas-text-secondary)]">
                  {segment.label}
                </span>
                <span className="font-mono font-semibold tabular-nums text-[var(--atlas-text-primary)]">
                  {segment.count}
                </span>
              </Link>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
