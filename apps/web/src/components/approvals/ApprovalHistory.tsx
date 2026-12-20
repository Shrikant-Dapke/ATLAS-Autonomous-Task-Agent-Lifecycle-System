"use client";

import Link from "next/link";
import type { ApprovalItem } from "@atlas/shared-types";
import { formatDateTime, isApprovalOverduePending } from "@/lib/format";
import { EmptyState, HashChip, RiskBadge, StatusBadge } from "@/components/ui";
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
      <div className="hidden overflow-x-auto rounded-xl border border-slate-800 bg-slate-900/50 md:block">
        <table className="min-w-full divide-y divide-slate-800 text-left text-xs">
          <thead className="bg-slate-900/90 text-[11px] uppercase tracking-wide text-slate-400">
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
                Action Hash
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
          <tbody className="divide-y divide-slate-800/80">
            {items.map((item) => {
              const summary = extractActionSummaryFields(item.action_summary_json);
              const overdue = isApprovalOverduePending(item.status, item.expires_at);
              return (
                <tr key={item.id} className="hover:bg-slate-900/80">
                  <td className="px-4 py-3 align-top">
                    <StatusBadge
                      status={item.status}
                      domain="approval"
                      labelOverride={overdue ? "Expired (awaiting sweep)" : undefined}
                    />
                  </td>
                  <td className="px-4 py-3 align-top">
                    <div className="font-medium text-slate-100">
                      {summary.toolName}
                      {summary.toolVersion && (
                        <span className="ml-1.5 font-mono text-[11px] font-normal text-slate-400">
                          v{summary.toolVersion}
                        </span>
                      )}
                    </div>
                    {summary.resolvedTarget && (
                      <span className="mt-1 inline-block rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 font-mono text-[11px] text-slate-300">
                        {summary.resolvedTarget}
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3 align-top">
                    <RiskBadge riskClass={item.risk_class} />
                  </td>
                  <td className="px-4 py-3 align-top">
                    <HashChip hash={item.action_hash} />
                  </td>
                  <td className="px-4 py-3 align-top text-[11px] text-slate-300 space-y-0.5">
                    <div>
                      <span className="text-slate-500">Req:</span>{" "}
                      {formatDateTime(item.requested_at)}
                    </div>
                    {item.decided_at && (
                      <div>
                        <span className="text-slate-500">Decided:</span>{" "}
                        {formatDateTime(item.decided_at)}
                      </div>
                    )}
                    {item.consumed_at && (
                      <div>
                        <span className="text-slate-500">Consumed:</span>{" "}
                        {formatDateTime(item.consumed_at)}
                        {item.consumed_by_attempt !== null
                          ? ` (attempt ${item.consumed_by_attempt})`
                          : ""}
                      </div>
                    )}
                  </td>
                  <td className="max-w-xs px-4 py-3 align-top text-slate-300 break-words">
                    {item.decision_reason || (
                      <span className="text-slate-500">—</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-right align-top">
                    <Link
                      href={`/approvals/${encodeURIComponent(item.id)}`}
                      className="inline-flex items-center rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 whitespace-nowrap"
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
              className="rounded-xl border border-slate-800 bg-slate-900/60 p-4 space-y-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <StatusBadge
                  status={item.status}
                  domain="approval"
                  labelOverride={overdue ? "Expired (awaiting sweep)" : undefined}
                />
                <RiskBadge riskClass={item.risk_class} />
              </div>
              <p className="text-sm font-medium text-slate-100">
                {summary.toolName}
                {summary.toolVersion && (
                  <span className="ml-1.5 font-mono text-xs font-normal text-slate-400">
                    v{summary.toolVersion}
                  </span>
                )}
              </p>
              <HashChip hash={item.action_hash} label="Hash" />
              <div className="text-[11px] text-slate-400 space-y-0.5">
                <div>Requested: {formatDateTime(item.requested_at)}</div>
                {item.decided_at && (
                  <div>Decided: {formatDateTime(item.decided_at)}</div>
                )}
              </div>
              {item.decision_reason && (
                <p className="text-xs text-slate-300 break-words">
                  {item.decision_reason}
                </p>
              )}
              <Link
                href={`/approvals/${encodeURIComponent(item.id)}`}
                className="inline-flex w-full items-center justify-center rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800"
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
