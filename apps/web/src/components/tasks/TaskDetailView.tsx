"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  AgentItem,
  ApprovalItem,
  ExecutionSummary,
  TaskContextResponse,
  TaskDetailResponse,
  TaskEventItem,
  ToolDefinitionItem,
} from "@atlas/shared-types";
import { AtlasApiError } from "@/lib/api-client";
import { useAuth } from "@/lib/auth-context";
import {
  formatDateTime,
  formatDurationBetween,
} from "@/lib/format";
import { buildMissionDag } from "@/lib/mission-dag";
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
import { FailureRecoveryCard } from "./FailureRecoveryCard";
import { InlineApprovalGate } from "./InlineApprovalGate";
import { IntentBriefCard } from "./IntentBriefCard";
import { MissionLifecycleStepper } from "./MissionLifecycleStepper";
import { PlanPreview } from "./PlanPreview";
import { RetrievedContextPanel } from "./RetrievedContextPanel";
import { TaskControls } from "./TaskControls";
import { TaskTimeline } from "./TaskTimeline";

interface TaskDetailBundle {
  detail: TaskDetailResponse;
  events: TaskEventItem[];
  executions: ExecutionSummary[];
  pendingApprovals: ApprovalItem[];
  agents: AgentItem[];
  tools: ToolDefinitionItem[];
  taskContext: TaskContextResponse | null;
  contextNotice: string | null;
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

export function TaskDetailView({
  taskId,
  initialStepKey = null,
}: {
  taskId: string;
  initialStepKey?: string | null;
}) {
  const { api, user, profile, authedRequest } = useAuth();
  const permissions = profile?.permissions;

  const canReadExecutions = hasPermission(permissions, "executions:read:own");
  const canReadApprovals = hasPermission(permissions, "approvals:read:own");
  const canReadAgents = hasPermission(permissions, "agents:read");
  const canReadTools = hasPermission(permissions, "tools:read");
  const canReadMemories = hasPermission(permissions, "memories:read:own");
  const canWriteMemories = hasPermission(permissions, "memories:write:own");

  const canDecideInline =
    typeof api?.approveAction === "function" &&
    typeof api?.rejectAction === "function" &&
    typeof api?.cancelApproval === "function";

  const [streamEvents, setStreamEvents] = useState<TaskEventItem[]>([]);
  const [selectedPlanId, setSelectedPlanId] = useState<string | null>(null);
  const [selectedStepKey, setSelectedStepKey] = useState<string | null>(
    initialStepKey ?? null,
  );
  const [showTechnicalIds, setShowTechnicalIds] = useState(false);

  useEffect(() => {
    setStreamEvents([]);
    setSelectedPlanId(null);
    setSelectedStepKey(initialStepKey ?? null);
  }, [taskId, initialStepKey]);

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

        let taskContext: TaskContextResponse | null = null;
        let contextNotice: string | null = null;
        if (
          canReadMemories &&
          user?.id &&
          detail.task.user_id === user.id &&
          typeof api?.getTaskContext === "function"
        ) {
          try {
            taskContext = await api.getTaskContext(token, taskId);
          } catch (err) {
            if (err instanceof AtlasApiError && err.status === 401) throw err;
            contextNotice =
              "Retrieved memory context could not be loaded for this mission.";
          }
        }

        return {
          detail,
          events,
          executions,
          pendingApprovals,
          agents,
          tools,
          taskContext,
          contextNotice,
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
        canReadMemories,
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

  const isHistoricalPlan = Boolean(
    activePlan && task && activePlan.id !== task.current_plan_id,
  );

  const stepsForSelectedPlan = useMemo(() => {
    if (!activePlan || !data || isHistoricalPlan) return [];
    return data.detail.steps;
  }, [activePlan, data, isHistoricalPlan]);

  // Live DAG model for accurate progress stepper & failure diagnosis (current plan only).
  const currentDag = useMemo(() => {
    if (!data || !task) return null;
    const currentPlan =
      plans.find((p) => p.id === task.current_plan_id) ??
      plans[plans.length - 1] ??
      null;
    if (!currentPlan || data.detail.steps.length === 0) return null;
    return buildMissionDag(data.detail.steps, currentPlan.graph_json, {
      isHistorical: false,
    });
  }, [data, plans, task]);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          href="/tasks"
          className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--atlas-text-secondary)] transition hover:border-[var(--atlas-border-strong)] hover:text-[var(--atlas-text-primary)]"
        >
          &larr; Back to Missions
        </Link>

        <div className="flex flex-wrap items-center gap-3 text-xs text-[var(--atlas-text-secondary)]">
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
                className="rounded-lg border border-[var(--atlas-accent-primary)]/45 bg-[var(--atlas-accent-primary-soft)] px-2.5 py-1 text-xs font-medium text-[var(--atlas-accent-primary)] transition hover:brightness-110"
              >
                Reconnect
              </button>
            )}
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
        </div>
      </div>

      {authError && (
        <div
          role="alert"
          className="rounded-xl border border-[var(--atlas-status-danger)]/45 bg-[var(--atlas-status-danger-soft)] px-4 py-3 text-xs text-[var(--atlas-status-danger)]"
        >
          Live stream authentication failed: {authError}
        </div>
      )}

      {isLoading && <LoadingState label="Loading task details..." rows={4} />}

      {isUnavailable && (
        <div
          role="alert"
          className="space-y-3 rounded-2xl border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] p-8"
        >
          <h2 className="text-lg font-semibold text-[var(--atlas-text-primary)]">
            Task Not Available
          </h2>
          <p className="text-sm text-[var(--atlas-text-secondary)]">
            This task could not be found or you do not have access to view it.
          </p>
          <Link
            href="/tasks"
            className="inline-block text-sm font-medium text-[var(--atlas-accent-primary)] hover:underline"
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
        <div className="space-y-5">
          {data.secondaryNotice && (
            <div
              role="status"
              className="rounded-xl border border-[var(--atlas-status-warn)]/45 bg-[var(--atlas-status-warn-soft)] px-4 py-2.5 text-xs text-[var(--atlas-status-warn)]"
            >
              {data.secondaryNotice}
            </div>
          )}

          {/* 1. Mission Lifecycle Stepper */}
          <MissionLifecycleStepper
            status={task.status}
            progress={currentDag?.progress ?? null}
          />

          {/* 2. Inline Approval Gate (wraps authoritative DecisionPanel) */}
          <InlineApprovalGate
            approvals={data.pendingApprovals}
            currentUserId={user?.id}
            permissions={permissions}
            canDecideInline={canDecideInline}
            onApprove={(approvalId, payload) =>
              authedRequest((token) =>
                api.approveAction(token, approvalId, payload),
              )
            }
            onReject={(approvalId, payload) =>
              authedRequest((token) =>
                api.rejectAction(token, approvalId, payload),
              )
            }
            onCancel={(approvalId, payload) =>
              authedRequest((token) =>
                api.cancelApproval(token, approvalId, payload),
              )
            }
            onRefresh={() => refetch()}
          />

          {/* 3. Failure Diagnosis & Recovery Guidance */}
          <FailureRecoveryCard
            task={task}
            dag={currentDag}
            activePlan={activePlan}
            currentUserId={user?.id}
            permissions={permissions}
            onSelectStep={(key) => {
              if (task.current_plan_id) setSelectedPlanId(task.current_plan_id);
              setSelectedStepKey(key);
            }}
          />

          {/* 4. Mission Overview Card */}
          <section
            aria-label="Task Overview"
            className="space-y-4 rounded-2xl border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] p-5 sm:p-6"
          >
            <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[var(--atlas-border-subtle)] pb-4">
              <div className="space-y-2">
                <h2 className="text-xl font-semibold tracking-tight text-[var(--atlas-text-primary)]">
                  {task.title}
                </h2>
                <div className="flex flex-wrap items-center gap-2">
                  <StatusBadge status={task.status} domain="task" />
                  <span className="rounded border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-elevated)] px-2 py-0.5 font-mono text-[11px] capitalize text-[var(--atlas-text-secondary)]">
                    {task.autonomy_level}
                  </span>
                  <span className="rounded border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-elevated)] px-2 py-0.5 font-mono text-[11px] text-[var(--atlas-text-secondary)]">
                    {task.data_classification}
                  </span>
                  <span className="rounded border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] px-2 py-0.5 font-mono text-[11px] text-[var(--atlas-text-muted)]">
                    Priority {task.priority}
                  </span>
                </div>
              </div>

              <div className="space-y-1 text-xs text-[var(--atlas-text-secondary)] sm:text-right">
                <div>
                  <span className="text-[var(--atlas-text-muted)]">Created:</span>{" "}
                  <span className="font-mono text-[11px] text-[var(--atlas-text-primary)]">
                    {formatDateTime(task.created_at)}
                  </span>
                </div>
                <div>
                  <span className="text-[var(--atlas-text-muted)]">Duration:</span>{" "}
                  <span className="font-mono text-[11px] tabular-nums text-[var(--atlas-text-primary)]">
                    {formatDurationBetween(task.started_at, task.finished_at)}
                  </span>
                </div>
              </div>
            </div>

            <div className="space-y-1">
              <h3 className="font-mono text-[10px] font-semibold uppercase tracking-wider text-[var(--atlas-text-muted)]">
                Objective
              </h3>
              <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-[var(--atlas-text-primary)]">
                {task.objective}
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--atlas-border-subtle)] pt-3 text-xs">
              <div className="flex flex-wrap items-center gap-4 text-[var(--atlas-text-secondary)]">
                <span>
                  <span className="text-[var(--atlas-text-muted)]">Started:</span>{" "}
                  <span className="font-mono text-[11px]">
                    {formatDateTime(task.started_at)}
                  </span>
                </span>
                <span>
                  <span className="text-[var(--atlas-text-muted)]">Finished:</span>{" "}
                  <span className="font-mono text-[11px]">
                    {formatDateTime(task.finished_at)}
                  </span>
                </span>
              </div>
              <button
                type="button"
                aria-expanded={showTechnicalIds}
                onClick={() => setShowTechnicalIds((prev) => !prev)}
                className="font-mono text-[11px] text-[var(--atlas-text-muted)] transition hover:text-[var(--atlas-text-primary)]"
              >
                {showTechnicalIds ? "Hide technical IDs" : "Technical IDs"}
              </button>
            </div>

            {showTechnicalIds && (
              <dl className="grid grid-cols-1 gap-3 rounded-lg border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/60 p-3 text-xs sm:grid-cols-2">
                <div>
                  <dt className="font-mono text-[10px] uppercase tracking-wider text-[var(--atlas-text-muted)]">
                    Task ID
                  </dt>
                  <dd className="mt-0.5 break-all font-mono text-[var(--atlas-text-primary)]">
                    {task.id}
                  </dd>
                </div>
                <div>
                  <dt className="font-mono text-[10px] uppercase tracking-wider text-[var(--atlas-text-muted)]">
                    Owner ID
                  </dt>
                  <dd className="mt-0.5 break-all font-mono text-[var(--atlas-text-primary)]">
                    {task.user_id}
                  </dd>
                </div>
              </dl>
            )}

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

          {/* 5. Structured Intelligence Brief (from task.intent_json) */}
          <IntentBriefCard intent={task.intent_json} />

          {/* 5b. Retrieved Context Provenance (collapsed by default) */}
          {isOwner && canReadMemories && (
            <RetrievedContextPanel
              taskId={task.id}
              taskStatus={task.status}
              context={data.taskContext}
              canExtractMemories={canWriteMemories}
              loadNotice={data.contextNotice}
            />
          )}

          {/* 6. Lifecycle & Execution Authorization Controls */}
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

          {/* 7. Plan Revision Switcher & Interactive Mission DAG */}
          {plans.length > 0 && activePlan && (
            <div className="space-y-3">
              {plans.length > 1 && (
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--atlas-text-muted)]">
                    Plan Revision:
                  </span>
                  {plans.map((p) => {
                    const isCurrent = p.id === task.current_plan_id;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => {
                          setSelectedPlanId(p.id);
                          setSelectedStepKey(null);
                        }}
                        className={`rounded-full border px-3 py-1 font-mono text-[11px] transition ${
                          activePlan.id === p.id
                            ? "border-[var(--atlas-accent-primary)]/50 bg-[var(--atlas-accent-primary-soft)] text-[var(--atlas-accent-primary)]"
                            : "border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] text-[var(--atlas-text-secondary)] hover:border-[var(--atlas-border-strong)]"
                        }`}
                      >
                        v{p.revision} ({isCurrent ? p.status : "archived"})
                      </button>
                    );
                  })}
                </div>
              )}
              <PlanPreview
                plan={activePlan}
                steps={stepsForSelectedPlan}
                isHistorical={isHistoricalPlan}
                selectedStepKey={selectedStepKey}
                onSelectStep={setSelectedStepKey}
                agentsByVersionId={agentsByVersionId}
                toolsByName={toolsByName}
              />
            </div>
          )}

          {/* 8. Execution History */}
          {canReadExecutions && (
            <section
              aria-label="Execution History"
              className="space-y-4 rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-5 sm:p-6"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-base font-semibold text-[var(--atlas-text-primary)]">
                  Execution History
                </h2>
                <Link
                  href={`/executions?task_id=${encodeURIComponent(task.id)}`}
                  className="text-xs font-medium text-[var(--atlas-accent-primary)] hover:underline"
                >
                  Open in Execution Explorer
                </Link>
              </div>
              {data.executions.length === 0 ? (
                <p className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/50 px-4 py-3 text-xs text-[var(--atlas-text-muted)]">
                  No execution attempts recorded for this task yet.
                </p>
              ) : (
                <div className="overflow-x-auto rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/55">
                  <table className="min-w-full divide-y divide-[var(--atlas-border-subtle)] text-left text-xs">
                    <thead className="bg-[var(--atlas-bg-elevated)]/60 font-mono text-[10px] uppercase tracking-wider text-[var(--atlas-text-muted)]">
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
                    <tbody className="divide-y divide-[var(--atlas-border-subtle)]">
                      {data.executions.map((ex) => (
                        <tr
                          key={ex.id}
                          className="transition hover:bg-[var(--atlas-bg-elevated)]/50"
                        >
                          <td className="px-4 py-2.5 font-mono text-[var(--atlas-text-primary)]">
                            {ex.tool_name} v{ex.tool_version} (#{ex.attempt})
                          </td>
                          <td className="px-4 py-2.5">
                            <StatusBadge status={ex.status} domain="execution" />
                          </td>
                          <td className="px-4 py-2.5">
                            <RiskBadge riskClass={ex.risk_class} />
                          </td>
                          <td className="px-4 py-2.5 font-mono tabular-nums text-[var(--atlas-text-secondary)]">
                            {formatDurationBetween(
                              ex.started_at,
                              ex.finished_at,
                            )}
                          </td>
                          <td className="px-4 py-2.5 text-right">
                            <Link
                              href={`/executions/${encodeURIComponent(ex.id)}`}
                              className="font-medium text-[var(--atlas-accent-primary)] hover:underline"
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

          {/* 9. Narrative Event Timeline */}
          <section
            aria-label="Event Timeline"
            className="space-y-4 rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-5 sm:p-6"
          >
            <h2 className="text-base font-semibold text-[var(--atlas-text-primary)]">
              Event Timeline
            </h2>
            <TaskTimeline events={mergedEvents} />
          </section>
        </div>
      )}
    </div>
  );
}
