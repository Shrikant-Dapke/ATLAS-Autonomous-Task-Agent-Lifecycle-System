"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  AgentItem,
  ApprovalItem,
  ExecutionSummary,
  TaskDetailResponse,
  TaskEventItem,
  ToolDefinitionItem,
} from "@atlas/shared-types";
import { AtlasApiError } from "@/lib/api-client";
import { useAuth } from "@/lib/auth-context";
import {
  formatDateTime,
  formatDurationBetween,
  isApprovalOverduePending,
  truncateHash,
} from "@/lib/format";
import { useTaskStream } from "@/lib/realtime/use-task-stream";
import { getStatusMeta } from "@/lib/status-maps";
import { useApiResource } from "@/lib/use-api-resource";
import { hasPermission } from "@/lib/validation";
import {
  ConnectionIndicator,
  ErrorState,
  JsonTextViewer,
  LoadingState,
  RiskBadge,
  StatusBadge,
} from "@/components/ui";
import { PlanPreview } from "./PlanPreview";
import { TaskControls } from "./TaskControls";
import { TaskTimeline } from "./TaskTimeline";

interface TaskDetailBundle {
  detail: TaskDetailResponse;
  events: TaskEventItem[];
  executions: ExecutionSummary[];
  pendingApprovals: ApprovalItem[];
  agents: AgentItem[];
  tools: ToolDefinitionItem[];
  secondaryNotice: string | null;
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

export function TaskDetailView({ taskId }: { taskId: string }) {
  const { api, user, profile, authedRequest } = useAuth();
  const permissions = profile?.permissions;

  const canReadExecutions = hasPermission(permissions, "executions:read:own");
  const canReadApprovals = hasPermission(permissions, "approvals:read:own");
  const canReadAgents = hasPermission(permissions, "agents:read");
  const canReadTools = hasPermission(permissions, "tools:read");

  const [streamEvents, setStreamEvents] = useState<TaskEventItem[]>([]);
  const [selectedPlanId, setSelectedPlanId] = useState<string | null>(null);

  useEffect(() => {
    setStreamEvents([]);
    setSelectedPlanId(null);
  }, [taskId]);

  const { data, error, isLoading, isRefreshing, lastUpdatedAt, refetch } =
    useApiResource<TaskDetailBundle>(
      async (token) => {
        const detail = await api.getTaskDetail(token, taskId);
        const notices: string[] = [];

        let events: TaskEventItem[] = [];
        try {
          const evRes = await api.listTaskEvents(token, taskId, {
            after_sequence: 0,
            limit: 200,
          });
          events = evRes.items;
        } catch (err) {
          if (err instanceof AtlasApiError && err.status === 401) throw err;
          notices.push("Historical task events could not be loaded.");
        }

        let executions: ExecutionSummary[] = [];
        if (canReadExecutions && user?.id) {
          try {
            const exRes = await api.listExecutions(token, {
              user_id: user.id,
              task_id: taskId,
              limit: 50,
              offset: 0,
            });
            executions = exRes.items;
          } catch (err) {
            if (err instanceof AtlasApiError && err.status === 401) throw err;
            notices.push("Linked execution history could not be loaded.");
          }
        }

        let pendingApprovals: ApprovalItem[] = [];
        if (canReadApprovals && user?.id) {
          try {
            const apRes = await api.listApprovals(token, {
              user_id: user.id,
              status: "pending",
              limit: 50,
              offset: 0,
            });
            const taskExecIds = new Set<string>();
            for (const step of detail.steps) {
              if (step.latest_execution_id) {
                taskExecIds.add(step.latest_execution_id);
              }
            }
            for (const ex of executions) {
              taskExecIds.add(ex.id);
            }
            pendingApprovals = apRes.items.filter((ap) =>
              taskExecIds.has(ap.execution_id),
            );
          } catch (err) {
            if (err instanceof AtlasApiError && err.status === 401) throw err;
            notices.push("Pending approvals could not be checked.");
          }
        }

        let agents: AgentItem[] = [];
        if (canReadAgents) {
          try {
            agents = await api.listAgents(token);
          } catch (err) {
            if (err instanceof AtlasApiError && err.status === 401) throw err;
          }
        }

        let tools: ToolDefinitionItem[] = [];
        if (canReadTools) {
          try {
            const toolRes = await api.listTools(token);
            tools = toolRes.items;
          } catch (err) {
            if (err instanceof AtlasApiError && err.status === 401) throw err;
          }
        }

        return {
          detail,
          events,
          executions,
          pendingApprovals,
          agents,
          tools,
          secondaryNotice: notices.length > 0 ? notices.join(" ") : null,
        };
      },
      [
        taskId,
        user?.id,
        canReadExecutions,
        canReadApprovals,
        canReadAgents,
        canReadTools,
      ],
      {
        enabled: Boolean(user?.id && taskId),
      },
    );

  const task = data?.detail.task ?? null;
  const isOwner = Boolean(task && user?.id && task.user_id === user.id);
  const isPermanentlyTerminal = task
    ? getStatusMeta(task.status, "task").isPermanentlyTerminal
    : true;

  const mergedEvents = useMemo(
    () => mergeEventsSorted(data?.events ?? [], streamEvents),
    [data?.events, streamEvents],
  );

  const latestSequence = useMemo(
    () =>
      mergedEvents.length > 0
        ? mergedEvents[mergedEvents.length - 1].sequence
        : 0,
    [mergedEvents],
  );

  const handleStreamEvent = useCallback((event: TaskEventItem) => {
    setStreamEvents((prev) => mergeEventsSorted(prev, [event]));
  }, []);

  const handleTaskActivity = useCallback(() => {
    void refetch();
  }, [refetch]);

  const { connectionState, connectionDetail, authError, reconnect } =
    useTaskStream({
      taskId,
      enabled: Boolean(
        !isLoading &&
          error === null &&
          task &&
          task.id === taskId &&
          isOwner &&
          !isPermanentlyTerminal,
      ),
      initialSequence: latestSequence,
      onEvent: handleStreamEvent,
      onTaskActivity: handleTaskActivity,
    });

  const agentsByVersionId = useMemo(() => {
    const map = new Map<string, { agent: AgentItem; version: number }>();
    for (const agent of data?.agents ?? []) {
      for (const ver of agent.versions) {
        map.set(ver.id, { agent, version: ver.version });
      }
      if (agent.latest_version) {
        map.set(agent.latest_version.id, {
          agent,
          version: agent.latest_version.version,
        });
      }
    }
    return map;
  }, [data?.agents]);

  const toolsByName = useMemo(() => {
    const map = new Map<string, ToolDefinitionItem>();
    for (const tool of data?.tools ?? []) {
      if (!map.has(tool.name)) {
        map.set(tool.name, tool);
      }
    }
    return map;
  }, [data?.tools]);

  const isUnavailable =
    !isLoading &&
    error instanceof AtlasApiError &&
    (error.status === 403 || error.status === 404);

  const plans = data?.detail.plans ?? [];
  const activePlan = useMemo(() => {
    if (!plans.length) return null;
    if (selectedPlanId) {
      const found = plans.find((p) => p.id === selectedPlanId);
      if (found) return found;
    }
    if (task?.current_plan_id) {
      const current = plans.find((p) => p.id === task.current_plan_id);
      if (current) return current;
    }
    return plans[plans.length - 1];
  }, [plans, selectedPlanId, task?.current_plan_id]);

  const stepsForSelectedPlan = useMemo(() => {
    if (!activePlan || !data) return [];
    if (activePlan.id === data.detail.task.current_plan_id) {
      return data.detail.steps;
    }
    return [];
  }, [activePlan, data]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          href="/tasks"
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-slate-700 hover:bg-slate-800"
        >
          &larr; Back to Tasks
        </Link>

        <div className="flex flex-wrap items-center gap-3 text-xs text-slate-400">
          {task && isOwner && !isPermanentlyTerminal && (
            <ConnectionIndicator
              state={connectionState}
              detail={connectionDetail}
            />
          )}
          {task &&
            isOwner &&
            !isPermanentlyTerminal &&
            (connectionState === "error" || connectionState === "polling") && (
              <button
                type="button"
                onClick={reconnect}
                className="rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-2.5 py-1 text-xs font-medium text-cyan-200 hover:bg-cyan-500/25"
              >
                Reconnect
              </button>
            )}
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

      {authError && (
        <div
          role="alert"
          className="rounded-xl border border-rose-800/70 bg-rose-950/30 px-4 py-3 text-xs text-rose-100"
        >
          Live stream authentication failed: {authError}
        </div>
      )}

      {isLoading && <LoadingState label="Loading task details..." rows={4} />}

      {isUnavailable && (
        <div
          role="alert"
          className="rounded-2xl border border-slate-800 bg-slate-900/70 p-8 space-y-3"
        >
          <h2 className="text-lg font-semibold text-white">
            Task Not Available
          </h2>
          <p className="text-sm text-slate-300">
            This task could not be found or you do not have access to view it.
          </p>
          <Link
            href="/tasks"
            className="inline-block text-sm font-medium text-cyan-400 hover:underline"
          >
            Return to Tasks
          </Link>
        </div>
      )}

      {!isLoading && !isUnavailable && error !== null && (
        <ErrorState
          error={error}
          title="Unable to load task"
          onRetry={() => void refetch()}
        />
      )}

      {!isLoading && error === null && data && task && (
        <div className="space-y-6">
          {data.secondaryNotice && (
            <div
              role="status"
              className="rounded-xl border border-amber-700/60 bg-amber-950/30 px-4 py-2.5 text-xs text-amber-200"
            >
              {data.secondaryNotice}
            </div>
          )}

          {data.pendingApprovals.length > 0 && (
            <section
              aria-label="Pending Approvals Banner"
              className="rounded-2xl border border-amber-600/60 bg-amber-950/25 p-5 space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-amber-200">
                  Pending Approvals Required ({data.pendingApprovals.length})
                </h2>
                <Link
                  href="/approvals"
                  className="text-xs font-medium text-amber-200 hover:underline"
                >
                  Open Approval Center
                </Link>
              </div>
              <ul className="space-y-2">
                {data.pendingApprovals.map((ap) => {
                  const overdue = isApprovalOverduePending(
                    ap.status,
                    ap.expires_at,
                  );
                  return (
                    <li
                      key={ap.id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-700/50 bg-slate-950/50 px-4 py-2.5 text-xs"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <StatusBadge
                          status={ap.status}
                          domain="approval"
                          labelOverride={
                            overdue ? "Expired (awaiting sweep)" : undefined
                          }
                        />
                        <RiskBadge riskClass={ap.risk_class} />
                        <span className="font-mono text-slate-300">
                          Execution {truncateHash(ap.execution_id, 8, 4)}
                        </span>
                      </div>
                      <Link
                        href={`/approvals/${encodeURIComponent(ap.id)}`}
                        className="rounded-lg border border-amber-500/50 bg-amber-500/15 px-3 py-1 font-medium text-amber-100 hover:bg-amber-500/25"
                      >
                        Review &amp; Decide
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          {/* Task overview card */}
          <section
            aria-label="Task Overview"
            className="rounded-2xl border border-slate-800 bg-slate-900/60 p-6 space-y-5"
          >
            <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-800 pb-4">
              <div className="space-y-2">
                <h2 className="text-xl font-semibold text-white">
                  {task.title}
                </h2>
                <div className="flex flex-wrap items-center gap-2">
                  <StatusBadge status={task.status} domain="task" />
                  <span className="rounded border border-slate-700 bg-slate-950 px-2 py-0.5 text-[11px] text-slate-300">
                    {task.autonomy_level}
                  </span>
                  <span className="rounded border border-slate-700 bg-slate-950 px-2 py-0.5 text-[11px] text-slate-300">
                    {task.data_classification}
                  </span>
                  <span className="rounded border border-slate-800 bg-slate-950 px-2 py-0.5 text-[11px] text-slate-400">
                    Priority {task.priority}
                  </span>
                </div>
              </div>
              <div className="space-y-1 text-xs text-slate-400 sm:text-right">
                <div>
                  <span className="text-slate-500">Task ID:</span>{" "}
                  <span className="font-mono text-slate-300 break-all">
                    {task.id}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500">Created:</span>{" "}
                  <span className="text-slate-200">
                    {formatDateTime(task.created_at)}
                  </span>
                </div>
              </div>
            </div>

            <div className="space-y-1">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-400">
                Objective
              </h3>
              <p className="text-sm text-slate-200 whitespace-pre-wrap break-words">
                {task.objective}
              </p>
            </div>

            <dl className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-lg border border-slate-800/80 bg-slate-950/50 p-3">
                <dt className="text-slate-400">Owner ID</dt>
                <dd className="mt-1 font-mono text-slate-200 break-all">
                  {task.user_id}
                </dd>
              </div>
              <div className="rounded-lg border border-slate-800/80 bg-slate-950/50 p-3">
                <dt className="text-slate-400">Started At</dt>
                <dd className="mt-1 text-slate-200">
                  {formatDateTime(task.started_at)}
                </dd>
              </div>
              <div className="rounded-lg border border-slate-800/80 bg-slate-950/50 p-3">
                <dt className="text-slate-400">Finished At</dt>
                <dd className="mt-1 text-slate-200">
                  {formatDateTime(task.finished_at)}
                </dd>
              </div>
              <div className="rounded-lg border border-slate-800/80 bg-slate-950/50 p-3">
                <dt className="text-slate-400">Duration</dt>
                <dd className="mt-1 font-mono text-slate-200">
                  {formatDurationBetween(task.started_at, task.finished_at)}
                </dd>
              </div>
            </dl>

            <div className="space-y-2">
              {task.result_json !== null && (
                <JsonTextViewer
                  data={task.result_json}
                  title="Task Result"
                  defaultExpanded={false}
                  showSensitiveNotice={true}
                  emptyLabel="No result recorded."
                />
              )}
              {task.error_json !== null && (
                <JsonTextViewer
                  data={task.error_json}
                  title="Task Error"
                  defaultExpanded={false}
                  showSensitiveNotice={true}
                  emptyLabel="No error details."
                />
              )}
              {Object.keys(task.execution_preferences_json ?? {}).length >
                0 && (
                <JsonTextViewer
                  data={task.execution_preferences_json}
                  title="Execution Preferences"
                  defaultExpanded={false}
                  emptyLabel="Default preferences."
                />
              )}
            </div>
          </section>

          <TaskControls
            task={task}
            currentUserId={user?.id}
            permissions={permissions}
            onPlan={(replan) =>
              authedRequest((token) =>
                api.planTask(token, task.id, { replan }),
              )
            }
            onExecute={() =>
              authedRequest((token) => api.executeTask(token, task.id))
            }
            onRetry={(replan) =>
              authedRequest((token) =>
                api.retryTask(token, task.id, { replan }),
              )
            }
            onCancel={(payload) =>
              authedRequest((token) =>
                api.cancelTask(token, task.id, payload),
              )
            }
            onRefresh={() => refetch()}
          />

          {plans.length > 0 && activePlan && (
            <div className="space-y-3">
              {plans.length > 1 && (
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="text-slate-400">Plan revision:</span>
                  {plans.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => setSelectedPlanId(p.id)}
                      className={`rounded-full border px-3 py-1 font-mono text-[11px] ${
                        activePlan.id === p.id
                          ? "border-cyan-500/50 bg-cyan-500/15 text-cyan-200"
                          : "border-slate-800 bg-slate-900 text-slate-300 hover:border-slate-700"
                      }`}
                    >
                      v{p.revision} ({p.status})
                    </button>
                  ))}
                </div>
              )}
              <PlanPreview
                plan={activePlan}
                steps={stepsForSelectedPlan}
                agentsByVersionId={agentsByVersionId}
                toolsByName={toolsByName}
              />
            </div>
          )}

          {canReadExecutions && (
            <section
              aria-label="Execution History"
              className="rounded-2xl border border-slate-800 bg-slate-900/60 p-6 space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-base font-semibold text-white">
                  Execution History
                </h2>
                <Link
                  href={`/executions?task_id=${encodeURIComponent(task.id)}`}
                  className="text-xs font-medium text-cyan-300 hover:underline"
                >
                  Open in Execution Explorer
                </Link>
              </div>
              {data.executions.length === 0 ? (
                <p className="rounded-xl border border-slate-800 bg-slate-900/40 px-4 py-3 text-xs text-slate-400">
                  No execution attempts recorded for this task yet.
                </p>
              ) : (
                <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-950/50">
                  <table className="min-w-full divide-y divide-slate-800 text-left text-xs">
                    <thead className="bg-slate-900/80 text-[11px] uppercase tracking-wide text-slate-400">
                      <tr>
                        <th scope="col" className="px-4 py-2.5 font-medium">
                          Tool
                        </th>
                        <th scope="col" className="px-4 py-2.5 font-medium">
                          Status
                        </th>
                        <th scope="col" className="px-4 py-2.5 font-medium">
                          Risk
                        </th>
                        <th scope="col" className="px-4 py-2.5 font-medium">
                          Duration
                        </th>
                        <th
                          scope="col"
                          className="px-4 py-2.5 text-right font-medium"
                        >
                          Inspect
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/80">
                      {data.executions.map((ex) => (
                        <tr key={ex.id} className="hover:bg-slate-900/60">
                          <td className="px-4 py-2.5 font-mono text-slate-100">
                            {ex.tool_name} v{ex.tool_version} (#{ex.attempt})
                          </td>
                          <td className="px-4 py-2.5">
                            <StatusBadge status={ex.status} domain="execution" />
                          </td>
                          <td className="px-4 py-2.5">
                            <RiskBadge riskClass={ex.risk_class} />
                          </td>
                          <td className="px-4 py-2.5 font-mono text-slate-300">
                            {formatDurationBetween(
                              ex.started_at,
                              ex.finished_at,
                            )}
                          </td>
                          <td className="px-4 py-2.5 text-right">
                            <Link
                              href={`/executions/${encodeURIComponent(ex.id)}`}
                              className="text-cyan-300 hover:underline font-medium"
                            >
                              Inspect
                            </Link>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}

          <section
            aria-label="Event Timeline"
            className="rounded-2xl border border-slate-800 bg-slate-900/60 p-6 space-y-4"
          >
            <h2 className="text-base font-semibold text-white">
              Event Timeline
            </h2>
            <TaskTimeline events={mergedEvents} />
          </section>
        </div>
      )}
    </div>
  );
}
