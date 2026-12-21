"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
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

function getInitialStatus(raw: string | null): string {
  if (!raw) return "";
  return raw in TASK_STATUS_META ? raw : "";
}

function TasksListContent() {
  const searchParams = useSearchParams();
  const { api, user, profile } = useAuth();
  const [statusFilter, setStatusFilter] = useState(() =>
    getInitialStatus(searchParams?.get("status") ?? null),
  );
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
          <label
            htmlFor="task-status-filter"
            className="text-xs font-medium text-[var(--atlas-text-secondary)]"
          >
            Status:
          </label>
          <select
            id="task-status-filter"
            value={statusFilter}
            onChange={(e) => handleStatusChange(e.target.value)}
            className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] px-3 py-1.5 text-xs text-[var(--atlas-text-primary)] focus:border-[var(--atlas-accent-primary)] focus:outline-none"
          >
            <option value="">All statuses</option>
            {STATUS_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs text-[var(--atlas-text-secondary)]">
          {lastUpdatedAt && (
            <span className="font-mono text-[11px] tabular-nums text-[var(--atlas-text-muted)]">
              Updated {formatDateTime(lastUpdatedAt)}
            </span>
          )}
          <button
            type="button"
            disabled={isRefreshing}
            onClick={() => void refetch()}
            className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--atlas-text-primary)] transition hover:border-[var(--atlas-accent-primary)]/40 disabled:opacity-50"
          >
            {isRefreshing ? "Refreshing..." : "Refresh"}
          </button>
          {canCreate && (
            <Link
              href="/tasks/new"
              className="rounded-lg border border-[var(--atlas-accent-primary)]/45 bg-[var(--atlas-accent-primary-soft)] px-3.5 py-1.5 text-xs font-semibold text-[var(--atlas-accent-primary)] transition hover:brightness-110"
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
                  : "Create your first autonomous mission to generate and execute a validated DAG plan."
              }
              action={
                canCreate && !statusFilter ? (
                  <Link
                    href="/tasks/new"
                    className="inline-flex rounded-lg border border-[var(--atlas-accent-primary)]/45 bg-[var(--atlas-accent-primary-soft)] px-4 py-2 text-xs font-semibold text-[var(--atlas-accent-primary)] transition hover:brightness-110"
                  >
                    Create your first task
                  </Link>
                ) : undefined
              }
            />
          ) : (
            <>
              <div className="hidden overflow-x-auto rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] md:block">
                <table className="min-w-full divide-y divide-[var(--atlas-border-subtle)] text-left text-xs">
                  <thead className="bg-[var(--atlas-bg-elevated)]/60 font-mono text-[10px] uppercase tracking-wider text-[var(--atlas-text-muted)]">
                    <tr>
                      <th scope="col" className="px-4 py-3 font-medium">
                        Mission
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
                        Inspect
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--atlas-border-subtle)]">
                    {data.items.map((task) => (
                      <tr
                        key={task.id}
                        className="transition hover:bg-[var(--atlas-bg-elevated)]/55"
                      >
                        <td className="max-w-sm px-4 py-3 align-top">
                          <div className="truncate font-medium text-[var(--atlas-text-primary)]">
                            {task.title}
                          </div>
                          <div className="mt-0.5 truncate text-[11px] text-[var(--atlas-text-secondary)]">
                            {task.objective}
                          </div>
                        </td>
                        <td className="px-4 py-3 align-top">
                          <StatusBadge status={task.status} domain="task" />
                        </td>
                        <td className="space-y-0.5 px-4 py-3 align-top text-[11px] text-[var(--atlas-text-secondary)]">
                          <div className="capitalize">{task.autonomy_level}</div>
                          <div className="text-[var(--atlas-text-muted)]">
                            {task.data_classification}
                          </div>
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 align-top font-mono text-[11px] tabular-nums text-[var(--atlas-text-secondary)]">
                          <div>
                            Retry {task.retry_count}/{task.max_retries}
                          </div>
                          <div>
                            Replan {task.replan_count}/{task.max_replans}
                          </div>
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 align-top text-[var(--atlas-text-secondary)]">
                          <div>{formatRelativeTime(task.updated_at)}</div>
                          <div className="font-mono text-[10px] text-[var(--atlas-text-muted)]">
                            {formatDateTime(task.updated_at)}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-right align-top">
                          <Link
                            href={`/tasks/${encodeURIComponent(task.id)}`}
                            className="inline-flex items-center whitespace-nowrap rounded-lg border border-[var(--atlas-accent-primary)]/40 bg-[var(--atlas-accent-primary-soft)] px-3 py-1.5 text-xs font-medium text-[var(--atlas-accent-primary)] transition hover:brightness-110"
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
                    className="space-y-2.5 rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-4"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <p className="text-sm font-medium text-[var(--atlas-text-primary)]">
                        {task.title}
                      </p>
                      <StatusBadge status={task.status} domain="task" />
                    </div>
                    <p className="line-clamp-2 text-xs text-[var(--atlas-text-secondary)]">
                      {task.objective}
                    </p>
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--atlas-text-muted)]">
                      <span className="capitalize">{task.autonomy_level}</span>
                      <span>&middot;</span>
                      <span>{task.data_classification}</span>
                    </div>
                    <Link
                      href={`/tasks/${encodeURIComponent(task.id)}`}
                      className="inline-flex w-full items-center justify-center rounded-lg border border-[var(--atlas-accent-primary)]/40 bg-[var(--atlas-accent-primary-soft)] px-3 py-2 text-xs font-medium text-[var(--atlas-accent-primary)]"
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
      title="Missions"
      subtitle="Create, plan, monitor, and manage your autonomous mission DAG executions."
    >
      <ProtectedRoute requiredPermission="tasks:read:own">
        <Suspense fallback={<LoadingState label="Loading tasks..." rows={4} />}>
          <TasksListContent />
        </Suspense>
      </ProtectedRoute>
    </AppShell>
  );
}
