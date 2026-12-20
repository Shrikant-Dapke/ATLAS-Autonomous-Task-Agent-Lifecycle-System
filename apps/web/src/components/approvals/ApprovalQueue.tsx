"use client";

import Link from "next/link";
import type { ApprovalItem } from "@atlas/shared-types";
import {
  formatDateTime,
  formatRelativeTime,
  isApprovalOverduePending,
} from "@/lib/format";
import {
  EmptyState,
  ExpiryCountdown,
  HashChip,
  RiskBadge,
  StatusBadge,
} from "@/components/ui";
import { extractActionSummaryFields } from "./action-summary";

export function ApprovalQueue({ items }: { items: readonly ApprovalItem[] }) {
  if (!items.length) {
    return (
      <EmptyState
        title="No pending approvals"
        description="Actions requiring your authorization will appear here automatically."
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
                Action
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                Risk
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                Status
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                Expiry
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                Action Hash
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                Requested
              </th>
              <th scope="col" className="px-4 py-3 text-right font-medium">
                Review
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/80">
            {items.map((item) => {
              const summary = extractActionSummaryFields(item.action_summary_json);
              const overdue = isApprovalOverduePending(item.status, item.expires_at);
              return (
                <tr key={item.id} className="hover:bg-slate-900/80">
                  <td className="px-4 py-3 align-top">
                    <div className="font-medium text-slate-100">
                      {summary.toolName}
                      {summary.toolVersion && (
                        <span className="ml-1.5 font-mono text-[11px] font-normal text-slate-400">
                          v{summary.toolVersion}
                        </span>
                      )}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
                      {summary.resolvedTarget && (
                        <span className="rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 font-mono text-slate-300">
                          {summary.resolvedTarget}
                        </span>
                      )}
                      {summary.dataClassification && (
                        <span className="rounded border border-slate-800 bg-slate-950/70 px-1.5 py-0.5 text-slate-300">
                          {summary.dataClassification}
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="px-4 py-3 align-top">
                    <RiskBadge riskClass={item.risk_class} />
                  </td>
                  <td className="px-4 py-3 align-top">
                    <StatusBadge
                      status={item.status}
                      domain="approval"
                      labelOverride={overdue ? "Expired (awaiting sweep)" : undefined}
                    />
                  </td>
                  <td className="px-4 py-3 align-top">
                    <ExpiryCountdown
                      expiresAt={item.expires_at}
                      status={item.status}
                    />
                  </td>
                  <td className="px-4 py-3 align-top">
                    <HashChip hash={item.action_hash} />
                  </td>
                  <td className="px-4 py-3 align-top text-slate-300">
                    <div>{formatRelativeTime(item.requested_at)}</div>
                    <div className="text-[11px] text-slate-500">
                      {formatDateTime(item.requested_at)}
                    </div>
                  </td>
                  <td className="px-4 py-3 text-right align-top">
                    <Link
                      href={`/approvals/${encodeURIComponent(item.id)}`}
                      className="inline-flex items-center rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-3 py-1.5 text-xs font-medium text-cyan-200 hover:bg-cyan-500/25 whitespace-nowrap"
                    >
                      {overdue ? "Inspect" : "Review & Decide"}
                    </Link>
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
              className="rounded-xl border border-slate-800 bg-slate-900/60 p-4 space-y-3"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <p className="text-sm font-medium text-slate-100">
                    {summary.toolName}
                    {summary.toolVersion && (
                      <span className="ml-1.5 font-mono text-xs font-normal text-slate-400">
                        v{summary.toolVersion}
                      </span>
                    )}
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-400">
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
                  <span className="rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 font-mono text-[11px] text-slate-300">
                    {summary.resolvedTarget}
                  </span>
                )}
              </div>
              <div>
                <HashChip hash={item.action_hash} label="Hash" />
              </div>
              <Link
                href={`/approvals/${encodeURIComponent(item.id)}`}
                className="inline-flex w-full items-center justify-center rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-3 py-2 text-xs font-medium text-cyan-200 hover:bg-cyan-500/25"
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
