"use client";

import Link from "next/link";
import type { ExecutionSummary } from "@atlas/shared-types";
import {
  formatDateTime,
  formatDurationBetween,
  formatRelativeTime,
  truncateHash,
} from "@/lib/format";
import { EmptyState, RiskBadge, StatusBadge } from "@/components/ui";

export function ExecutionTable({
  items,
  hasActiveFilters,
  onClearFilters,
}: {
  items: readonly ExecutionSummary[];
  hasActiveFilters: boolean;
  onClearFilters?: () => void;
}) {
  if (!items.length) {
    return (
      <EmptyState
        title={hasActiveFilters ? "No matching executions" : "No executions yet"}
        description={
          hasActiveFilters
            ? "No executions matched the active filters. Try broadening or clearing your filters."
            : "Tool executions will appear here once tasks or direct tool runs are submitted."
        }
        action={
          hasActiveFilters && onClearFilters ? (
            <button
              type="button"
              onClick={onClearFilters}
              className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
            >
              Clear Filters
            </button>
          ) : undefined
        }
      />
    );
  }

  return (
    <div className="space-y-3">
      {/* Desktop table */}
      <div className="hidden overflow-x-auto rounded-xl border border-slate-800 bg-slate-900/50 md:block">
        <table className="min-w-full divide-y divide-slate-800 text-left text-xs">
          <thead className="bg-slate-900/90 text-[11px] uppercase tracking-wide text-slate-400">
            <tr>
              <th scope="col" className="px-4 py-3 font-medium">
                Tool
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                Status
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                Risk
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                Task
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                Duration
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                Created
              </th>
              <th scope="col" className="px-4 py-3 text-right font-medium">
                Inspect
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/80">
            {items.map((item) => (
              <tr key={item.id} className="hover:bg-slate-900/80">
                <td className="px-4 py-3 align-top">
                  <div className="font-medium text-slate-100">
                    {item.tool_name}
                    <span className="ml-1.5 font-mono text-[11px] font-normal text-slate-400">
                      v{item.tool_version}
                    </span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
                    <span className="rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 font-mono text-slate-300">
                      {item.execution_location}
                    </span>
                    <span className="rounded border border-slate-800 bg-slate-950/70 px-1.5 py-0.5 text-slate-300">
                      Attempt #{item.attempt}
                    </span>
                  </div>
                </td>
                <td className="px-4 py-3 align-top">
                  <StatusBadge status={item.status} domain="execution" />
                </td>
                <td className="px-4 py-3 align-top">
                  <RiskBadge riskClass={item.risk_class} />
                </td>
                <td className="px-4 py-3 align-top">
                  {item.task_id ? (
                    <Link
                      href={`/tasks/${encodeURIComponent(item.task_id)}`}
                      prefetch={false}
                      title={item.task_id}
                      className="font-mono text-cyan-300 hover:underline whitespace-nowrap"
                    >
                      {truncateHash(item.task_id, 8, 4)}
                    </Link>
                  ) : (
                    <span className="text-slate-500">&mdash;</span>
                  )}
                </td>
                <td className="px-4 py-3 align-top font-mono text-slate-200 whitespace-nowrap">
                  {formatDurationBetween(item.started_at, item.finished_at)}
                </td>
                <td className="px-4 py-3 align-top text-slate-300">
                  <div>{formatRelativeTime(item.created_at)}</div>
                  <div className="text-[11px] text-slate-500">
                    {formatDateTime(item.created_at)}
                  </div>
                </td>
                <td className="px-4 py-3 text-right align-top">
                  <Link
                    href={`/executions/${encodeURIComponent(item.id)}`}
                    className="inline-flex items-center rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-3 py-1.5 text-xs font-medium text-cyan-200 hover:bg-cyan-500/25 whitespace-nowrap"
                  >
                    Inspect
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Mobile stacked cards */}
      <ul className="space-y-3 md:hidden" aria-label="Executions">
        {items.map((item) => (
          <li
            key={item.id}
            className="rounded-xl border border-slate-800 bg-slate-900/60 p-4 space-y-3"
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <p className="text-sm font-medium text-slate-100">
                  {item.tool_name}
                  <span className="ml-1.5 font-mono text-xs font-normal text-slate-400">
                    v{item.tool_version}
                  </span>
                </p>
                <p className="mt-0.5 text-[11px] text-slate-400">
                  {formatDateTime(item.created_at)}
                </p>
              </div>
              <RiskBadge riskClass={item.risk_class} />
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <StatusBadge status={item.status} domain="execution" />
              <span className="rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 font-mono text-[11px] text-slate-300">
                {item.execution_location}
              </span>
              <span className="text-[11px] text-slate-400">
                Attempt #{item.attempt}
              </span>
              <span className="font-mono text-[11px] text-slate-300">
                {formatDurationBetween(item.started_at, item.finished_at)}
              </span>
            </div>
            {item.task_id && (
              <div className="text-[11px] text-slate-400">
                Task:{" "}
                <Link
                  href={`/tasks/${encodeURIComponent(item.task_id)}`}
                  prefetch={false}
                  className="font-mono text-cyan-300 hover:underline break-all"
                >
                  {item.task_id}
                </Link>
              </div>
            )}
            <Link
              href={`/executions/${encodeURIComponent(item.id)}`}
              className="inline-flex w-full items-center justify-center rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-3 py-2 text-xs font-medium text-cyan-200 hover:bg-cyan-500/25"
            >
              Inspect
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
