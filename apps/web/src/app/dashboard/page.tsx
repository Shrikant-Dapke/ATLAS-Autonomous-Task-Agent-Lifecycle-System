"use client";

import Link from "next/link";
import type {
  ApprovalItem,
  DashboardSummary,
  ExecutionSummary,
  TaskSummary,
} from "@atlas/shared-types";
import { AppShell } from "@/components/AppShell";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import {
  PendingApprovalsPanel,
  RecentActivity,
  SummaryCards,
} from "@/components/dashboard";
import { ErrorState, LoadingState } from "@/components/ui";
import { AtlasApiError } from "@/lib/api-client";
import { useAuth } from "@/lib/auth-context";
import { formatDateTime } from "@/lib/format";
import { useApiResource } from "@/lib/use-api-resource";
import { hasPermission } from "@/lib/validation";

const RECENT_LIMIT = 5;
const DASHBOARD_POLL_MS = 15_000;

interface DashboardBundle {
  summary: DashboardSummary;
  recentTasks: TaskSummary[];
  pendingApprovals: ApprovalItem[] | null;
  recentExecutions: ExecutionSummary[] | null;
  secondaryNotices: string[];
}

async function fetchSecondary<T>(
  loader: () => Promise<T>,
  label: string,
  notices: string[],
): Promise<T | null> {
  try {
    return await loader();
  } catch (err) {
    // Let AuthProvider.authedRequest handle 401 refresh/logout.
    if (err instanceof AtlasApiError && err.status === 401) {
      throw err;
    }
    notices.push(`Could not load ${label}.`);
    return null;
  }
}

function DashboardContent() {
  const { api, user, profile } = useAuth();
  const permissions = profile?.permissions;

  const canCreateTask = hasPermission(permissions, "tasks:create");
  const canReadApprovals = hasPermission(permissions, "approvals:read:own");
  const canReadExecutions = hasPermission(permissions, "executions:read:own");
  const canReadAgents = hasPermission(permissions, "agents:read");

  const { data, error, isLoading, isRefreshing, lastUpdatedAt, refetch } =
    useApiResource<DashboardBundle>(
      async (token) => {
        const summary = await api.getDashboardSummary(token);
        const secondaryNotices: string[] = [];
        const userId = user!.id;

        const [tasksRes, approvalsRes, executionsRes] = await Promise.all([
          fetchSecondary(
            () =>
              api.listTasks(token, {
                // F5: strictly own-scope task listing.
                user_id: userId,
                limit: RECENT_LIMIT,
                offset: 0,
              }),
            "recent tasks",
            secondaryNotices,
          ),
          canReadApprovals && summary.approvals !== null
            ? fetchSecondary(
                () =>
                  api.listApprovals(token, {
                    // F5: strictly own-scope pending approvals listing.
                    user_id: userId,
                    status: "pending",
                    limit: RECENT_LIMIT,
                    offset: 0,
                  }),
                "pending approvals",
                secondaryNotices,
              )
            : Promise.resolve(null),
          canReadExecutions && summary.executions !== null
            ? fetchSecondary(
                () =>
                  api.listExecutions(token, {
                    // F5: strictly own-scope recent executions listing.
                    user_id: userId,
                    limit: RECENT_LIMIT,
                    offset: 0,
                  }),
                "recent executions",
                secondaryNotices,
              )
            : Promise.resolve(null),
        ]);

        return {
          summary,
          recentTasks: tasksRes?.items ?? [],
          pendingApprovals:
            canReadApprovals && summary.approvals !== null
              ? (approvalsRes?.items ?? [])
              : null,
          recentExecutions:
            canReadExecutions && summary.executions !== null
              ? (executionsRes?.items ?? [])
              : null,
          secondaryNotices,
        };
      },
      [user?.id, canReadApprovals, canReadExecutions],
      {
        enabled: Boolean(user?.id),
        pollIntervalMs: DASHBOARD_POLL_MS,
      },
    );

  const errorMessage =
    error instanceof Error ? error.message : "Could not load dashboard summary.";

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {canCreateTask && (
            <Link
              href="/tasks/new"
              className="rounded-lg border border-cyan-500/50 bg-cyan-500/20 px-3.5 py-1.5 text-xs font-semibold text-cyan-100 hover:bg-cyan-500/30"
            >
              New Task
            </Link>
          )}
          <Link
            href="/tasks"
            className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
          >
            Tasks
          </Link>
          {canReadApprovals && (
            <Link
              href="/approvals"
              className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
            >
              Approvals
            </Link>
          )}
          {canReadExecutions && (
            <Link
              href="/executions"
              className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
            >
              Executions
            </Link>
          )}
          {canReadAgents && (
            <Link
              href="/agents"
              className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
            >
              Agents
            </Link>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs text-slate-400">
          <span className="text-slate-500">
            Auto-refresh 15s (pauses when tab hidden)
          </span>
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

      {isLoading && !data && (
        <LoadingState label="Loading dashboard..." rows={4} />
      )}

      {!isLoading && Boolean(error) && !data && (
        <ErrorState
          title="Failed to load dashboard"
          error={error}
          onRetry={() => void refetch()}
        />
      )}

      {data && (
        <div className="space-y-6">
          {Boolean(error) && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200"
            >
              <span>
                Background refresh failed: {errorMessage} Showing last loaded
                snapshot.
              </span>
              <button
                type="button"
                onClick={() => void refetch()}
                className="rounded border border-amber-400/50 px-2.5 py-1 text-xs font-medium text-amber-100 hover:bg-amber-500/20"
              >
                Retry
              </button>
            </div>
          )}

          {data.secondaryNotices.length > 0 && (
            <div
              role="status"
              className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200"
            >
              Some recent activity sections are temporarily unavailable:{" "}
              {data.secondaryNotices.join(" ")}
            </div>
          )}

          <SummaryCards summary={data.summary} />

          {canReadApprovals && data.summary.approvals !== null && (
            <PendingApprovalsPanel
              items={data.pendingApprovals ?? []}
              pendingTotal={data.summary.approvals.pending_total}
              nextExpiresAt={data.summary.approvals.next_expires_at}
            />
          )}

          <RecentActivity
            tasks={data.recentTasks}
            executions={
              canReadExecutions && data.summary.executions !== null
                ? (data.recentExecutions ?? [])
                : null
            }
            canCreateTask={canCreateTask}
          />
        </div>
      )}
    </div>
  );
}

export default function DashboardPage() {
  return (
    <AppShell
      title="Operations Dashboard"
      subtitle="Monitor active tasks, pending approvals, and recent execution activity."
    >
      <ProtectedRoute requiredPermission="tasks:read:own">
        <DashboardContent />
      </ProtectedRoute>
    </AppShell>
  );
}
