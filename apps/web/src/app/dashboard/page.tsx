"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import type {
  ApprovalItem,
  DashboardSummary,
  ExecutionSummary,
  TaskSummary,
} from "@atlas/shared-types";
import { AppShell } from "@/components/AppShell";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import {
  GoalLauncher,
  OnboardingChecklist,
  PendingApprovalsPanel,
  RecentActivity,
  SummaryCards,
  SystemIntelligencePanel,
} from "@/components/dashboard";
import { useShellStatus } from "@/components/shell";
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

function getGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return "Good morning";
  if (hour < 18) return "Good afternoon";
  return "Good evening";
}

function getFirstName(fullName: string | null | undefined, email: string): string {
  if (fullName && fullName.trim().length > 0) {
    return fullName.trim().split(/\s+/)[0];
  }
  return email.split("@")[0];
}

function countTotalTasks(byStatus: Record<string, number> | undefined): number {
  if (!byStatus) return 0;
  return Object.values(byStatus).reduce(
    (sum, value) =>
      sum + (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0),
    0,
  );
}

function DashboardContent() {
  const { api, user, profile } = useAuth();
  const { syncPendingApprovalsCount } = useShellStatus();
  const permissions = profile?.permissions;

  const canCreateTask = hasPermission(permissions, "tasks:create");
  const canPlanTask = hasPermission(permissions, "tasks:update:own");
  const canReadApprovals = hasPermission(permissions, "approvals:read:own");
  const canReadExecutions = hasPermission(permissions, "executions:read:own");
  const canReadDevices = hasPermission(permissions, "devices:manage:own");

  const [prefillObjective, setPrefillObjective] = useState<string | null>(null);
  const handlePrefillConsumed = useCallback(() => {
    setPrefillObjective(null);
  }, []);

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

  // Keep the shell sidebar/drawer approval badge instantaneously aligned.
  useEffect(() => {
    if (data?.summary.approvals !== null && data?.summary.approvals !== undefined) {
      syncPendingApprovalsCount(data.summary.approvals.pending_total);
    }
  }, [data?.summary.approvals, syncPendingApprovalsCount]);

  const errorMessage =
    error instanceof Error ? error.message : "Could not load dashboard summary.";

  const totalTasks = countTotalTasks(data?.summary.tasks.by_status);
  const pendingApprovalsTotal = data?.summary.approvals?.pending_total ?? 0;
  const activeMissionsTotal = data?.summary.tasks.active_total ?? 0;
  const firstName = user ? getFirstName(user.full_name, user.email) : "";

  const overviewLine = data
    ? activeMissionsTotal > 0 || pendingApprovalsTotal > 0
      ? [
          activeMissionsTotal > 0
            ? `${activeMissionsTotal} active ${activeMissionsTotal === 1 ? "mission" : "missions"}`
            : null,
          pendingApprovalsTotal > 0
            ? `${pendingApprovalsTotal} awaiting your approval`
            : null,
        ]
          .filter(Boolean)
          .join(" · ")
      : totalTasks === 0
        ? "Workspace ready — describe an objective below to launch your first mission."
        : "All clear — no active missions or pending approvals right now."
    : "Connecting to your workspace telemetry...";

  return (
    <div className="space-y-6">
      {/* 1. Welcome / Command Header */}
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <h2 className="text-xl font-semibold tracking-tight text-[var(--atlas-text-primary)] sm:text-2xl">
            {getGreeting()}
            {firstName ? `, ${firstName}` : ""}
          </h2>
          <p className="text-sm text-[var(--atlas-text-secondary)]">
            {overviewLine}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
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
          {canCreateTask && (
            <Link
              href="/tasks/new"
              className="rounded-lg border border-[var(--atlas-accent-primary)]/45 bg-[var(--atlas-accent-primary-soft)] px-3.5 py-1.5 text-xs font-semibold text-[var(--atlas-accent-primary)] transition hover:brightness-110"
            >
              New Mission
            </Link>
          )}
        </div>
      </header>

      {/* 2. Primary Interaction: Goal Launcher */}
      <GoalLauncher
        canCreateTask={canCreateTask}
        canPlanTask={canPlanTask}
        prefillObjective={prefillObjective}
        onPrefillConsumed={handlePrefillConsumed}
        onMissionCreated={() => void refetch()}
      />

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
        <div className="space-y-5">
          {Boolean(error) && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--atlas-status-warn)]/40 bg-[var(--atlas-status-warn-soft)] px-4 py-2.5 text-xs text-[var(--atlas-status-warn)]"
            >
              <span>
                Background refresh failed: {errorMessage} Showing last loaded
                snapshot.
              </span>
              <button
                type="button"
                onClick={() => void refetch()}
                className="rounded border border-[var(--atlas-status-warn)]/50 px-2.5 py-1 text-xs font-medium hover:brightness-110"
              >
                Retry
              </button>
            </div>
          )}

          {data.secondaryNotices.length > 0 && (
            <div
              role="status"
              className="rounded-lg border border-[var(--atlas-status-warn)]/35 bg-[var(--atlas-status-warn-soft)] px-4 py-2.5 text-xs text-[var(--atlas-status-warn)]"
            >
              Some recent activity sections are temporarily unavailable:{" "}
              {data.secondaryNotices.join(" ")}
            </div>
          )}

          {/* Urgent Pending Approvals surfaced immediately below Goal Launcher */}
          {canReadApprovals &&
            data.summary.approvals !== null &&
            pendingApprovalsTotal > 0 && (
              <PendingApprovalsPanel
                items={data.pendingApprovals ?? []}
                pendingTotal={data.summary.approvals.pending_total}
                nextExpiresAt={data.summary.approvals.next_expires_at}
              />
            )}

          {/* Thoughtful Empty-State Onboarding */}
          {totalTasks === 0 && (
            <OnboardingChecklist
              emailVerified={Boolean(user?.email_verified)}
              onUseStarterGoal={(goal) => setPrefillObjective(goal)}
            />
          )}

          {/* 3 & 4. Mission Overview Ribbon + Compact Proportional Lifecycle Bar */}
          <SummaryCards summary={data.summary} />

          {/* 5. Recent Missions & Recent Executions */}
          <RecentActivity
            tasks={data.recentTasks}
            executions={
              canReadExecutions && data.summary.executions !== null
                ? (data.recentExecutions ?? [])
                : null
            }
            canCreateTask={canCreateTask}
          />

          {/* Quiet Pending Approvals panel when clear */}
          {canReadApprovals &&
            data.summary.approvals !== null &&
            pendingApprovalsTotal === 0 && (
              <PendingApprovalsPanel
                items={data.pendingApprovals ?? []}
                pendingTotal={0}
                nextExpiresAt={null}
              />
            )}

          {/* 6. System Intelligence Strip */}
          <SystemIntelligencePanel
            executions={
              canReadExecutions ? data.summary.executions : null
            }
            canReadDevices={canReadDevices}
          />
        </div>
      )}
    </div>
  );
}

export default function DashboardPage() {
  return (
    <AppShell
      title="Command Center"
      subtitle="Delegate objectives, oversee active missions, and govern autonomous execution."
    >
      <ProtectedRoute requiredPermission="tasks:read:own">
        <DashboardContent />
      </ProtectedRoute>
    </AppShell>
  );
}
