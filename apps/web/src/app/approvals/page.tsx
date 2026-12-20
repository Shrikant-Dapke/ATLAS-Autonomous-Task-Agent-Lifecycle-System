"use client";

import { useState } from "react";
import type { PaginatedApprovalsResponse } from "@atlas/shared-types";
import { AppShell } from "@/components/AppShell";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import { ApprovalHistory, ApprovalQueue } from "@/components/approvals";
import { ErrorState, LoadingState, Pagination } from "@/components/ui";
import { useAuth } from "@/lib/auth-context";
import { formatDateTime } from "@/lib/format";
import { useApiResource } from "@/lib/use-api-resource";

type ApprovalTab = "pending" | "history";

const PAGE_LIMIT = 20;
const HISTORY_FILTERS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "", label: "All" },
  { value: "pending", label: "Pending" },
  { value: "approved", label: "Approved" },
  { value: "rejected", label: "Rejected" },
  { value: "cancelled", label: "Cancelled" },
  { value: "expired", label: "Expired" },
];

function ApprovalsCenterContent() {
  const { api, user } = useAuth();
  const [activeTab, setActiveTab] = useState<ApprovalTab>("pending");
  const [historyStatus, setHistoryStatus] = useState<string>("");
  const [offset, setOffset] = useState<number>(0);

  const effectiveStatus =
    activeTab === "pending" ? "pending" : historyStatus || undefined;

  const { data, error, isLoading, isRefreshing, lastUpdatedAt, refetch } =
    useApiResource<PaginatedApprovalsResponse>(
      (token) =>
        api.listApprovals(token, {
          // F5: always scope Approval Center lists to the current authenticated user.
          user_id: user!.id,
          status: effectiveStatus,
          limit: PAGE_LIMIT,
          offset,
        }),
      [user?.id, effectiveStatus ?? "", offset],
      {
        enabled: Boolean(user?.id),
        pollIntervalMs: activeTab === "pending" ? 15_000 : undefined,
      },
    );

  const handleTabChange = (nextTab: ApprovalTab) => {
    setActiveTab(nextTab);
    setOffset(0);
  };

  const handleHistoryFilterChange = (nextStatus: string) => {
    setHistoryStatus(nextStatus);
    setOffset(0);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label="Approval views"
          className="inline-flex rounded-xl border border-slate-800 bg-slate-900/70 p-1"
        >
          <button
            role="tab"
            type="button"
            aria-selected={activeTab === "pending"}
            onClick={() => handleTabChange("pending")}
            className={`rounded-lg px-4 py-1.5 text-xs font-medium transition-colors ${
              activeTab === "pending"
                ? "bg-cyan-500/20 text-cyan-200 border border-cyan-500/40"
                : "text-slate-300 hover:text-white"
            }`}
          >
            Pending Queue
          </button>
          <button
            role="tab"
            type="button"
            aria-selected={activeTab === "history"}
            onClick={() => handleTabChange("history")}
            className={`rounded-lg px-4 py-1.5 text-xs font-medium transition-colors ${
              activeTab === "history"
                ? "bg-cyan-500/20 text-cyan-200 border border-cyan-500/40"
                : "text-slate-300 hover:text-white"
            }`}
          >
            History
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs text-slate-400">
          {lastUpdatedAt && (
            <span>Updated {formatDateTime(lastUpdatedAt)}</span>
          )}
          <button
            type="button"
            disabled={isRefreshing}
            onClick={() => void refetch()}
            className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50"
          >
            {isRefreshing ? "Refreshing..." : "Refresh"}
          </button>
        </div>
      </div>

      {activeTab === "history" && (
        <div
          role="group"
          aria-label="Filter history by status"
          className="flex flex-wrap items-center gap-2"
        >
          {HISTORY_FILTERS.map((filter) => {
            const selected = historyStatus === filter.value;
            return (
              <button
                key={filter.value || "all"}
                type="button"
                aria-pressed={selected}
                onClick={() => handleHistoryFilterChange(filter.value)}
                className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                  selected
                    ? "border-cyan-500/50 bg-cyan-500/15 text-cyan-200"
                    : "border-slate-800 bg-slate-900/70 text-slate-300 hover:border-slate-700 hover:text-white"
                }`}
              >
                {filter.label}
              </button>
            );
          })}
        </div>
      )}

      {isLoading && <LoadingState label="Loading approval requests..." rows={4} />}

      {!isLoading && error !== null && (
        <ErrorState
          error={error}
          title="Unable to load approvals"
          onRetry={() => void refetch()}
        />
      )}

      {!isLoading && error === null && data && (
        <div className="space-y-4">
          {activeTab === "pending" ? (
            <ApprovalQueue items={data.items} />
          ) : (
            <ApprovalHistory items={data.items} statusFilter={historyStatus} />
          )}
          <Pagination
            total={data.total}
            limit={data.limit}
            offset={data.offset}
            onPageChange={setOffset}
          />
        </div>
      )}
    </div>
  );
}

export default function ApprovalsPage() {
  return (
    <AppShell
      title="Approval Center"
      subtitle="Review pending action authorizations and inspect your complete approval history."
    >
      <ProtectedRoute requiredPermission="approvals:read:own">
        <ApprovalsCenterContent />
      </ProtectedRoute>
    </AppShell>
  );
}
