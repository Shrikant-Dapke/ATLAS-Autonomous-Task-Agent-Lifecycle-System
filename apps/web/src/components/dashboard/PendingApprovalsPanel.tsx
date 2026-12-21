"use client";

import Link from "next/link";
import type { ApprovalItem } from "@atlas/shared-types";
import { extractActionSummaryFields } from "@/components/approvals";
import {
  EmptyState,
  ExpiryCountdown,
  RiskBadge,
  StatusBadge,
} from "@/components/ui";
import { formatDateTime, isApprovalOverduePending } from "@/lib/format";

function safeTimestampMs(iso: string): number {
  const ts = Date.parse(iso);
  return Number.isNaN(ts) ? Number.POSITIVE_INFINITY : ts;
}

export function PendingApprovalsPanel({
  items,
  pendingTotal,
  nextExpiresAt,
}: {
  items: readonly ApprovalItem[];
  pendingTotal: number;
  nextExpiresAt: string | null;
}) {
  const sortedItems = [...items].sort(
    (a, b) => safeTimestampMs(a.expires_at) - safeTimestampMs(b.expires_at),
  );
  const hasPending = pendingTotal > 0;

  return (
    <section
      aria-label="Pending approvals"
      className={`rounded-xl border p-4 sm:p-5 ${
        hasPending
          ? "border-[var(--atlas-status-warn)]/45 bg-[var(--atlas-bg-surface)]"
          : "border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)]/75"
      }`}
    >
      <div className="mb-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          {hasPending && (
            <span
              aria-hidden="true"
              className="h-2 w-2 rounded-full bg-[var(--atlas-status-warn)]"
            />
          )}
          <h2 className="text-sm font-semibold text-[var(--atlas-text-primary)]">
            Pending Approvals
          </h2>
          <span
            className={`inline-flex items-center rounded-full border px-2 py-0.5 font-mono text-xs font-medium tabular-nums ${
              hasPending
                ? "border-[var(--atlas-status-warn)]/45 bg-[var(--atlas-status-warn-soft)] text-[var(--atlas-status-warn)]"
                : "border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-elevated)] text-[var(--atlas-text-secondary)]"
            }`}
          >
            {pendingTotal}
          </span>
          {nextExpiresAt && (
            <span className="text-xs text-[var(--atlas-text-secondary)]">
              Next expiry: {formatDateTime(nextExpiresAt)}
            </span>
          )}
        </div>
        <Link
          href="/approvals"
          className="text-xs font-medium text-[var(--atlas-accent-primary)] hover:underline"
        >
          View all &rarr;
        </Link>
      </div>

      {sortedItems.length === 0 ? (
        <EmptyState
          title="No pending approvals"
          description="High-risk or approval-gated actions waiting for your decision will appear here."
        />
      ) : (
        <div className="divide-y divide-[var(--atlas-border-subtle)] overflow-hidden rounded-lg border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/60">
          {sortedItems.map((approval) => {
            const summary = extractActionSummaryFields(
              approval.action_summary_json,
            );
            const overdue = isApprovalOverduePending(
              approval.status,
              approval.expires_at,
            );
            return (
              <div
                key={approval.id}
                className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="truncate font-mono text-sm font-medium text-[var(--atlas-text-primary)]">
                      {summary.toolName}
                    </span>
                    {summary.toolVersion && (
                      <span className="font-mono text-xs text-[var(--atlas-text-muted)]">
                        v{summary.toolVersion}
                      </span>
                    )}
                    <RiskBadge riskClass={approval.risk_class} />
                    <StatusBadge
                      status={approval.status}
                      domain="approval"
                      labelOverride={
                        overdue ? "Expired (awaiting sweep)" : undefined
                      }
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--atlas-text-secondary)]">
                    {summary.resolvedTarget && (
                      <span>Target: {summary.resolvedTarget}</span>
                    )}
                    <span>Requested {formatDateTime(approval.requested_at)}</span>
                    <span className="inline-flex items-center gap-1.5">
                      <span>Expires:</span>
                      <ExpiryCountdown
                        expiresAt={approval.expires_at}
                        status={approval.status}
                      />
                    </span>
                  </div>
                </div>

                <div className="flex shrink-0 items-center">
                  <Link
                    href={`/approvals/${approval.id}`}
                    className={`whitespace-nowrap rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                      overdue
                        ? "border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-elevated)] text-[var(--atlas-text-primary)] hover:border-[var(--atlas-accent-primary)]/40"
                        : "border-[var(--atlas-status-warn)]/45 bg-[var(--atlas-status-warn-soft)] text-[var(--atlas-status-warn)] hover:brightness-110"
                    }`}
                  >
                    {overdue ? "Inspect" : "Review & Decide"}
                  </Link>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
