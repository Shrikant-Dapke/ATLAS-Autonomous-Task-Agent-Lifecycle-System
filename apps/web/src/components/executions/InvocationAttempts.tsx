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
      <p className="rounded-xl border border-slate-800 bg-slate-900/40 px-4 py-3 text-xs text-slate-400">
        No tool invocation attempts recorded yet.
      </p>
    );
  }

  return (
    <ul className="space-y-3" aria-label="Tool invocation attempts">
      {invocations.map((inv) => (
        <li
          key={inv.id}
          className="rounded-xl border border-slate-800 bg-slate-900/60 p-4 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded border border-slate-700 bg-slate-950 px-2 py-0.5 font-mono text-[11px] font-medium text-slate-200">
                Attempt #{inv.attempt}
              </span>
              <StatusBadge status={inv.status} domain="execution" />
              <span className="font-medium text-xs text-slate-100">
                {inv.tool_name}
                <span className="ml-1 font-mono text-[11px] font-normal text-slate-400">
                  v{inv.tool_version}
                </span>
              </span>
              <span className="rounded border border-slate-800 bg-slate-950 px-2 py-0.5 font-mono text-[11px] text-slate-300">
                {inv.execution_location}
              </span>
              {inv.error_code && (
                <span className="rounded border border-rose-700/70 bg-rose-950/40 px-2 py-0.5 font-mono text-[11px] text-rose-200">
                  {inv.error_code}
                </span>
              )}
            </div>
            <time
              dateTime={inv.created_at}
              className="text-xs text-slate-400"
            >
              {formatDateTime(inv.created_at)}
            </time>
          </div>

          <dl className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
            <div className="rounded-lg border border-slate-800/80 bg-slate-950/50 p-2.5">
              <dt className="text-slate-400">Exit Code</dt>
              <dd className="mt-0.5 font-mono text-slate-100">
                {inv.exit_code !== null ? inv.exit_code : <span>&mdash;</span>}
              </dd>
            </div>
            <div className="rounded-lg border border-slate-800/80 bg-slate-950/50 p-2.5">
              <dt className="text-slate-400">Duration</dt>
              <dd className="mt-0.5 font-mono text-slate-100">
                {formatDurationMs(inv.duration_ms)}
              </dd>
            </div>
            <div className="rounded-lg border border-slate-800/80 bg-slate-950/50 p-2.5">
              <dt className="text-slate-400">Output Size</dt>
              <dd className="mt-0.5 font-mono text-slate-100">
                {formatBytes(inv.output_bytes)}
              </dd>
            </div>
            <div className="rounded-lg border border-slate-800/80 bg-slate-950/50 p-2.5">
              <dt className="text-slate-400">Input Hash</dt>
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
