"use client";

import { Suspense } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import type { PaginatedExecutionsResponse } from "@atlas/shared-types";
import { AppShell } from "@/components/AppShell";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import {
  ExecutionFilters,
  ExecutionTable,
  isValidUuid,
  type ExecutionFilterValues,
} from "@/components/executions";
import { ErrorState, LoadingState, Pagination } from "@/components/ui";
import { useAuth } from "@/lib/auth-context";
import { formatDateTime } from "@/lib/format";
import { useApiResource } from "@/lib/use-api-resource";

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

function ExecutionsExplorerContent() {
  const { api, user } = useAuth();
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

  const { data, error, isLoading, isRefreshing, lastUpdatedAt, refetch } =
    useApiResource<PaginatedExecutionsResponse>(
      (token) =>
        api.listExecutions(token, {
          // F5: always scope Execution Explorer lists to the current authenticated user.
          user_id: user!.id,
          status: statusParam || undefined,
          tool_name: toolNameParam || undefined,
          task_id: validTaskId || undefined,
          limit: PAGE_LIMIT,
          offset,
        }),
      [user?.id, statusParam, toolNameParam, validTaskId, offset],
      {
        enabled: Boolean(user?.id) && !hasInvalidTaskId,
        pollIntervalMs: 15_000,
      },
    );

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
      <ExecutionFilters
        values={filterValues}
        onApply={handleApplyFilters}
        onClear={handleClearFilters}
      />

      <div className="flex flex-wrap items-center justify-end gap-3 text-xs text-slate-400">
        {lastUpdatedAt && <span>Updated {formatDateTime(lastUpdatedAt)}</span>}
        <button
          type="button"
          disabled={isRefreshing || hasInvalidTaskId}
          onClick={() => void refetch()}
          className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50"
        >
          {isRefreshing ? "Refreshing..." : "Refresh"}
        </button>
      </div>

      {hasInvalidTaskId && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-700/60 bg-amber-950/30 p-4 text-xs text-amber-100"
        >
          <p>
            The task_id filter in the URL is not a valid UUID. Update or clear
            your filters to load executions.
          </p>
          <button
            type="button"
            onClick={handleClearFilters}
            className="rounded-lg border border-amber-500/50 bg-amber-900/40 px-3 py-1.5 font-medium text-amber-100 hover:bg-amber-900/60"
          >
            Clear Filters
          </button>
        </div>
      )}

      {!hasInvalidTaskId && isLoading && (
        <LoadingState label="Loading executions..." rows={4} />
      )}

      {!hasInvalidTaskId && !isLoading && error !== null && (
        <ErrorState
          error={error}
          title="Unable to load executions"
          onRetry={() => void refetch()}
        />
      )}

      {!hasInvalidTaskId && !isLoading && error === null && data && (
        <div className="space-y-4">
          <ExecutionTable
            items={data.items}
            hasActiveFilters={hasActiveFilters}
            onClearFilters={handleClearFilters}
          />
          <Pagination
            total={data.total}
            limit={data.limit}
            offset={data.offset}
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
      subtitle="Inspect tool executions, policy decisions, invocation telemetry, and verified artifacts."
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
