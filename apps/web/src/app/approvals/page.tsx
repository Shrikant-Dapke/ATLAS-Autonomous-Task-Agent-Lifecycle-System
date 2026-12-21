"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  ApprovalItem,
  DashboardSummary,
  ExecutionDetailResponse,
  PaginatedApprovalsResponse,
  TaskDetailResponse,
} from "@atlas/shared-types";
import { AppShell } from "@/components/AppShell";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import {
  ApprovalHistory,
  ApprovalQueue,
  DecisionPanel,
  describeRiskClass,
  extractActionSummaryFields,
} from "@/components/approvals";
import {
  ErrorState,
  ExpiryCountdown,
  LoadingState,
  Pagination,
  RiskBadge,
} from "@/components/ui";
import { AtlasApiError } from "@/lib/api-client";
import { useAuth } from "@/lib/auth-context";
import { formatDateTime, isApprovalOverduePending } from "@/lib/format";
import { useApiResource } from "@/lib/use-api-resource";
import { hasPermission } from "@/lib/validation";

type ApprovalTab = "pending" | "history";
type RiskFilter = "" | "low" | "medium" | "high" | "critical";
type PageSort = "expiry_asc" | "requested_desc";

const PAGE_LIMIT = 20;
const EXPIRING_SOON_MS = 10 * 60 * 1000;

const HISTORY_FILTERS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "", label: "All" },
  { value: "pending", label: "Pending" },
  { value: "approved", label: "Approved" },
  { value: "rejected", label: "Rejected" },
  { value: "cancelled", label: "Cancelled" },
  { value: "expired", label: "Expired" },
];

const RISK_FILTERS: ReadonlyArray<{ value: RiskFilter; label: string }> = [
  { value: "", label: "All Risks" },
  { value: "critical", label: "Critical" },
  { value: "high", label: "High" },
  { value: "medium", label: "Medium" },
  { value: "low", label: "Low" },
];

interface SplitInspectorContext {
  executionDetail: ExecutionDetailResponse | null;
  taskDetail: TaskDetailResponse | null;
  notice: string | null;
}

function SplitPaneApprovalInspector({
  approval,
  onClose,
  onDecisionRefresh,
}: {
  approval: ApprovalItem;
  onClose: () => void;
  onDecisionRefresh: () => Promise<unknown>;
}) {
  const { api, user, profile, authedRequest } = useAuth();
  const canReadExecutions = hasPermission(
    profile?.permissions,
    "executions:read:own",
  );
  const canReadTasks = hasPermission(profile?.permissions, "tasks:read:own");
  const [isLocallyExpired, setIsLocallyExpired] = useState(false);

  useEffect(() => {
    setIsLocallyExpired(false);
  }, [approval.id, approval.status, approval.expires_at]);

  const handleExpire = useCallback(() => {
    setIsLocallyExpired(true);
  }, []);

  const { data: ctx } = useApiResource<SplitInspectorContext>(
    async (token) => {
      let executionDetail: ExecutionDetailResponse | null = null;
      let taskDetail: TaskDetailResponse | null = null;
      const notices: string[] = [];

      if (canReadExecutions && typeof api.getExecutionDetail === "function") {
        try {
          executionDetail = await api.getExecutionDetail(
            token,
            approval.execution_id,
          );
        } catch (err) {
          if (err instanceof AtlasApiError && err.status === 401) throw err;
          notices.push("Execution context unavailable.");
        }
      }

      if (
        executionDetail?.execution.task_id &&
        canReadTasks &&
        typeof api.getTaskDetail === "function"
      ) {
        try {
          taskDetail = await api.getTaskDetail(
            token,
            executionDetail.execution.task_id,
          );
        } catch (err) {
          if (err instanceof AtlasApiError && err.status === 401) throw err;
        }
      }

      return {
        executionDetail,
        taskDetail,
        notice: notices.length ? notices.join(" ") : null,
      };
    },
    [approval.id, approval.execution_id, canReadExecutions, canReadTasks],
    {
      enabled: Boolean(user?.id && approval.id),
    },
  );

  const summary = extractActionSummaryFields(approval.action_summary_json);
  const riskInfo = describeRiskClass(approval.risk_class);
  const matchedStep =
    ctx?.executionDetail?.execution.step_id && ctx.taskDetail
      ? ctx.taskDetail.steps.find(
          (step) => step.id === ctx.executionDetail!.execution.step_id,
        ) ?? null
      : null;

  return (
    <aside
      aria-label="Quick approval inspector"
      className="hidden xl:flex xl:flex-col xl:sticky xl:top-20 space-y-4 min-w-0"
    >
      <div className="rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-5 space-y-4">
        <div className="flex items-start justify-between gap-2 border-b border-[var(--atlas-border-subtle)] pb-3">
          <div className="min-w-0 space-y-1">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-[var(--atlas-accent-primary)]">
              Quick Inspect
            </p>
            <h3 className="text-base font-semibold text-[var(--atlas-text-primary)] break-words">
              {summary.toolName}
              {summary.toolVersion && (
                <span className="ml-1.5 font-mono text-xs font-normal text-[var(--atlas-text-muted)]">
                  v{summary.toolVersion}
                </span>
              )}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close inspector"
            className="rounded-md border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] px-2 py-1 text-xs text-[var(--atlas-text-secondary)] hover:text-[var(--atlas-text-primary)]"
          >
            Close
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <RiskBadge riskClass={approval.risk_class} />
          <ExpiryCountdown
            expiresAt={approval.expires_at}
            status={approval.status}
            onExpire={handleExpire}
          />
          {summary.resolvedTarget && (
            <span className="rounded-md border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--atlas-text-primary)]">
              {summary.resolvedTarget}
            </span>
          )}
        </div>

        <p className="text-xs text-[var(--atlas-text-secondary)]">
          {riskInfo.summary}
        </p>

        {ctx?.taskDetail && (
          <div className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/60 p-3 space-y-1 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] uppercase tracking-wider text-[var(--atlas-text-muted)]">
                Mission
              </span>
              <Link
                href={`/tasks/${encodeURIComponent(ctx.taskDetail.task.id)}${matchedStep ? `?step=${encodeURIComponent(matchedStep.step_key)}` : ""}`}
                className="text-[11px] font-medium text-[var(--atlas-accent-primary)] hover:underline"
              >
                {matchedStep ? "Inspect DAG Node" : "View Task"}
              </Link>
            </div>
            <p className="font-medium text-[var(--atlas-text-primary)] break-words">
              {ctx.taskDetail.task.title}
            </p>
            {matchedStep && (
              <p className="text-[11px] text-[var(--atlas-text-secondary)]">
                Step {matchedStep.step_order}: {matchedStep.title}
              </p>
            )}
          </div>
        )}

        {ctx?.notice && (
          <p className="text-[11px] text-[var(--atlas-status-warn)]">
            {ctx.notice}
          </p>
        )}

        <Link
          href={`/approvals/${encodeURIComponent(approval.id)}`}
          className="inline-flex w-full items-center justify-center rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-2 text-xs font-medium text-[var(--atlas-text-primary)] transition-colors hover:bg-[var(--atlas-bg-elevated)]"
        >
          Open Full Review &amp; Policy Evidence
        </Link>
      </div>

      {/* Single authoritative DecisionPanel — zero duplicated security logic */}
      <DecisionPanel
        approval={approval}
        currentUserId={user?.id}
        permissions={profile?.permissions}
        isLocallyExpired={isLocallyExpired}
        onApprove={(payload) =>
          authedRequest((token) =>
            api.approveAction(token, approval.id, payload),
          )
        }
        onReject={(payload) =>
          authedRequest((token) =>
            api.rejectAction(token, approval.id, payload),
          )
        }
        onCancel={(payload) =>
          authedRequest((token) =>
            api.cancelApproval(token, approval.id, payload),
          )
        }
        onRefresh={onDecisionRefresh}
      />
    </aside>
  );
}

function ApprovalsCenterContent() {
  const { api, user, profile } = useAuth();
  const canReadSummary =
    hasPermission(profile?.permissions, "tasks:read:own") &&
    typeof api?.getDashboardSummary === "function";

  const [activeTab, setActiveTab] = useState<ApprovalTab>("pending");
  const [historyStatus, setHistoryStatus] = useState<string>("");
  const [offset, setOffset] = useState<number>(0);

  // Explicit current-page triage state (client-side over loaded page only)
  const [pageRiskFilter, setPageRiskFilter] = useState<RiskFilter>("");
  const [pageSearch, setPageSearch] = useState<string>("");
  const [pageSort, setPageSort] = useState<PageSort>("expiry_asc");
  const [selectedApprovalId, setSelectedApprovalId] = useState<string | null>(
    null,
  );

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

  // Best-effort real server aggregate overview from dashboard/summary
  const { data: summary, refetch: refetchSummary } =
    useApiResource<DashboardSummary | null>(
      async (token) => {
        try {
          return await api.getDashboardSummary(token);
        } catch (err) {
          if (err instanceof AtlasApiError && err.status === 401) throw err;
          return null;
        }
      },
      [user?.id],
      {
        enabled: Boolean(user?.id && canReadSummary),
        pollIntervalMs: activeTab === "pending" ? 30_000 : undefined,
      },
    );

  const handleRefreshAll = useCallback(async () => {
    await Promise.all([
      refetch(),
      canReadSummary ? refetchSummary() : Promise.resolve(null),
    ]);
  }, [refetch, refetchSummary, canReadSummary]);

  const handleTabChange = (nextTab: ApprovalTab) => {
    setActiveTab(nextTab);
    setOffset(0);
    setPageRiskFilter("");
    setPageSearch("");
    setSelectedApprovalId(null);
  };

  const handleHistoryFilterChange = (nextStatus: string) => {
    setHistoryStatus(nextStatus);
    setOffset(0);
  };

  const pageMetrics = useMemo(() => {
    const items = data?.items ?? [];
    const now = Date.now();
    let highCritical = 0;
    let expiringSoonOrOverdue = 0;
    for (const item of items) {
      if (item.risk_class === "high" || item.risk_class === "critical") {
        highCritical += 1;
      }
      if (item.status === "pending") {
        const expMs = new Date(item.expires_at).getTime();
        if (
          isApprovalOverduePending(item.status, item.expires_at, now) ||
          (!Number.isNaN(expMs) && expMs - now <= EXPIRING_SOON_MS)
        ) {
          expiringSoonOrOverdue += 1;
        }
      }
    }
    return {
      highCritical,
      expiringSoonOrOverdue,
    };
  }, [data?.items]);

  const visibleItems = useMemo(() => {
    const raw = data?.items ?? [];
    const query = pageSearch.trim().toLowerCase();
    const filtered = raw.filter((item) => {
      if (pageRiskFilter && item.risk_class !== pageRiskFilter) {
        return false;
      }
      if (query) {
        const summaryFields = extractActionSummaryFields(
          item.action_summary_json,
        );
        const haystack = [
          summaryFields.toolName,
          summaryFields.resolvedTarget ?? "",
          summaryFields.dataClassification ?? "",
          item.id,
          item.execution_id,
        ]
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(query)) return false;
      }
      return true;
    });

    const sorted = [...filtered];
    if (activeTab === "pending" && pageSort === "expiry_asc") {
      sorted.sort((a, b) => {
        const aExp = new Date(a.expires_at).getTime();
        const bExp = new Date(b.expires_at).getTime();
        return (Number.isNaN(aExp) ? Infinity : aExp) - (Number.isNaN(bExp) ? Infinity : bExp);
      });
    } else {
      sorted.sort((a, b) => {
        const aReq = new Date(a.requested_at).getTime();
        const bReq = new Date(b.requested_at).getTime();
        return (Number.isNaN(bReq) ? 0 : bReq) - (Number.isNaN(aReq) ? 0 : aReq);
      });
    }
    return sorted;
  }, [data?.items, pageRiskFilter, pageSearch, pageSort, activeTab]);

  const selectedApproval = useMemo(
    () =>
      activeTab === "pending" && selectedApprovalId
        ? data?.items.find((item) => item.id === selectedApprovalId) ?? null
        : null,
    [activeTab, selectedApprovalId, data?.items],
  );

  const pendingServerTotal =
    summary?.approvals?.pending_total ??
    (activeTab === "pending" ? data?.total ?? null : null);

  return (
    <div className="space-y-6">
      {/* Real Approval Overview Strip */}
      <section
        aria-label="Approval overview metrics"
        className="grid grid-cols-2 gap-3 lg:grid-cols-4"
      >
        <div className="rounded-2xl border border-[var(--atlas-status-warn)]/30 bg-[var(--atlas-bg-surface)] p-4">
          <p className="text-[11px] font-medium uppercase tracking-wider text-[var(--atlas-text-muted)]">
            Pending Queue
          </p>
          <p className="mt-1.5 text-2xl font-semibold tabular-nums text-[var(--atlas-status-warn)]">
            {pendingServerTotal !== null ? pendingServerTotal : "—"}
          </p>
          <p className="mt-1 text-[11px] text-[var(--atlas-text-muted)]">
            {summary?.approvals?.next_expires_at ? (
              <>
                Next expiry:{" "}
                <ExpiryCountdown
                  expiresAt={summary.approvals.next_expires_at}
                  status="pending"
                />
              </>
            ) : (
              "Server total"
            )}
          </p>
        </div>

        <div className="rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-4">
          <p className="text-[11px] font-medium uppercase tracking-wider text-[var(--atlas-text-muted)]">
            {activeTab === "pending" ? "Active View Total" : "History Total"}
          </p>
          <p className="mt-1.5 text-2xl font-semibold tabular-nums text-[var(--atlas-text-primary)]">
            {data ? data.total : "—"}
          </p>
          <p className="mt-1 text-[11px] text-[var(--atlas-text-muted)]">
            {activeTab === "history" && historyStatus
              ? `Status: ${historyStatus}`
              : "Matching current tab"}
          </p>
        </div>

        <div className="rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-4">
          <p className="text-[11px] font-medium uppercase tracking-wider text-[var(--atlas-text-muted)]">
            High / Critical (page)
          </p>
          <p className="mt-1.5 text-2xl font-semibold tabular-nums text-[var(--atlas-status-high)]">
            {data ? pageMetrics.highCritical : "—"}
          </p>
          <p className="mt-1 text-[11px] text-[var(--atlas-text-muted)]">
            On loaded page ({data?.items.length ?? 0} rows)
          </p>
        </div>

        <div className="rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-4">
          <p className="text-[11px] font-medium uppercase tracking-wider text-[var(--atlas-text-muted)]">
            Expiring &lt; 10m (page)
          </p>
          <p className="mt-1.5 text-2xl font-semibold tabular-nums text-[var(--atlas-status-danger)]">
            {data ? pageMetrics.expiringSoonOrOverdue : "—"}
          </p>
          <p className="mt-1 text-[11px] text-[var(--atlas-text-muted)]">
            Time-sensitive on loaded page
          </p>
        </div>
      </section>

      {/* Tabs & Polling Refresh */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label="Approval views"
          className="inline-flex rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-1"
        >
          <button
            role="tab"
            type="button"
            aria-selected={activeTab === "pending"}
            onClick={() => handleTabChange("pending")}
            className={`rounded-lg px-4 py-1.5 text-xs font-medium transition-colors ${
              activeTab === "pending"
                ? "border border-[var(--atlas-accent-primary)]/40 bg-[var(--atlas-accent-primary-soft)] text-[var(--atlas-accent-primary)]"
                : "text-[var(--atlas-text-secondary)] hover:text-[var(--atlas-text-primary)]"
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
                ? "border border-[var(--atlas-accent-primary)]/40 bg-[var(--atlas-accent-primary-soft)] text-[var(--atlas-accent-primary)]"
                : "text-[var(--atlas-text-secondary)] hover:text-[var(--atlas-text-primary)]"
            }`}
          >
            History
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs text-[var(--atlas-text-muted)]">
          {activeTab === "pending" && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] px-2.5 py-0.5 text-[11px] text-[var(--atlas-text-secondary)]">
              Polling (15s)
            </span>
          )}
          {lastUpdatedAt && (
            <span className="tabular-nums">
              Updated {formatDateTime(lastUpdatedAt)}
            </span>
          )}
          <button
            type="button"
            disabled={isRefreshing}
            onClick={() => void handleRefreshAll()}
            className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--atlas-text-primary)] transition-colors hover:bg-[var(--atlas-bg-elevated)] disabled:opacity-50"
          >
            {isRefreshing ? "Refreshing..." : "Refresh"}
          </button>
        </div>
      </div>

      {/* Server-side History status filter */}
      {activeTab === "history" && (
        <div
          role="group"
          aria-label="Filter history by status"
          className="flex flex-wrap items-center gap-2"
        >
          <span className="mr-1 text-[11px] font-medium uppercase tracking-wider text-[var(--atlas-text-muted)]">
            Server status:
          </span>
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
                    ? "border-[var(--atlas-accent-primary)]/50 bg-[var(--atlas-accent-primary-soft)] text-[var(--atlas-accent-primary)]"
                    : "border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] text-[var(--atlas-text-secondary)] hover:border-[var(--atlas-border-strong)] hover:text-[var(--atlas-text-primary)]"
                }`}
              >
                {filter.label}
              </button>
            );
          })}
        </div>
      )}

      {/* Honest Current-Page Triage Controls (client-side over loaded page only) */}
      {!isLoading && error === null && data && data.items.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] px-4 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-md border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--atlas-text-muted)]">
              Current page triage
            </span>
            <div
              role="group"
              aria-label="Filter loaded page by risk"
              className="flex flex-wrap items-center gap-1"
            >
              {RISK_FILTERS.map((rf) => {
                const active = pageRiskFilter === rf.value;
                return (
                  <button
                    key={rf.value || "all"}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setPageRiskFilter(rf.value)}
                    className={`rounded-md border px-2 py-1 text-[11px] font-medium transition-colors ${
                      active
                        ? "border-[var(--atlas-accent-primary)]/50 bg-[var(--atlas-accent-primary-soft)] text-[var(--atlas-accent-primary)]"
                        : "border-transparent text-[var(--atlas-text-secondary)] hover:bg-[var(--atlas-bg-elevated)] hover:text-[var(--atlas-text-primary)]"
                    }`}
                  >
                    {rf.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              type="search"
              aria-label="Filter loaded page by tool, target, or ID"
              value={pageSearch}
              onChange={(e) => setPageSearch(e.target.value)}
              placeholder="Filter loaded page..."
              className="w-44 rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-2.5 py-1 text-xs text-[var(--atlas-text-primary)] placeholder:text-[var(--atlas-text-muted)] focus:border-[var(--atlas-accent-primary)] focus:outline-none"
            />
            <select
              aria-label="Sort loaded page"
              value={pageSort}
              onChange={(e) => setPageSort(e.target.value as PageSort)}
              className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-2.5 py-1 text-xs text-[var(--atlas-text-primary)] focus:border-[var(--atlas-accent-primary)] focus:outline-none"
            >
              {activeTab === "pending" && (
                <option value="expiry_asc">Soonest expiry (page)</option>
              )}
              <option value="requested_desc">Newest requested (page)</option>
            </select>
          </div>
        </div>
      )}

      {isLoading && <LoadingState label="Loading approval requests..." rows={4} />}

      {!isLoading && error !== null && (
        <ErrorState
          error={error}
          title="Unable to load approvals"
          onRetry={() => void handleRefreshAll()}
        />
      )}

      {!isLoading && error === null && data && (
        <div
          className={
            activeTab === "pending" && selectedApproval
              ? "grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_380px] xl:items-start"
              : "space-y-4"
          }
        >
          <div className="space-y-4 min-w-0">
            {activeTab === "pending" ? (
              <ApprovalQueue
                items={visibleItems}
                selectedId={selectedApprovalId}
                onSelect={(approval) =>
                  setSelectedApprovalId((prev) =>
                    prev === approval.id ? null : approval.id,
                  )
                }
              />
            ) : (
              <ApprovalHistory
                items={visibleItems}
                statusFilter={historyStatus}
              />
            )}
            {(pageRiskFilter || pageSearch.trim()) &&
              visibleItems.length !== data.items.length && (
                <p className="text-[11px] text-[var(--atlas-text-muted)]">
                  Showing {visibleItems.length} of {data.items.length} loaded
                  rows on this page.{" "}
                  <button
                    type="button"
                    onClick={() => {
                      setPageRiskFilter("");
                      setPageSearch("");
                    }}
                    className="font-medium text-[var(--atlas-accent-primary)] hover:underline"
                  >
                    Clear page filter
                  </button>
                </p>
              )}
            <Pagination
              total={data.total}
              limit={data.limit}
              offset={data.offset}
              onPageChange={(nextOffset) => {
                setOffset(nextOffset);
                setSelectedApprovalId(null);
              }}
            />
          </div>

          {activeTab === "pending" && selectedApproval && (
            <SplitPaneApprovalInspector
              approval={selectedApproval}
              onClose={() => setSelectedApprovalId(null)}
              onDecisionRefresh={handleRefreshAll}
            />
          )}
        </div>
      )}
    </div>
  );
}

export default function ApprovalsPage() {
  return (
    <AppShell
      title="Approval Center"
      subtitle="Human authorization control room for high-risk actions, cryptographic hash verification, and audit history."
    >
      <ProtectedRoute requiredPermission="approvals:read:own">
        <ApprovalsCenterContent />
      </ProtectedRoute>
    </AppShell>
  );
}
