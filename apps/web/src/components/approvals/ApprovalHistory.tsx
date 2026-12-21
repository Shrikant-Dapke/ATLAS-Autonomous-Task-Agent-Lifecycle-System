"use client";

import Link from "next/link";
import type { ApprovalItem } from "@atlas/shared-types";
import { formatDateTime, isApprovalOverduePending } from "@/lib/format";
import { EmptyState, RiskBadge, StatusBadge } from "@/components/ui";
import { extractActionSummaryFields } from "./action-summary";

export function ApprovalHistory({
  items,
  statusFilter,
}: {
  items: readonly ApprovalItem[];
  statusFilter: string;
}) {
  if (!items.length) {
    return (
      <EmptyState
        title="No matching approvals"
        description={
          statusFilter
            ? `No approvals found with status "${statusFilter}".`
            : "Your approval decisions, expirations, and cancellations will appear here."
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
                Status
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                Action
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                Risk
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                Timeline
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                Reason
              </th>
              <th scope="col" className="px-4 py-3 text-right font-medium">
                Details
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--atlas-border-subtle)]">
            {items.map((item) => {
              const summary = extractActionSummaryFields(item.action_summary_json);
              const overdue = isApprovalOverduePending(item.status, item.expires_at);
              return (
                <tr
                  key={item.id}
                  className="transition-colors hover:bg-[var(--atlas-bg-elevated)]/55"
                >
                  <td className="px-4 py-3.5 align-top">
                    <StatusBadge
                      status={item.status}
                      domain="approval"
                      labelOverride={overdue ? "Expired (awaiting sweep)" : undefined}
                    />
                  </td>
                  <td className="px-4 py-3.5 align-top">
                    <div className="font-semibold text-[var(--atlas-text-primary)]">
                      {summary.toolName}
                      {summary.toolVersion && (
                        <span className="ml-1.5 font-mono text-[11px] font-normal text-[var(--atlas-text-muted)]">
                          v{summary.toolVersion}
                        </span>
                      )}
                    </div>
                    {summary.resolvedTarget && (
                      <span className="mt-1 inline-block rounded-md border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--atlas-text-secondary)]">
                        {summary.resolvedTarget}
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3.5 align-top">
                    <RiskBadge riskClass={item.risk_class} />
                  </td>
                  <td className="px-4 py-3.5 align-top text-[11px] tabular-nums text-[var(--atlas-text-secondary)] space-y-0.5">
                    <div>
                      <span className="text-[var(--atlas-text-muted)]">Req:</span>{" "}
                      {formatDateTime(item.requested_at)}
                    </div>
                    {item.decided_at && (
                      <div>
                        <span className="text-[var(--atlas-text-muted)]">
                          Decided:
                        </span>{" "}
                        {formatDateTime(item.decided_at)}
                      </div>
                    )}
                    {item.consumed_at && (
                      <div>
                        <span className="text-[var(--atlas-text-muted)]">
                          Consumed:
                        </span>{" "}
                        {formatDateTime(item.consumed_at)}
                        {item.consumed_by_attempt !== null
                          ? ` (attempt ${item.consumed_by_attempt})`
                          : ""}
                      </div>
                    )}
                  </td>
                  <td className="max-w-xs px-4 py-3.5 align-top text-[var(--atlas-text-secondary)] break-words">
                    {item.decision_reason || (
                      <span className="text-[var(--atlas-text-muted)]">—</span>
                    )}
                  </td>
                  <td className="px-4 py-3.5 text-right align-top">
                    <Link
                      href={`/approvals/${encodeURIComponent(item.id)}`}
                      className="inline-flex items-center rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-1.5 text-xs font-medium text-[var(--atlas-text-primary)] transition-colors hover:bg-[var(--atlas-bg-elevated)] whitespace-nowrap"
                    >
                      View Details
                    </Link>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Mobile stacked cards */}
      <ul className="space-y-3 md:hidden" aria-label="Approval history">
        {items.map((item) => {
          const summary = extractActionSummaryFields(item.action_summary_json);
          const overdue = isApprovalOverduePending(item.status, item.expires_at);
          return (
            <li
              key={item.id}
              className="rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-4 space-y-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <StatusBadge
                  status={item.status}
                  domain="approval"
                  labelOverride={overdue ? "Expired (awaiting sweep)" : undefined}
                />
                <RiskBadge riskClass={item.risk_class} />
              </div>
              <p className="text-sm font-semibold text-[var(--atlas-text-primary)] break-words">
                {summary.toolName}
                {summary.toolVersion && (
                  <span className="ml-1.5 font-mono text-xs font-normal text-[var(--atlas-text-muted)]">
                    v{summary.toolVersion}
                  </span>
                )}
              </p>
              <div className="text-[11px] tabular-nums text-[var(--atlas-text-muted)] space-y-0.5">
                <div>Requested: {formatDateTime(item.requested_at)}</div>
                {item.decided_at && (
                  <div>Decided: {formatDateTime(item.decided_at)}</div>
                )}
              </div>
              {item.decision_reason && (
                <p className="text-xs text-[var(--atlas-text-secondary)] break-words">
                  {item.decision_reason}
                </p>
              )}
              <Link
                href={`/approvals/${encodeURIComponent(item.id)}`}
                className="inline-flex w-full items-center justify-center rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-2 text-xs font-medium text-[var(--atlas-text-primary)] hover:bg-[var(--atlas-bg-elevated)]"
              >
                View Details
              </Link>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
