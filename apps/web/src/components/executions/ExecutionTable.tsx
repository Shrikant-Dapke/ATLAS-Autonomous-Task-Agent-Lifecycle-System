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
  taskTitleById,
  agentNameByVersionId,
}: {
  items: readonly ExecutionSummary[];
  hasActiveFilters: boolean;
  onClearFilters?: () => void;
  taskTitleById?: ReadonlyMap<string, string>;
  agentNameByVersionId?: ReadonlyMap<string, string>;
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
              className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--atlas-text-primary)] hover:bg-[var(--atlas-bg-elevated)]"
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
      <div className="hidden overflow-x-auto rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] md:block">
        <table className="min-w-full divide-y divide-[var(--atlas-border-subtle)] text-left text-xs">
          <thead className="bg-[var(--atlas-bg-canvas)]/70 text-[11px] uppercase tracking-wider text-[var(--atlas-text-muted)]">
            <tr>
              <th scope="col" className="px-4 py-3 font-medium">
                Tool &amp; Agent
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                Status
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                Risk
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                Mission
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
          <tbody className="divide-y divide-[var(--atlas-border-subtle)]">
            {items.map((item) => {
              const missionTitle = item.task_id
                ? taskTitleById?.get(item.task_id) ?? null
                : null;
              const agentName = item.agent_version_id
                ? agentNameByVersionId?.get(item.agent_version_id) ?? null
                : null;
              const rowToneClass =
                item.status === "failed" ||
                item.status === "denied" ||
                item.status === "timed_out"
                  ? "border-l-2 border-l-[var(--atlas-status-danger)]"
                  : item.status === "awaiting_approval"
                    ? "border-l-2 border-l-[var(--atlas-status-warn)]"
                    : item.status === "running" || item.status === "queued"
                      ? "border-l-2 border-l-[var(--atlas-accent-primary)]"
                      : "border-l-2 border-l-transparent";

              return (
                <tr
                  key={item.id}
                  className={`transition-colors hover:bg-[var(--atlas-bg-elevated)]/55 ${rowToneClass}`}
                >
                  <td className="px-4 py-3.5 align-top">
                    <div className="font-semibold text-[var(--atlas-text-primary)]">
                      {item.tool_name}
                      <span className="ml-1.5 font-mono text-[11px] font-normal text-[var(--atlas-text-muted)]">
                        v{item.tool_version}
                      </span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--atlas-text-secondary)]">
                      <span className="rounded-md border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-1.5 py-0.5 font-mono text-[var(--atlas-text-primary)]">
                        {item.execution_location}
                      </span>
                      <span className="rounded-md border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-elevated)] px-1.5 py-0.5 tabular-nums text-[var(--atlas-text-secondary)]">
                        Attempt #{item.attempt}
                      </span>
                      {agentName && (
                        <span className="rounded-md border border-[var(--atlas-accent-secondary)]/35 bg-[var(--atlas-accent-secondary)]/10 px-1.5 py-0.5 text-[var(--atlas-accent-secondary)]">
                          {agentName}
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="px-4 py-3.5 align-top">
                    <StatusBadge status={item.status} domain="execution" />
                  </td>
                  <td className="px-4 py-3.5 align-top">
                    <RiskBadge riskClass={item.risk_class} />
                  </td>
                  <td className="px-4 py-3.5 align-top max-w-[220px]">
                    {item.task_id ? (
                      <Link
                        href={`/tasks/${encodeURIComponent(item.task_id)}`}
                        prefetch={false}
                        title={item.task_id}
                        className={`hover:underline ${
                          missionTitle
                            ? "font-medium text-[var(--atlas-text-primary)] hover:text-[var(--atlas-accent-primary)] line-clamp-2"
                            : "font-mono text-[var(--atlas-accent-primary)] whitespace-nowrap"
                        }`}
                      >
                        {missionTitle ?? truncateHash(item.task_id, 8, 4)}
                      </Link>
                    ) : (
                      <span className="text-[var(--atlas-text-muted)]">
                        Direct run
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3.5 align-top font-mono tabular-nums text-[var(--atlas-text-primary)] whitespace-nowrap">
                    {formatDurationBetween(item.started_at, item.finished_at)}
                  </td>
                  <td className="px-4 py-3.5 align-top text-[var(--atlas-text-secondary)]">
                    <div>{formatRelativeTime(item.created_at)}</div>
                    <div className="text-[11px] tabular-nums text-[var(--atlas-text-muted)]">
                      {formatDateTime(item.created_at)}
                    </div>
                  </td>
                  <td className="px-4 py-3.5 text-right align-top">
                    <Link
                      href={`/executions/${encodeURIComponent(item.id)}`}
                      className="inline-flex items-center rounded-lg border border-[var(--atlas-accent-primary)]/40 bg-[var(--atlas-accent-primary-soft)] px-3 py-1.5 text-xs font-medium text-[var(--atlas-accent-primary)] transition-colors hover:bg-[var(--atlas-accent-primary)]/20 whitespace-nowrap"
                    >
                      Inspect
                    </Link>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Mobile stacked cards */}
      <ul className="space-y-3 md:hidden" aria-label="Executions">
        {items.map((item) => {
          const missionTitle = item.task_id
            ? taskTitleById?.get(item.task_id) ?? null
            : null;
          const agentName = item.agent_version_id
            ? agentNameByVersionId?.get(item.agent_version_id) ?? null
            : null;
          return (
            <li
              key={item.id}
              className="rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-4 space-y-3"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-[var(--atlas-text-primary)] break-words">
                    {item.tool_name}
                    <span className="ml-1.5 font-mono text-xs font-normal text-[var(--atlas-text-muted)]">
                      v{item.tool_version}
                    </span>
                  </p>
                  <p className="mt-0.5 text-[11px] tabular-nums text-[var(--atlas-text-muted)]">
                    {formatDateTime(item.created_at)}
                  </p>
                </div>
                <RiskBadge riskClass={item.risk_class} />
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <StatusBadge status={item.status} domain="execution" />
                <span className="rounded-md border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--atlas-text-primary)]">
                  {item.execution_location}
                </span>
                <span className="text-[11px] tabular-nums text-[var(--atlas-text-muted)]">
                  Attempt #{item.attempt}
                </span>
                <span className="font-mono text-[11px] tabular-nums text-[var(--atlas-text-primary)]">
                  {formatDurationBetween(item.started_at, item.finished_at)}
                </span>
                {agentName && (
                  <span className="rounded-md border border-[var(--atlas-accent-secondary)]/35 bg-[var(--atlas-accent-secondary)]/10 px-1.5 py-0.5 text-[11px] text-[var(--atlas-accent-secondary)]">
                    {agentName}
                  </span>
                )}
              </div>
              {item.task_id && (
                <div className="text-[11px] text-[var(--atlas-text-muted)]">
                  Mission:{" "}
                  <Link
                    href={`/tasks/${encodeURIComponent(item.task_id)}`}
                    prefetch={false}
                    className="text-[var(--atlas-accent-primary)] hover:underline break-words"
                  >
                    {missionTitle ?? item.task_id}
                  </Link>
                </div>
              )}
              <Link
                href={`/executions/${encodeURIComponent(item.id)}`}
                className="inline-flex w-full items-center justify-center rounded-lg border border-[var(--atlas-accent-primary)]/40 bg-[var(--atlas-accent-primary-soft)] px-3 py-2 text-xs font-medium text-[var(--atlas-accent-primary)] hover:bg-[var(--atlas-accent-primary)]/20"
              >
                Inspect
              </Link>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
