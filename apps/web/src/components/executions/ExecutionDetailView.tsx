"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  AgentItem,
  ExecutionArtifactItem,
  ExecutionDetailResponse,
  ExecutionSummary,
  TaskDetailResponse,
  TaskEventItem,
} from "@atlas/shared-types";
import { TaskTimeline } from "@/components/tasks/TaskTimeline";
import { AtlasApiError } from "@/lib/api-client";
import { useAuth } from "@/lib/auth-context";
import {
  formatDateTime,
  formatDurationBetween,
  isApprovalOverduePending,
} from "@/lib/format";
import { useTaskStream } from "@/lib/realtime/use-task-stream";
import { getAvailableExecutionActions } from "@/lib/task-actions";
import { useApiResource } from "@/lib/use-api-resource";
import { hasPermission } from "@/lib/validation";
import {
  ConnectionIndicator,
  ErrorState,
  HashChip,
  LoadingState,
  RiskBadge,
  StatusBadge,
} from "@/components/ui";
import { ArtifactList } from "./ArtifactList";
import {
  ExecutionOverview,
  type ExecutionDagStepRef,
} from "./ExecutionOverview";
import { InvocationAttempts } from "./InvocationAttempts";
import { PolicyDecisionList } from "./PolicyDecisionList";

const TERMINAL_EXECUTION_STATUSES = new Set<string>([
  "completed",
  "failed",
  "denied",
  "cancelled",
  "expired",
  "timed_out",
]);

interface ExecutionDetailBundle {
  detail: ExecutionDetailResponse;
  taskDetail: TaskDetailResponse | null;
  taskEvents: TaskEventItem[];
  siblingExecutions: ExecutionSummary[];
  agentLabel: string | null;
}

function mergeEventsSorted(
  existing: readonly TaskEventItem[],
  incoming: readonly TaskEventItem[],
): TaskEventItem[] {
  const bySeq = new Map<number, TaskEventItem>();
  for (const ev of existing) {
    bySeq.set(ev.sequence, ev);
  }
  for (const ev of incoming) {
    bySeq.set(ev.sequence, ev);
  }
  return Array.from(bySeq.values()).sort((a, b) => a.sequence - b.sequence);
}

function resolveAgentLabel(
  agents: readonly AgentItem[],
  agentVersionId: string | null | undefined,
): string | null {
  if (!agentVersionId) return null;
  for (const agent of agents) {
    if (agent.latest_version?.id === agentVersionId) {
      return `${agent.name} v${agent.latest_version.version}`;
    }
    const ver = agent.versions.find((v) => v.id === agentVersionId);
    if (ver) {
      return `${agent.name} v${ver.version}`;
    }
  }
  return null;
}

function buildLifecycleMilestones(
  detail: ExecutionDetailResponse,
): Array<{ id: string; label: string; detail: string; timestamp: string }> {
  const milestones: Array<{
    id: string;
    label: string;
    detail: string;
    timestamp: string;
  }> = [];
  const ex = detail.execution;
  milestones.push({
    id: "created",
    label: "Execution Created",
    detail: `${ex.tool_name} v${ex.tool_version} targeting ${ex.execution_location}`,
    timestamp: ex.created_at,
  });
  for (const pd of detail.policy_decisions) {
    milestones.push({
      id: `pd-${pd.id}`,
      label: `Policy: ${pd.decision.replace(/_/g, " ")}`,
      detail: `Risk ${pd.risk_class} · ${pd.reason_codes.join(", ") || "No codes"}`,
      timestamp: pd.created_at,
    });
  }
  for (const ap of detail.approvals) {
    milestones.push({
      id: `ap-req-${ap.id}`,
      label: `Approval Requested (#${ap.request_sequence})`,
      detail: `Risk ${ap.risk_class}`,
      timestamp: ap.requested_at,
    });
    if (ap.decided_at) {
      milestones.push({
        id: `ap-dec-${ap.id}`,
        label: `Approval ${ap.status.replace(/_/g, " ")}`,
        detail: ap.decision_reason ?? "Decision recorded",
        timestamp: ap.decided_at,
      });
    }
  }
  if (ex.started_at) {
    milestones.push({
      id: "started",
      label: "Execution Started",
      detail: `Attempt #${ex.attempt}`,
      timestamp: ex.started_at,
    });
  }
  if (ex.finished_at) {
    milestones.push({
      id: "finished",
      label: `Execution ${ex.status.replace(/_/g, " ")}`,
      detail: `Duration ${formatDurationBetween(ex.started_at, ex.finished_at)}`,
      timestamp: ex.finished_at,
    });
  }
  return milestones.sort(
    (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime(),
  );
}

export function ExecutionDetailView({ executionId }: { executionId: string }) {
  const { api, user, profile, authedRequest } = useAuth();
  const permissions = profile?.permissions;
  const canReadTasks = hasPermission(permissions, "tasks:read:own");
  const canReadAgents = hasPermission(permissions, "agents:read");
  const canReadExecutions = hasPermission(permissions, "executions:read:own");

  const [streamEvents, setStreamEvents] = useState<TaskEventItem[]>([]);

  useEffect(() => {
    setStreamEvents([]);
  }, [executionId]);

  const { data, error, isLoading, isRefreshing, lastUpdatedAt, refetch } =
    useApiResource<ExecutionDetailBundle>(
      async (token) => {
        const detail = await api.getExecutionDetail(token, executionId);
        const ex = detail.execution;

        let taskDetail: TaskDetailResponse | null = null;
        let taskEvents: TaskEventItem[] = [];
        let siblingExecutions: ExecutionSummary[] = [];
        let agentLabel: string | null = null;

        if (ex.task_id) {
          if (canReadTasks && typeof api.getTaskDetail === "function") {
            try {
              taskDetail = await api.getTaskDetail(token, ex.task_id);
            } catch (err) {
              if (err instanceof AtlasApiError && err.status === 401) throw err;
            }
          }
          if (canReadTasks && typeof api.listTaskEvents === "function") {
            try {
              const evRes = await api.listTaskEvents(token, ex.task_id, {
                after_sequence: 0,
                limit: 100,
              });
              taskEvents = evRes.items;
            } catch (err) {
              if (err instanceof AtlasApiError && err.status === 401) throw err;
            }
          }
          if (
            canReadExecutions &&
            user?.id &&
            typeof api.listExecutions === "function"
          ) {
            try {
              const sibRes = await api.listExecutions(token, {
                user_id: user.id,
                task_id: ex.task_id,
                limit: 20,
                offset: 0,
              });
              siblingExecutions = sibRes.items.filter(
                (item) => item.id !== ex.id,
              );
            } catch (err) {
              if (err instanceof AtlasApiError && err.status === 401) throw err;
            }
          }
        }

        if (
          ex.agent_version_id &&
          canReadAgents &&
          typeof api.listAgents === "function"
        ) {
          try {
            const agents = await api.listAgents(token);
            agentLabel = resolveAgentLabel(agents, ex.agent_version_id);
          } catch (err) {
            if (err instanceof AtlasApiError && err.status === 401) throw err;
          }
        }

        return {
          detail,
          taskDetail,
          taskEvents,
          siblingExecutions,
          agentLabel,
        };
      },
      [executionId, user?.id, canReadTasks, canReadAgents, canReadExecutions],
      {
        enabled: Boolean(user?.id && executionId),
      },
    );

  const execution = data?.detail.execution ?? null;
  const isOwner = Boolean(
    execution && user?.id && execution.user_id === user.id,
  );
  const isTerminal = execution
    ? TERMINAL_EXECUTION_STATUSES.has(execution.status)
    : true;
  const canUseTaskStream = Boolean(
    execution &&
      execution.task_id &&
      !isTerminal &&
      isOwner &&
      typeof api?.issueRealtimeTicket === "function",
  );
  const isDirectActivePolling = Boolean(
    execution && !execution.task_id && !isTerminal,
  );

  // Explicit visibility-aware polling ONLY for active direct executions (no WS endpoint exists).
  useEffect(() => {
    if (!isDirectActivePolling) return;
    const id = setInterval(() => {
      if (
        typeof document !== "undefined" &&
        document.visibilityState === "hidden"
      ) {
        return;
      }
      void refetch();
    }, 5_000);
    return () => clearInterval(id);
  }, [isDirectActivePolling, refetch]);

  const mergedTaskEvents = useMemo(
    () => mergeEventsSorted(data?.taskEvents ?? [], streamEvents),
    [data?.taskEvents, streamEvents],
  );

  const latestSequence = useMemo(
    () =>
      mergedTaskEvents.length > 0
        ? mergedTaskEvents[mergedTaskEvents.length - 1].sequence
        : 0,
    [mergedTaskEvents],
  );

  const handleStreamEvent = useCallback((event: TaskEventItem) => {
    setStreamEvents((prev) => mergeEventsSorted(prev, [event]));
  }, []);

  const handleTaskActivity = useCallback(() => {
    void refetch();
  }, [refetch]);

  const stream = useTaskStream({
    taskId: execution?.task_id ?? "",
    enabled: Boolean(!isLoading && error === null && canUseTaskStream),
    initialSequence: latestSequence,
    onEvent: handleStreamEvent,
    onTaskActivity: handleTaskActivity,
  });

  const isUnavailable =
    !isLoading &&
    error instanceof AtlasApiError &&
    (error.status === 403 || error.status === 404);

  const handleArtifactDownload = async (artifact: ExecutionArtifactItem) => {
    if (!data) return;
    const { blob, filename } = await authedRequest((token) =>
      api.downloadExecutionArtifact(
        token,
        data.detail.execution.id,
        artifact.id,
        artifact.filename,
      ),
    );
    const objectUrl = URL.createObjectURL(blob);
    try {
      const link = document.createElement("a");
      link.href = objectUrl;
      link.download = filename;
      link.rel = "noopener";
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  };

  const liveStatusBadge = canUseTaskStream ? (
    <ConnectionIndicator
      state={stream.connectionState}
      detail={stream.connectionDetail}
    />
  ) : isDirectActivePolling ? (
    <span
      role="status"
      aria-live="polite"
      className="inline-flex items-center gap-1.5 rounded-full border border-[var(--atlas-status-warn)]/40 bg-[var(--atlas-bg-surface)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--atlas-status-warn)]"
    >
      <span
        className="h-1.5 w-1.5 rounded-full bg-[var(--atlas-status-warn)]"
        aria-hidden="true"
      />
      Polling (5s)
    </span>
  ) : null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          href="/executions"
          className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--atlas-text-primary)] transition-colors hover:border-[var(--atlas-border-strong)] hover:bg-[var(--atlas-bg-elevated)]"
        >
          &larr; Back to Execution Explorer
        </Link>

        <div className="flex flex-wrap items-center gap-3 text-xs text-[var(--atlas-text-muted)]">
          {lastUpdatedAt && (
            <span className="tabular-nums">
              Updated {formatDateTime(lastUpdatedAt)}
            </span>
          )}
          <button
            type="button"
            disabled={isRefreshing}
            onClick={() => void refetch()}
            className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--atlas-text-primary)] transition-colors hover:bg-[var(--atlas-bg-elevated)] disabled:opacity-50"
          >
            {isRefreshing ? "Refreshing..." : "Refresh"}
          </button>
        </div>
      </div>

      {isLoading && (
        <LoadingState label="Loading execution details..." rows={4} />
      )}

      {isUnavailable && (
        <div
          role="alert"
          className="rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-8 space-y-3"
        >
          <h2 className="text-lg font-semibold text-[var(--atlas-text-primary)]">
            Execution Not Available
          </h2>
          <p className="text-sm text-[var(--atlas-text-secondary)]">
            This execution could not be found or you do not have access to view
            it.
          </p>
          <Link
            href="/executions"
            className="inline-block text-sm font-medium text-[var(--atlas-accent-primary)] hover:underline"
          >
            Return to Execution Explorer
          </Link>
        </div>
      )}

      {!isLoading && !isUnavailable && error !== null && (
        <ErrorState
          error={error}
          title="Unable to load execution"
          onRetry={() => void refetch()}
        />
      )}

      {!isLoading && error === null && data && (() => {
        const ex = data.detail.execution;
        const hints = getAvailableExecutionActions(
          ex,
          user?.id,
          profile?.permissions,
        );
        const matchedStep: ExecutionDagStepRef | null =
          ex.step_id && data.taskDetail
            ? (() => {
                const step = data.taskDetail.steps.find(
                  (s) => s.id === ex.step_id,
                );
                return step
                  ? {
                      step_key: step.step_key,
                      step_order: step.step_order,
                      title: step.title,
                    }
                  : null;
              })()
            : null;
        const milestones = buildLifecycleMilestones(data.detail);

        return (
          <div className="space-y-6">
            <ExecutionOverview
              execution={ex}
              currentUserId={user?.id}
              permissions={profile?.permissions}
              onCancel={(payload) =>
                authedRequest((token) =>
                  api.cancelExecution(token, ex.id, payload),
                )
              }
              onRetry={() =>
                authedRequest((token) => api.retryExecution(token, ex.id, {}))
              }
              onRequestReapproval={() =>
                authedRequest((token) =>
                  api.requestReapproval(token, ex.id, {}),
                )
              }
              onRefresh={() => refetch()}
              taskTitle={data.taskDetail?.task.title ?? null}
              dagStep={matchedStep}
              agentLabel={data.agentLabel}
              liveStatusBadge={liveStatusBadge}
            />

            {/* Prominent Artifacts & Approvals Grid */}
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
              <section
                aria-label="Artifacts"
                className="rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-5 sm:p-6 space-y-4"
              >
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-base font-semibold text-[var(--atlas-text-primary)]">
                    Artifacts
                  </h2>
                  <span className="rounded-full border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] px-2 py-0.5 font-mono text-[11px] tabular-nums text-[var(--atlas-text-muted)]">
                    {data.detail.artifacts.length}
                  </span>
                </div>
                <ArtifactList
                  artifacts={data.detail.artifacts}
                  canDownload={hints.canDownloadArtifacts}
                  isForeign={hints.isReadOnlyForeign}
                  onDownload={handleArtifactDownload}
                />
              </section>

              <section
                aria-label="Approval Records"
                className="rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-5 sm:p-6 space-y-4"
              >
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-base font-semibold text-[var(--atlas-text-primary)]">
                    Approval Records
                  </h2>
                  <span className="rounded-full border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] px-2 py-0.5 font-mono text-[11px] tabular-nums text-[var(--atlas-text-muted)]">
                    {data.detail.approvals.length}
                  </span>
                </div>
                {data.detail.approvals.length === 0 ? (
                  <p className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/50 px-4 py-3 text-xs text-[var(--atlas-text-muted)]">
                    No approval requests recorded for this execution.
                  </p>
                ) : (
                  <ul className="space-y-3" aria-label="Linked approvals">
                    {data.detail.approvals.map((ap) => {
                      const overdue = isApprovalOverduePending(
                        ap.status,
                        ap.expires_at,
                      );
                      return (
                        <li
                          key={ap.id}
                          className="flex flex-wrap items-start justify-between gap-4 rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/60 p-4 text-xs"
                        >
                          <div className="space-y-2 min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="rounded-md border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums text-[var(--atlas-text-primary)]">
                                Request #{ap.request_sequence}
                              </span>
                              <StatusBadge
                                status={ap.status}
                                domain="approval"
                                labelOverride={
                                  overdue ? "Expired (awaiting sweep)" : undefined
                                }
                              />
                              <RiskBadge riskClass={ap.risk_class} />
                            </div>
                            <HashChip hash={ap.action_hash} label="Action Hash" />
                            <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] tabular-nums text-[var(--atlas-text-muted)]">
                              <span>
                                Requested: {formatDateTime(ap.requested_at)}
                              </span>
                              {ap.decided_at && (
                                <span>
                                  Decided: {formatDateTime(ap.decided_at)}
                                </span>
                              )}
                            </div>
                            {ap.decision_reason && (
                              <p className="text-[var(--atlas-text-secondary)] break-words">
                                {ap.decision_reason}
                              </p>
                            )}
                          </div>
                          <Link
                            href={`/approvals/${encodeURIComponent(ap.id)}`}
                            className="shrink-0 rounded-lg border border-[var(--atlas-accent-primary)]/40 bg-[var(--atlas-accent-primary-soft)] px-3 py-1.5 text-xs font-medium text-[var(--atlas-accent-primary)] hover:bg-[var(--atlas-accent-primary)]/20"
                          >
                            Inspect Approval
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            </div>

            {/* Policy Decisions */}
            <section
              aria-label="Policy Decisions"
              className="rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-5 sm:p-6 space-y-4"
            >
              <div>
                <h2 className="text-base font-semibold text-[var(--atlas-text-primary)]">
                  Policy Decisions
                </h2>
                <p className="mt-0.5 text-xs text-[var(--atlas-text-muted)]">
                  Deterministic policy evaluations and plain-English reason
                  explanations.
                </p>
              </div>
              <PolicyDecisionList decisions={data.detail.policy_decisions} />
            </section>

            {/* Lifecycle & Event Timeline */}
            <section
              aria-label="Execution Timeline"
              className="rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-5 sm:p-6 space-y-5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-semibold text-[var(--atlas-text-primary)]">
                    Lifecycle &amp; Event Timeline
                  </h2>
                  <p className="mt-0.5 text-xs text-[var(--atlas-text-muted)]">
                    {ex.task_id
                      ? "Execution milestones and mission event stream linked by parent task."
                      : "Execution lifecycle milestones. Direct executions do not have a task WebSocket stream."}
                  </p>
                </div>
                {liveStatusBadge}
              </div>

              <ol
                aria-label="Execution milestones"
                className="relative space-y-2 border-l border-[var(--atlas-border-strong)] pl-4 text-xs"
              >
                {milestones.map((m) => (
                  <li key={m.id} className="relative space-y-0.5 py-1">
                    <span
                      aria-hidden="true"
                      className="absolute -left-[21px] top-2.5 h-2 w-2 rounded-full bg-[var(--atlas-accent-primary)] ring-4 ring-[var(--atlas-bg-surface)]"
                    />
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium capitalize text-[var(--atlas-text-primary)]">
                        {m.label}
                      </span>
                      <time
                        dateTime={m.timestamp}
                        className="font-mono text-[11px] tabular-nums text-[var(--atlas-text-muted)]"
                      >
                        {formatDateTime(m.timestamp)}
                      </time>
                    </div>
                    <p className="text-[11px] text-[var(--atlas-text-secondary)] break-words">
                      {m.detail}
                    </p>
                  </li>
                ))}
              </ol>

              {mergedTaskEvents.length > 0 && (
                <div className="space-y-3 border-t border-[var(--atlas-border-subtle)] pt-4">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--atlas-text-secondary)]">
                    Parent Mission Events
                  </h3>
                  <TaskTimeline events={mergedTaskEvents} />
                </div>
              )}
            </section>

            {/* Tool Invocation Attempts */}
            <section
              aria-label="Invocation Attempts"
              className="rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-5 sm:p-6 space-y-4"
            >
              <h2 className="text-base font-semibold text-[var(--atlas-text-primary)]">
                Invocation Attempts
              </h2>
              <InvocationAttempts invocations={data.detail.invocations} />
            </section>

            {/* Related Mission Executions */}
            {data.siblingExecutions.length > 0 && (
              <section
                aria-label="Related Mission Executions"
                className="rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-5 sm:p-6 space-y-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-base font-semibold text-[var(--atlas-text-primary)]">
                    Related Mission Executions
                  </h2>
                  {ex.task_id && (
                    <Link
                      href={`/executions?task_id=${encodeURIComponent(ex.task_id)}`}
                      className="text-xs font-medium text-[var(--atlas-accent-primary)] hover:underline"
                    >
                      View all in Explorer
                    </Link>
                  )}
                </div>
                <ul className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                  {data.siblingExecutions.map((sib) => (
                    <li key={sib.id}>
                      <Link
                        href={`/executions/${encodeURIComponent(sib.id)}`}
                        className="flex items-center justify-between gap-3 rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/60 p-3 text-xs transition-colors hover:border-[var(--atlas-accent-primary)]/45 hover:bg-[var(--atlas-bg-elevated)]/60"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <p className="truncate font-medium text-[var(--atlas-text-primary)]">
                            {sib.tool_name}
                          </p>
                          <p className="text-[11px] tabular-nums text-[var(--atlas-text-muted)]">
                            Attempt #{sib.attempt} &middot;{" "}
                            {formatDurationBetween(
                              sib.started_at,
                              sib.finished_at,
                            )}
                          </p>
                        </div>
                        <StatusBadge status={sib.status} domain="execution" />
                      </Link>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        );
      })()}
    </div>
  );
}
