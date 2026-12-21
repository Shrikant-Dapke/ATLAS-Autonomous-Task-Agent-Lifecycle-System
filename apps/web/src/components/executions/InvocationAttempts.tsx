"use client";

import type { ToolInvocationItem } from "@atlas/shared-types";
import { formatBytes, formatDateTime, formatDurationMs } from "@/lib/format";
import { HashChip, StatusBadge } from "@/components/ui";

export function InvocationAttempts({
  invocations,
}: {
  invocations: readonly ToolInvocationItem[];
}) {
  if (!invocations.length) {
    return (
      <p className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/50 px-4 py-3 text-xs text-[var(--atlas-text-muted)]">
        No tool invocation attempts recorded yet.
      </p>
    );
  }

  return (
    <ul className="space-y-3" aria-label="Tool invocation attempts">
      {invocations.map((inv) => (
        <li
          key={inv.id}
          className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/60 p-4 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-md border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums text-[var(--atlas-text-primary)]">
                Attempt #{inv.attempt}
              </span>
              <StatusBadge status={inv.status} domain="execution" />
              <span className="text-xs font-medium text-[var(--atlas-text-primary)]">
                {inv.tool_name}
                <span className="ml-1 font-mono text-[11px] font-normal text-[var(--atlas-text-muted)]">
                  v{inv.tool_version}
                </span>
              </span>
              <span className="rounded-md border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] px-2 py-0.5 font-mono text-[11px] text-[var(--atlas-text-secondary)]">
                {inv.execution_location}
              </span>
              {inv.error_code && (
                <span className="rounded-md border border-[var(--atlas-status-danger)]/45 bg-[var(--atlas-status-danger-soft)] px-2 py-0.5 font-mono text-[11px] text-[var(--atlas-status-danger)]">
                  {inv.error_code}
                </span>
              )}
            </div>
            <time
              dateTime={inv.created_at}
              className="text-xs tabular-nums text-[var(--atlas-text-muted)]"
            >
              {formatDateTime(inv.created_at)}
            </time>
          </div>

          <dl className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
            <div className="rounded-lg border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-2.5">
              <dt className="text-[11px] uppercase tracking-wider text-[var(--atlas-text-muted)]">
                Exit Code
              </dt>
              <dd className="mt-0.5 font-mono tabular-nums text-[var(--atlas-text-primary)]">
                {inv.exit_code !== null ? inv.exit_code : <span>&mdash;</span>}
              </dd>
            </div>
            <div className="rounded-lg border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-2.5">
              <dt className="text-[11px] uppercase tracking-wider text-[var(--atlas-text-muted)]">
                Duration
              </dt>
              <dd className="mt-0.5 font-mono tabular-nums text-[var(--atlas-text-primary)]">
                {formatDurationMs(inv.duration_ms)}
              </dd>
            </div>
            <div className="rounded-lg border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-2.5">
              <dt className="text-[11px] uppercase tracking-wider text-[var(--atlas-text-muted)]">
                Output Size
              </dt>
              <dd className="mt-0.5 font-mono tabular-nums text-[var(--atlas-text-primary)]">
                {formatBytes(inv.output_bytes)}
              </dd>
            </div>
            <div className="rounded-lg border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-2.5">
              <dt className="text-[11px] uppercase tracking-wider text-[var(--atlas-text-muted)]">
                Input Hash
              </dt>
              <dd className="mt-0.5">
                <HashChip hash={inv.input_hash} />
              </dd>
            </div>
          </dl>
        </li>
      ))}
    </ul>
  );
}
