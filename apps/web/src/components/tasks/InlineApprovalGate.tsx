"use client";

import Link from "next/link";
import { useState } from "react";
import type { ApprovalItem } from "@atlas/shared-types";
import {
  DecisionPanel,
  extractActionSummaryFields,
} from "@/components/approvals";
import { ExpiryCountdown, RiskBadge, StatusBadge } from "@/components/ui";
import { isApprovalOverduePending, truncateHash } from "@/lib/format";

export function InlineApprovalGate({
  approvals,
  currentUserId,
  permissions,
  canDecideInline,
  onApprove,
  onReject,
  onCancel,
  onRefresh,
}: {
  approvals: readonly ApprovalItem[];
  currentUserId: string | null | undefined;
  permissions: readonly string[] | null | undefined;
  canDecideInline: boolean;
  onApprove: (
    approvalId: string,
    payload: { expected_action_hash: string; reason?: string },
  ) => Promise<ApprovalItem>;
  onReject: (
    approvalId: string,
    payload: { reason?: string },
  ) => Promise<ApprovalItem>;
  onCancel: (
    approvalId: string,
    payload: { reason?: string },
  ) => Promise<ApprovalItem>;
  onRefresh: () => Promise<unknown>;
}) {
  const [expandedId, setExpandedId] = useState<string | null>(null);

  if (approvals.length === 0) return null;

  return (
    <section
      aria-label="Pending Approvals Banner"
      className="space-y-3 rounded-2xl border border-[var(--atlas-status-warn)]/55 bg-[var(--atlas-bg-surface)] p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span
            aria-hidden="true"
            className="h-2 w-2 animate-pulse rounded-full bg-[var(--atlas-status-warn)]"
          />
          <h2 className="text-sm font-semibold text-[var(--atlas-status-warn)]">
            Pending Approvals Required ({approvals.length})
          </h2>
        </div>
        <Link
          href="/approvals"
          className="text-xs font-medium text-[var(--atlas-status-warn)] hover:underline"
        >
          Open Approval Center
        </Link>
      </div>

      <ul className="space-y-3">
        {approvals.map((ap) => {
          const overdue = isApprovalOverduePending(ap.status, ap.expires_at);
          const summary = extractActionSummaryFields(ap.action_summary_json);
          const isExpanded = expandedId === ap.id;

          return (
            <li
              key={ap.id}
              className="space-y-3 rounded-xl border border-[var(--atlas-status-warn)]/35 bg-[var(--atlas-bg-canvas)]/70 p-4 text-xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <StatusBadge
                    status={ap.status}
                    domain="approval"
                    labelOverride={
                      overdue ? "Expired (awaiting sweep)" : undefined
                    }
                  />
                  <RiskBadge riskClass={ap.risk_class} />
                  {summary.toolName && (
                    <span className="font-mono font-medium text-[var(--atlas-text-primary)]">
                      {summary.toolName}
                    </span>
                  )}
                  <span className="font-mono text-[var(--atlas-text-secondary)]">
                    Execution {truncateHash(ap.execution_id, 8, 4)}
                  </span>
                  <span className="inline-flex items-center gap-1 text-[var(--atlas-text-muted)]">
                    <span>Expires:</span>
                    <ExpiryCountdown
                      expiresAt={ap.expires_at}
                      status={ap.status}
                    />
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {canDecideInline && (
                    <button
                      type="button"
                      aria-expanded={isExpanded}
                      onClick={() =>
                        setExpandedId((prev) => (prev === ap.id ? null : ap.id))
                      }
                      className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-elevated)] px-3 py-1 font-medium text-[var(--atlas-text-primary)] transition hover:border-[var(--atlas-accent-primary)]/40"
                    >
                      {isExpanded ? "Hide Inline Controls" : "Decide Inline"}
                    </button>
                  )}
                  <Link
                    href={`/approvals/${encodeURIComponent(ap.id)}`}
                    className="rounded-lg border border-[var(--atlas-status-warn)]/45 bg-[var(--atlas-status-warn-soft)] px-3 py-1 font-medium text-[var(--atlas-status-warn)] transition hover:brightness-110"
                  >
                    Review &amp; Decide
                  </Link>
                </div>
              </div>

              {/* Authoritative DecisionPanel — never duplicated, hash/RBAC/confirmation preserved */}
              {isExpanded && canDecideInline && (
                <div className="border-t border-[var(--atlas-border-subtle)] pt-3">
                  <DecisionPanel
                    approval={ap}
                    currentUserId={currentUserId}
                    permissions={permissions}
                    isLocallyExpired={overdue}
                    onApprove={(payload) => onApprove(ap.id, payload)}
                    onReject={(payload) => onReject(ap.id, payload)}
                    onCancel={(payload) => onCancel(ap.id, payload)}
                    onRefresh={onRefresh}
                  />
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
