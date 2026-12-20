"use client";

import Link from "next/link";
import { useState } from "react";
import type { PaginatedTasksResponse } from "@atlas/shared-types";
import { AppShell } from "@/components/AppShell";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import {
  EmptyState,
  ErrorState,
  LoadingState,
  Pagination,
  StatusBadge,
} from "@/components/ui";
import { useAuth } from "@/lib/auth-context";
import { formatDateTime, formatRelativeTime } from "@/lib/format";
import { TASK_STATUS_META } from "@/lib/status-maps";
import { useApiResource } from "@/lib/use-api-resource";
import { hasPermission } from "@/lib/validation";

const PAGE_LIMIT = 20;
const STATUS_OPTIONS = Object.entries(TASK_STATUS_META).map(([value, meta]) => ({
  value,
  label: meta.label,
}));

function TasksListContent() {
  const { api, user, profile } = useAuth();
  const [statusFilter, setStatusFilter] = useState("");
  const [offset, setOffset] = useState(0);

  const canCreate = hasPermission(profile?.permissions, "tasks:create");

  const { data, error, isLoading, isRefreshing, lastUpdatedAt, refetch } =
    useApiResource<PaginatedTasksResponse>(
      (token) =>
        api.listTasks(token, {
          // F5: always scope Task lists to the current authenticated user.
          user_id: user!.id,
          status: statusFilter || undefined,
          limit: PAGE_LIMIT,
          offset,
        }),
      [user?.id, statusFilter, offset],
      {
        enabled: Boolean(user?.id),
        pollIntervalMs: 15_000,
      },
    );

  const handleStatusChange = (next: string) => {
    setStatusFilter(next);
    setOffset(0);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor="task-status-filter" className="text-xs text-slate-400">
            Status:
          </label>
          <select
            id="task-status-filter"
            value={statusFilter}
            onChange={(e) => handleStatusChange(e.target.value)}
            className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
          >
            <option value="">All statuses</option>
            {STATUS_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs text-slate-400">
          {lastUpdatedAt && <span>Updated {formatDateTime(lastUpdatedAt)}</span>}
          <button
            type="button"
            disabled={isRefreshing}
            onClick={() => void refetch()}
            className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50"
          >
            {isRefreshing ? "Refreshing..." : "Refresh"}
          </button>
          {canCreate && (
            <Link
              href="/tasks/new"
              className="rounded-lg border border-cyan-500/50 bg-cyan-500/20 px-3.5 py-1.5 text-xs font-semibold text-cyan-100 hover:bg-cyan-500/30"
            >
              New Task
            </Link>
          )}
        </div>
      </div>

      {isLoading && <LoadingState label="Loading tasks..." rows={4} />}

      {!isLoading && error !== null && (
        <ErrorState
          error={error}
          title="Unable to load tasks"
          onRetry={() => void refetch()}
        />
      )}

      {!isLoading && error === null && data && (
        <div className="space-y-4">
          {data.items.length === 0 ? (
            <EmptyState
              title={statusFilter ? "No matching tasks" : "No tasks yet"}
              description={
                statusFilter
                  ? `No tasks found with status "${statusFilter}".`
                  : "Create your first autonomous task to generate and execute a validated DAG plan."
              }
              action={
                canCreate && !statusFilter ? (
                  <Link
                    href="/tasks/new"
                    className="inline-flex rounded-lg border border-cyan-500/50 bg-cyan-500/20 px-4 py-2 text-xs font-semibold text-cyan-100 hover:bg-cyan-500/30"
                  >
                    Create your first task
                  </Link>
                ) : undefined
              }
            />
          ) : (
            <>
              <div className="hidden overflow-x-auto rounded-xl border border-slate-800 bg-slate-900/50 md:block">
                <table className="min-w-full divide-y divide-slate-800 text-left text-xs">
                  <thead className="bg-slate-900/90 text-[11px] uppercase tracking-wide text-slate-400">
                    <tr>
                      <th scope="col" className="px-4 py-3 font-medium">
                        Task
                      </th>
                      <th scope="col" className="px-4 py-3 font-medium">
                        Status
                      </th>
                      <th scope="col" className="px-4 py-3 font-medium">
                        Policy
                      </th>
                      <th scope="col" className="px-4 py-3 font-medium">
                        Budgets
                      </th>
                      <th scope="col" className="px-4 py-3 font-medium">
                        Updated
                      </th>
                      <th scope="col" className="px-4 py-3 text-right font-medium">
                        Details
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80">
                    {data.items.map((task) => (
                      <tr key={task.id} className="hover:bg-slate-900/80">
                        <td className="px-4 py-3 align-top max-w-sm">
                          <div className="font-medium text-slate-100 truncate">
                            {task.title}
                          </div>
                          <div className="mt-0.5 text-[11px] text-slate-400 truncate">
                            {task.objective}
                          </div>
                        </td>
                        <td className="px-4 py-3 align-top">
                          <StatusBadge status={task.status} domain="task" />
                        </td>
                        <td className="px-4 py-3 align-top text-[11px] text-slate-300 space-y-0.5">
                          <div>{task.autonomy_level}</div>
                          <div className="text-slate-400">
                            {task.data_classification}
                          </div>
                        </td>
                        <td className="px-4 py-3 align-top font-mono text-[11px] text-slate-300 whitespace-nowrap">
                          <div>
                            Retry {task.retry_count}/{task.max_retries}
                          </div>
                          <div>
                            Replan {task.replan_count}/{task.max_replans}
                          </div>
                        </td>
                        <td className="px-4 py-3 align-top text-slate-300 whitespace-nowrap">
                          <div>{formatRelativeTime(task.updated_at)}</div>
                          <div className="text-[11px] text-slate-500">
                            {formatDateTime(task.updated_at)}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-right align-top">
                          <Link
                            href={`/tasks/${encodeURIComponent(task.id)}`}
                            className="inline-flex items-center rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-3 py-1.5 text-xs font-medium text-cyan-200 hover:bg-cyan-500/25 whitespace-nowrap"
                          >
                            View Task
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <ul className="space-y-3 md:hidden" aria-label="Tasks">
                {data.items.map((task) => (
                  <li
                    key={task.id}
                    className="rounded-xl border border-slate-800 bg-slate-900/60 p-4 space-y-2.5"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <p className="text-sm font-medium text-slate-100">
                        {task.title}
                      </p>
                      <StatusBadge status={task.status} domain="task" />
                    </div>
                    <p className="text-xs text-slate-400 line-clamp-2">
                      {task.objective}
                    </p>
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-300">
                      <span>{task.autonomy_level}</span>
                      <span>&middot;</span>
                      <span>{task.data_classification}</span>
                    </div>
                    <Link
                      href={`/tasks/${encodeURIComponent(task.id)}`}
                      className="inline-flex w-full items-center justify-center rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-3 py-2 text-xs font-medium text-cyan-200 hover:bg-cyan-500/25"
                    >
                      View Task
                    </Link>
                  </li>
                ))}
              </ul>
            </>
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

export default function TasksPage() {
  return (
    <AppShell
      title="Tasks"
      subtitle="Create, plan, monitor, and manage your autonomous task DAG executions."
    >
      <ProtectedRoute requiredPermission="tasks:read:own">
        <TasksListContent />
      </ProtectedRoute>
    </AppShell>
  );
}
