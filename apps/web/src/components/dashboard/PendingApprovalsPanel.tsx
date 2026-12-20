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

  return (
    <section
      aria-label="Pending approvals"
      className="rounded-xl border border-slate-800 bg-slate-900/60 p-5"
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <h2 className="text-sm font-semibold text-slate-100">
            Pending Approvals
          </h2>
          <span
            className={`inline-flex items-center rounded-full border px-2 py-0.5 font-mono text-xs font-medium ${
              pendingTotal > 0
                ? "border-amber-500/40 bg-amber-500/10 text-amber-300"
                : "border-slate-700 bg-slate-800 text-slate-300"
            }`}
          >
            {pendingTotal}
          </span>
          {nextExpiresAt && (
            <span className="text-xs text-slate-400">
              Next expiry: {formatDateTime(nextExpiresAt)}
            </span>
          )}
        </div>
        <Link
          href="/approvals"
          className="text-xs font-medium text-cyan-300 hover:text-cyan-200"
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
        <div className="divide-y divide-slate-800/80 overflow-hidden rounded-lg border border-slate-800 bg-slate-950/40">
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
                    <span className="truncate font-mono text-sm font-medium text-slate-100">
                      {summary.toolName}
                    </span>
                    {summary.toolVersion && (
                      <span className="text-xs text-slate-400">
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
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-400">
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
                    className={`rounded-lg border px-3 py-1.5 text-xs font-medium whitespace-nowrap ${
                      overdue
                        ? "border-slate-700 bg-slate-900 text-slate-200 hover:bg-slate-800"
                        : "border-amber-500/40 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25"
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
