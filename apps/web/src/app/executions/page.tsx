"use client";

import { Suspense, useMemo } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import type {
  AgentItem,
  DashboardSummary,
  PaginatedExecutionsResponse,
  TaskSummary,
} from "@atlas/shared-types";
import { AppShell } from "@/components/AppShell";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import {
  ExecutionFilters,
  ExecutionTable,
  isValidUuid,
  type ExecutionFilterValues,
} from "@/components/executions";
import { ErrorState, LoadingState, Pagination } from "@/components/ui";
import { AtlasApiError } from "@/lib/api-client";
import { useAuth } from "@/lib/auth-context";
import { formatDateTime } from "@/lib/format";
import { useApiResource } from "@/lib/use-api-resource";
import { hasPermission } from "@/lib/validation";

const PAGE_LIMIT = 20;

function parseOffset(raw: string | null): number {
  if (!raw) return 0;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  return parsed;
}

function buildQueryString(
  filters: ExecutionFilterValues,
  offset: number,
): string {
  const qs = new URLSearchParams();
  if (filters.status) qs.set("status", filters.status);
  if (filters.toolName) qs.set("tool_name", filters.toolName);
  if (filters.taskId) qs.set("task_id", filters.taskId);
  if (offset > 0) qs.set("offset", String(offset));
  return qs.toString();
}

interface ExecutionsEnrichment {
  summary: DashboardSummary | null;
  tasks: TaskSummary[];
  agents: AgentItem[];
}

function ExecutionsExplorerContent() {
  const { api, user, profile } = useAuth();
  const permissions = profile?.permissions;
  const canReadSummary =
    hasPermission(permissions, "tasks:read:own") &&
    typeof api?.getDashboardSummary === "function";
  const canReadTasks =
    hasPermission(permissions, "tasks:read:own") &&
    typeof api?.listTasks === "function";
  const canReadAgents =
    hasPermission(permissions, "agents:read") &&
    typeof api?.listAgents === "function";

  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const statusParam = (searchParams.get("status") ?? "").trim();
  const toolNameParam = (searchParams.get("tool_name") ?? "").trim();
  const taskIdParam = (searchParams.get("task_id") ?? "").trim();
  const offset = parseOffset(searchParams.get("offset"));

  const hasInvalidTaskId =
    taskIdParam.length > 0 && !isValidUuid(taskIdParam);
  const validTaskId = !hasInvalidTaskId ? taskIdParam : "";

  const filterValues: ExecutionFilterValues = {
    status: statusParam,
    toolName: toolNameParam,
    taskId: taskIdParam,
  };

  const hasActiveFilters = Boolean(statusParam || toolNameParam || taskIdParam);

  const activeQueryKey = `${user?.id ?? ""}|${statusParam}|${toolNameParam}|${validTaskId}|${offset}`;

  const { data, error, isLoading, isRefreshing, lastUpdatedAt, refetch } =
    useApiResource<{ queryKey: string; response: PaginatedExecutionsResponse }>(
      async (token) => {
        const response = await api.listExecutions(token, {
          // F5: always scope Execution Explorer lists to the current authenticated user.
          user_id: user!.id,
          status: statusParam || undefined,
          tool_name: toolNameParam || undefined,
          task_id: validTaskId || undefined,
          limit: PAGE_LIMIT,
          offset,
        });
        return { queryKey: activeQueryKey, response };
      },
      [user?.id, statusParam, toolNameParam, validTaskId, offset],
      {
        enabled: Boolean(user?.id) && !hasInvalidTaskId,
        pollIntervalMs: 15_000,
      },
    );

  const isQueryPending =
    isLoading || (data !== null && data.queryKey !== activeQueryKey);
  const activeData =
    data !== null && data.queryKey === activeQueryKey ? data.response : null;

  // Best-effort secondary enrichment: real 24h KPIs + human-readable task & agent names.
  const { data: enrichment } = useApiResource<ExecutionsEnrichment>(
    async (token) => {
      let summary: DashboardSummary | null = null;
      let tasks: TaskSummary[] = [];
      let agents: AgentItem[] = [];

      const ops: Promise<void>[] = [];
      if (canReadSummary) {
        ops.push(
          api
            .getDashboardSummary(token)
            .then((res) => {
              summary = res;
            })
            .catch((err) => {
              if (err instanceof AtlasApiError && err.status === 401) throw err;
            }),
        );
      }
      if (canReadTasks && user?.id) {
        ops.push(
          api
            .listTasks(token, {
              user_id: user.id,
              limit: 50,
              offset: 0,
            })
            .then((res) => {
              tasks = res.items;
            })
            .catch((err) => {
              if (err instanceof AtlasApiError && err.status === 401) throw err;
            }),
        );
      }
      if (canReadAgents) {
        ops.push(
          api
            .listAgents(token)
            .then((res) => {
              agents = res;
            })
            .catch((err) => {
              if (err instanceof AtlasApiError && err.status === 401) throw err;
            }),
        );
      }
      await Promise.all(ops);
      return { summary, tasks, agents };
    },
    [user?.id, canReadSummary, canReadTasks, canReadAgents],
    {
      enabled: Boolean(user?.id && (canReadSummary || canReadTasks || canReadAgents)),
    },
  );

  const taskTitleById = useMemo(() => {
    const map = new Map<string, string>();
    for (const task of enrichment?.tasks ?? []) {
      map.set(task.id, task.title);
    }
    return map;
  }, [enrichment?.tasks]);

  const agentNameByVersionId = useMemo(() => {
    const map = new Map<string, string>();
    for (const agent of enrichment?.agents ?? []) {
      for (const ver of agent.versions) {
        map.set(ver.id, `${agent.name} v${ver.version}`);
      }
      if (agent.latest_version) {
        map.set(
          agent.latest_version.id,
          `${agent.name} v${agent.latest_version.version}`,
        );
      }
    }
    return map;
  }, [enrichment?.agents]);

  const execSummary = enrichment?.summary?.executions ?? null;
  const completed24h = execSummary
    ? (execSummary.last_24h_by_status.completed ?? 0)
    : null;
  const failed24h = execSummary
    ? (execSummary.last_24h_by_status.failed ?? 0)
    : null;
  const deniedTimedOut24h = execSummary
    ? (execSummary.last_24h_by_status.denied ?? 0) +
      (execSummary.last_24h_by_status.timed_out ?? 0)
    : null;

  const replaceUrl = (nextFilters: ExecutionFilterValues, nextOffset: number) => {
    const qs = buildQueryString(nextFilters, nextOffset);
    router.replace(qs ? `${pathname}?${qs}` : pathname);
  };

  const handleApplyFilters = (next: ExecutionFilterValues) => {
    replaceUrl(next, 0);
  };

  const handleClearFilters = () => {
    replaceUrl({ status: "", toolName: "", taskId: "" }, 0);
  };

  const handlePageChange = (nextOffset: number) => {
    replaceUrl(filterValues, nextOffset);
  };

  return (
    <div className="space-y-6">
      {/* Real Execution Overview Ribbon */}
      <section
        aria-label="Execution overview metrics"
        className="grid grid-cols-2 gap-3 lg:grid-cols-5"
      >
        <div className="rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-4">
          <p className="text-[11px] font-medium uppercase tracking-wider text-[var(--atlas-text-muted)]">
            Matching Total
          </p>
          <p className="mt-1.5 text-2xl font-semibold tabular-nums text-[var(--atlas-text-primary)]">
            {activeData ? activeData.total : "—"}
          </p>
          <p className="mt-1 text-[11px] text-[var(--atlas-text-muted)]">
            {hasActiveFilters ? "Active filter scope" : "All recorded runs"}
          </p>
        </div>

        <div className="rounded-2xl border border-[var(--atlas-accent-primary)]/30 bg-[var(--atlas-bg-surface)] p-4">
          <p className="text-[11px] font-medium uppercase tracking-wider text-[var(--atlas-text-muted)]">
            Active Now
          </p>
          <p className="mt-1.5 text-2xl font-semibold tabular-nums text-[var(--atlas-accent-primary)]">
            {execSummary !== null ? execSummary.active_total : "—"}
          </p>
          <p className="mt-1 text-[11px] text-[var(--atlas-text-muted)]">
            Live backend count
          </p>
        </div>

        <div className="rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-4">
          <p className="text-[11px] font-medium uppercase tracking-wider text-[var(--atlas-text-muted)]">
            Completed (24h)
          </p>
          <p className="mt-1.5 text-2xl font-semibold tabular-nums text-[var(--atlas-status-ok)]">
            {completed24h !== null ? completed24h : "—"}
          </p>
          <p className="mt-1 text-[11px] text-[var(--atlas-text-muted)]">
            Last 24 hours
          </p>
        </div>

        <div className="rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-4">
          <p className="text-[11px] font-medium uppercase tracking-wider text-[var(--atlas-text-muted)]">
            Failed (24h)
          </p>
          <p className="mt-1.5 text-2xl font-semibold tabular-nums text-[var(--atlas-status-danger)]">
            {failed24h !== null ? failed24h : "—"}
          </p>
          <p className="mt-1 text-[11px] text-[var(--atlas-text-muted)]">
            Last 24 hours
          </p>
        </div>

        <div className="col-span-2 lg:col-span-1 rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-4">
          <p className="text-[11px] font-medium uppercase tracking-wider text-[var(--atlas-text-muted)]">
            Denied / Timed Out (24h)
          </p>
          <p className="mt-1.5 text-2xl font-semibold tabular-nums text-[var(--atlas-status-warn)]">
            {deniedTimedOut24h !== null ? deniedTimedOut24h : "—"}
          </p>
          <p className="mt-1 text-[11px] text-[var(--atlas-text-muted)]">
            Last 24 hours
          </p>
        </div>
      </section>

      <ExecutionFilters
        values={filterValues}
        onApply={handleApplyFilters}
        onClear={handleClearFilters}
        recentTasks={enrichment?.tasks}
      />

      <div className="flex flex-wrap items-center justify-end gap-3 text-xs text-[var(--atlas-text-muted)]">
        <span className="inline-flex items-center rounded-full border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] px-2.5 py-0.5 text-[11px] text-[var(--atlas-text-secondary)]">
          Polling (15s)
        </span>
        {lastUpdatedAt && (
          <span className="tabular-nums">
            Updated {formatDateTime(lastUpdatedAt)}
          </span>
        )}
        <button
          type="button"
          disabled={isRefreshing || hasInvalidTaskId}
          onClick={() => void refetch()}
          className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--atlas-text-primary)] transition-colors hover:bg-[var(--atlas-bg-elevated)] disabled:opacity-50"
        >
          {isRefreshing ? "Refreshing..." : "Refresh"}
        </button>
      </div>

      {hasInvalidTaskId && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--atlas-status-warn)]/45 bg-[var(--atlas-status-warn-soft)] p-4 text-xs text-[var(--atlas-status-warn)]"
        >
          <p>
            The task_id filter in the URL is not a valid UUID. Update or clear
            your filters to load executions.
          </p>
          <button
            type="button"
            onClick={handleClearFilters}
            className="rounded-lg border border-[var(--atlas-status-warn)]/50 bg-[var(--atlas-bg-surface)] px-3 py-1.5 font-medium text-[var(--atlas-text-primary)] hover:bg-[var(--atlas-bg-elevated)]"
          >
            Clear Filters
          </button>
        </div>
      )}

      {!hasInvalidTaskId && isQueryPending && (
        <LoadingState label="Loading executions..." rows={4} />
      )}

      {!hasInvalidTaskId && !isQueryPending && error !== null && (
        <ErrorState
          error={error}
          title="Unable to load executions"
          onRetry={() => void refetch()}
        />
      )}

      {!hasInvalidTaskId && !isQueryPending && error === null && activeData && (
        <div className="space-y-4">
          <ExecutionTable
            items={activeData.items}
            hasActiveFilters={hasActiveFilters}
            onClearFilters={handleClearFilters}
            taskTitleById={taskTitleById}
            agentNameByVersionId={agentNameByVersionId}
          />
          <Pagination
            total={activeData.total}
            limit={activeData.limit}
            offset={activeData.offset}
            onPageChange={handlePageChange}
          />
        </div>
      )}
    </div>
  );
}

export default function ExecutionsPage() {
  return (
    <AppShell
      title="Execution Explorer"
      subtitle="Operational observability console for tool executions, policy decisions, invocation telemetry, and verified artifacts."
    >
      <ProtectedRoute requiredPermission="executions:read:own">
        <Suspense
          fallback={
            <LoadingState label="Loading execution explorer..." rows={4} />
          }
        >
          <ExecutionsExplorerContent />
        </Suspense>
      </ProtectedRoute>
    </AppShell>
  );
}
