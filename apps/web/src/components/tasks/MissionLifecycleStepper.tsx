"use client";

import type { MissionDagProgress } from "@/lib/mission-dag";

const STAGES = [
  { key: "objective", label: "Objective" },
  { key: "plan", label: "Intent & Plan" },
  { key: "gate", label: "Ready / Gate" },
  { key: "execute", label: "Execution" },
  { key: "done", label: "Complete" },
] as const;

function resolveStageState(status: string): {
  activeIdx: number;
  failed: boolean;
  cancelled: boolean;
  warning: boolean;
} {
  switch (status) {
    case "created":
      return { activeIdx: 0, failed: false, cancelled: false, warning: false };
    case "understanding":
    case "planning":
    case "replanning":
      return { activeIdx: 1, failed: false, cancelled: false, warning: false };
    case "ready":
      return { activeIdx: 2, failed: false, cancelled: false, warning: false };
    case "awaiting_approval":
      return { activeIdx: 2, failed: false, cancelled: false, warning: true };
    case "running":
    case "verifying":
      return { activeIdx: 3, failed: false, cancelled: false, warning: false };
    case "completed":
      return { activeIdx: 5, failed: false, cancelled: false, warning: false };
    case "failed":
      return { activeIdx: 3, failed: true, cancelled: false, warning: false };
    case "cancelled":
    case "expired":
      return { activeIdx: 3, failed: false, cancelled: true, warning: false };
    default:
      return { activeIdx: 0, failed: false, cancelled: false, warning: false };
  }
}

export function MissionLifecycleStepper({
  status,
  progress,
}: {
  status: string;
  progress: MissionDagProgress | null;
}) {
  const { activeIdx, failed, cancelled, warning } = resolveStageState(status);

  return (
    <section
      aria-label="Mission lifecycle progress"
      className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] px-4 py-3.5 sm:px-5"
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <span className="font-mono text-[11px] font-semibold uppercase tracking-wider text-[var(--atlas-text-muted)]">
          Mission Lifecycle
        </span>
        {progress && progress.total > 0 && (
          <span className="font-mono text-xs tabular-nums text-[var(--atlas-text-secondary)]">
            {progress.completed}/{progress.total} steps completed
            {progress.running > 0 ? ` · ${progress.running} running` : ""}
            {progress.awaitingApproval > 0
              ? ` · ${progress.awaitingApproval} awaiting approval`
              : ""}
            {progress.failed > 0 ? ` · ${progress.failed} failed` : ""}
            {progress.blocked > 0 ? ` · ${progress.blocked} blocked` : ""}
          </span>
        )}
      </div>

      <ol className="grid grid-cols-2 gap-2 sm:grid-cols-5">
        {STAGES.map((stage, idx) => {
          const isComplete = idx < activeIdx && !cancelled;
          const isActive = idx === activeIdx;
          const isFailed = isActive && failed;
          const isWarn = isActive && warning;
          const isCancelled = isActive && cancelled;

          const dotClass = isFailed
            ? "bg-[var(--atlas-status-danger)] text-slate-950"
            : isWarn
              ? "bg-[var(--atlas-status-warn)] text-slate-950"
              : isCancelled
                ? "bg-[var(--atlas-text-muted)] text-slate-950"
                : isComplete
                  ? "bg-[var(--atlas-status-ok)] text-slate-950"
                  : isActive
                    ? "bg-[var(--atlas-accent-primary)] text-slate-950"
                    : "border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] text-[var(--atlas-text-muted)]";

          const barClass = isFailed
            ? "bg-[var(--atlas-status-danger)]"
            : isWarn
              ? "bg-[var(--atlas-status-warn)]"
              : isComplete
                ? "bg-[var(--atlas-status-ok)]"
                : isActive
                  ? "bg-[var(--atlas-accent-primary)]"
                  : "bg-[var(--atlas-bg-elevated)]";

          return (
            <li key={stage.key} className="space-y-1.5">
              <div className="flex items-center gap-2">
                <span
                  aria-current={isActive ? "step" : undefined}
                  className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full font-mono text-[10px] font-semibold ${dotClass}`}
                >
                  {isComplete ? "✓" : isFailed ? "!" : idx + 1}
                </span>
                <span
                  className={`truncate text-xs font-medium ${
                    isFailed
                      ? "text-[var(--atlas-status-danger)]"
                      : isWarn
                        ? "text-[var(--atlas-status-warn)]"
                        : isActive || isComplete
                          ? "text-[var(--atlas-text-primary)]"
                          : "text-[var(--atlas-text-muted)]"
                  }`}
                >
                  {stage.label}
                </span>
              </div>
              <div className={`h-1 w-full rounded-full ${barClass}`} />
            </li>
          );
        })}
      </ol>
    </section>
  );
}
