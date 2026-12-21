"use client";

import Link from "next/link";
import type { ApprovalItem } from "@atlas/shared-types";
import {
  formatDateTime,
  formatRelativeTime,
  isApprovalOverduePending,
  truncateHash,
} from "@/lib/format";
import {
  EmptyState,
  ExpiryCountdown,
  RiskBadge,
  StatusBadge,
} from "@/components/ui";
import { extractActionSummaryFields } from "./action-summary";

function getPriorityStripeClass(
  riskClass: string,
  overdue: boolean,
): string {
  if (overdue || riskClass === "critical") {
    return "border-l-2 border-l-[var(--atlas-status-danger)]";
  }
  if (riskClass === "high") {
    return "border-l-2 border-l-[var(--atlas-status-high)]";
  }
  return "border-l-2 border-l-[var(--atlas-status-warn)]";
}

export function ApprovalQueue({
  items,
  selectedId,
  onSelect,
}: {
  items: readonly ApprovalItem[];
  selectedId?: string | null;
  onSelect?: (approval: ApprovalItem) => void;
}) {
  if (!items.length) {
    return (
      <EmptyState
        title="No pending approvals"
        description="Actions requiring your authorization will appear here automatically."
      />
    );
  }

  const isCompact = Boolean(selectedId);
  const cellPad = isCompact ? "px-3 py-3 align-top" : "px-4 py-3.5 align-top";
  const headPad = isCompact ? "px-3 py-2.5 font-medium" : "px-4 py-3 font-medium";

  return (
    <div className="space-y-3">
      {/* Desktop table — redacted_input is intentionally never exposed in list rows */}
      <div className="hidden overflow-x-auto rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] md:block">
        <table className="min-w-full divide-y divide-[var(--atlas-border-subtle)] text-left text-xs">
          <thead className="bg-[var(--atlas-bg-canvas)]/70 text-[11px] uppercase tracking-wider text-[var(--atlas-text-muted)]">
            <tr>
              <th scope="col" className={headPad}>
                Action
              </th>
              <th scope="col" className={headPad}>
                Risk
              </th>
              <th scope="col" className={headPad}>
                Status
              </th>
              <th scope="col" className={headPad}>
                Expiry
              </th>
              <th
                scope="col"
                className={isCompact ? `${headPad} hidden 2xl:table-cell` : headPad}
              >
                Requested
              </th>
              <th scope="col" className={`${headPad} text-right`}>
                Review
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--atlas-border-subtle)]">
            {items.map((item) => {
              const summary = extractActionSummaryFields(item.action_summary_json);
              const overdue = isApprovalOverduePending(item.status, item.expires_at);
              const isSelected = selectedId === item.id;
              return (
                <tr
                  key={item.id}
                  data-selected={isSelected ? "true" : undefined}
                  className={`transition-colors ${getPriorityStripeClass(item.risk_class, overdue)} ${
                    isSelected
                      ? "bg-[var(--atlas-accent-primary-soft)]/55"
                      : "hover:bg-[var(--atlas-bg-elevated)]/55"
                  }`}
                >
                  <td className={cellPad}>
                    <div className="font-semibold text-[var(--atlas-text-primary)]">
                      {summary.toolName}
                      {summary.toolVersion && (
                        <span className="ml-1.5 font-mono text-[11px] font-normal text-[var(--atlas-text-muted)]">
                          v{summary.toolVersion}
                        </span>
                      )}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--atlas-text-secondary)]">
                      {summary.resolvedTarget && (
                        <span className="rounded-md border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-1.5 py-0.5 font-mono text-[var(--atlas-text-primary)]">
                          {summary.resolvedTarget}
                        </span>
                      )}
                      {summary.dataClassification && (
                        <span className="rounded-md border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-elevated)] px-1.5 py-0.5 text-[var(--atlas-text-secondary)]">
                          {summary.dataClassification}
                        </span>
                      )}
                      <span
                        className="font-mono text-[10px] text-[var(--atlas-text-muted)]"
                        title={item.execution_id}
                      >
                        exec {truncateHash(item.execution_id, 6, 4)}
                      </span>
                    </div>
                  </td>
                  <td className={cellPad}>
                    <RiskBadge riskClass={item.risk_class} />
                  </td>
                  <td className={cellPad}>
                    <StatusBadge
                      status={item.status}
                      domain="approval"
                      labelOverride={overdue ? "Expired (awaiting sweep)" : undefined}
                    />
                  </td>
                  <td className={`${cellPad} whitespace-nowrap`}>
                    <ExpiryCountdown
                      expiresAt={item.expires_at}
                      status={item.status}
                    />
                  </td>
                  <td
                    className={
                      isCompact
                        ? `${cellPad} hidden 2xl:table-cell text-[var(--atlas-text-secondary)]`
                        : `${cellPad} text-[var(--atlas-text-secondary)]`
                    }
                  >
                    <div>{formatRelativeTime(item.requested_at)}</div>
                    <div className="text-[11px] tabular-nums text-[var(--atlas-text-muted)]">
                      {formatDateTime(item.requested_at)}
                    </div>
                  </td>
                  <td className={`${cellPad} text-right`}>
                    <div
                      className={
                        isCompact
                          ? "inline-flex flex-col items-end gap-1.5"
                          : "inline-flex flex-wrap items-center justify-end gap-1.5"
                      }
                    >
                      {onSelect && (
                        <button
                          type="button"
                          onClick={() => onSelect(item)}
                          aria-pressed={isSelected}
                          className={`hidden xl:inline-flex items-center rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                            isSelected
                              ? "border-[var(--atlas-accent-primary)]/60 bg-[var(--atlas-accent-primary-soft)] text-[var(--atlas-accent-primary)]"
                              : "border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] text-[var(--atlas-text-secondary)] hover:text-[var(--atlas-text-primary)]"
                          }`}
                        >
                          {isSelected ? "Inspecting" : "Quick Inspect"}
                        </button>
                      )}
                      <Link
                        href={`/approvals/${encodeURIComponent(item.id)}`}
                        className="inline-flex items-center rounded-lg border border-[var(--atlas-accent-primary)]/40 bg-[var(--atlas-accent-primary-soft)] px-3 py-1.5 text-xs font-medium text-[var(--atlas-accent-primary)] transition-colors hover:bg-[var(--atlas-accent-primary)]/20 whitespace-nowrap"
                      >
                        {overdue ? "Inspect" : "Review & Decide"}
                      </Link>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Mobile stacked cards */}
      <ul className="space-y-3 md:hidden" aria-label="Pending approvals">
        {items.map((item) => {
          const summary = extractActionSummaryFields(item.action_summary_json);
          const overdue = isApprovalOverduePending(item.status, item.expires_at);
          return (
            <li
              key={item.id}
              className={`rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-4 space-y-3 ${getPriorityStripeClass(item.risk_class, overdue)}`}
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-[var(--atlas-text-primary)] break-words">
                    {summary.toolName}
                    {summary.toolVersion && (
                      <span className="ml-1.5 font-mono text-xs font-normal text-[var(--atlas-text-muted)]">
                        v{summary.toolVersion}
                      </span>
                    )}
                  </p>
                  <p className="mt-0.5 text-[11px] tabular-nums text-[var(--atlas-text-muted)]">
                    {formatDateTime(item.requested_at)}
                  </p>
                </div>
                <RiskBadge riskClass={item.risk_class} />
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <StatusBadge
                  status={item.status}
                  domain="approval"
                  labelOverride={overdue ? "Expired (awaiting sweep)" : undefined}
                />
                <ExpiryCountdown expiresAt={item.expires_at} status={item.status} />
                {summary.resolvedTarget && (
                  <span className="rounded-md border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--atlas-text-primary)]">
                    {summary.resolvedTarget}
                  </span>
                )}
              </div>
              <div className="font-mono text-[11px] text-[var(--atlas-text-muted)]">
                exec {truncateHash(item.execution_id, 6, 4)}
              </div>
              <Link
                href={`/approvals/${encodeURIComponent(item.id)}`}
                className="inline-flex w-full items-center justify-center rounded-lg border border-[var(--atlas-accent-primary)]/40 bg-[var(--atlas-accent-primary-soft)] px-3 py-2 text-xs font-medium text-[var(--atlas-accent-primary)] hover:bg-[var(--atlas-accent-primary)]/20"
              >
                {overdue ? "Inspect" : "Review & Decide"}
              </Link>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
