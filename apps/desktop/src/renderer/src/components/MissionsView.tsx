import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import type {
  AgentItem,
  AutonomyLevel,
  TaskDetailResponse,
  TaskEventItem,
  TaskSummary,
} from "@atlas/shared-types";
import {
  formatDesktopDate,
  isTimeoutError,
  type DesktopApiClient,
} from "../lib/desktop-api";

const STATUS_FILTERS = [
  "all",
  "running",
  "awaiting_approval",
  "ready",
  "completed",
  "failed",
] as const;

export interface MissionsViewProps {
  api: DesktopApiClient;
  userId: string;
  agents: AgentItem[];
  onSummaryDirty?: () => void;
  initialTasks?: TaskSummary[];
  initialDetail?: TaskDetailResponse | null;
  initialError?: string | null;
}

export function MissionsView({
  api,
  userId,
  agents,
  onSummaryDirty,
  initialTasks,
  initialDetail = null,
  initialError = null,
}: MissionsViewProps) {
  const [tasks, setTasks] = useState<TaskSummary[]>(initialTasks ?? []);
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [isLoading, setIsLoading] = useState<boolean>(initialTasks === undefined);
  const [error, setError] = useState<string | null>(initialError);

  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(
    initialTasks?.[0]?.id ?? null,
  );
  const [detail, setDetail] = useState<TaskDetailResponse | null>(initialDetail);
  const [events, setEvents] = useState<TaskEventItem[]>([]);
  const [detailLoading, setDetailLoading] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const [objective, setObjective] = useState("");
  const [autonomy, setAutonomy] = useState<AutonomyLevel>("assisted");
  const [isCreating, setIsCreating] = useState(false);

  const agentByVersionId = useMemo(() => {
    const map = new Map<string, string>();
    for (const agent of agents) {
      for (const v of agent.versions ?? []) {
        map.set(v.id, agent.name);
      }
      if (agent.latest_version) {
        map.set(agent.latest_version.id, agent.name);
      }
    }
    return map;
  }, [agents]);

  const loadTasks = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const res = await api.fetchTasks(userId, statusFilter);
      setTasks(res.items);
      if (res.items.length > 0 && !res.items.some((t) => t.id === selectedTaskId)) {
        setSelectedTaskId(res.items[0].id);
      } else if (res.items.length === 0) {
        setSelectedTaskId(null);
        setDetail(null);
        setEvents([]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load missions.");
    } finally {
      setIsLoading(false);
    }
  }, [api, selectedTaskId, statusFilter, userId]);

  const loadTaskDetail = useCallback(
    async (taskId: string) => {
      setDetailLoading(true);
      try {
        const [d, ev] = await Promise.all([
          api.fetchTaskDetail(taskId),
          api.fetchTaskEvents(taskId),
        ]);
        setDetail(d);
        setEvents(ev.items);
      } catch (err) {
        setError(
          err instanceof Error ? err.message : "Failed to load mission detail.",
        );
      } finally {
        setDetailLoading(false);
      }
    },
    [api],
  );

  useEffect(() => {
    if (initialTasks !== undefined && statusFilter === "all") return;
    void loadTasks();
  }, [initialTasks, loadTasks, statusFilter]);

  useEffect(() => {
    if (!selectedTaskId) return;
    void loadTaskDetail(selectedTaskId);
  }, [loadTaskDetail, selectedTaskId]);

  const handleCreateMission = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = objective.trim();
    if (!trimmed || isCreating) return;
    setIsCreating(true);
    setError(null);
    setNotice(null);
    try {
      const created = await api.createTask({
        objective: trimmed,
        autonomy_level: autonomy,
        idempotency_key: `desktop-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      });
      setObjective("");
      try {
        const planned = await api.planTaskWithRecovery(created.id);
        setDetail(planned);
        setNotice(
          `Mission created and status is '${planned.task.status}'. Review steps before execution.`,
        );
      } catch (planErr) {
        setNotice(
          isTimeoutError(planErr)
            ? "Mission created; planning exceeded 10s IPC window. Check mission status shortly."
            : `Mission created, but planning failed: ${planErr instanceof Error ? planErr.message : "unknown error"}`,
        );
      }
      setSelectedTaskId(created.id);
      await loadTasks();
      onSummaryDirty?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create mission.");
    } finally {
      setIsCreating(false);
    }
  };

  const handleAction = async (kind: "plan" | "execute" | "cancel" | "retry") => {
    if (!detail || actionBusy) return;
    setActionBusy(true);
    setError(null);
    setNotice(null);
    try {
      if (kind === "plan") {
        try {
          const planned = await api.planTaskWithRecovery(detail.task.id);
          setDetail(planned);
          setNotice(
            `Plan ready — status is '${planned.task.status}'. Review steps before execution.`,
          );
        } catch (planErr) {
          if (isTimeoutError(planErr)) {
            setNotice(
              "Planning exceeded 10s IPC window. Check mission status shortly.",
            );
          } else {
            throw planErr;
          }
        }
      } else if (kind === "execute") {
        await api.executeTask(detail.task.id);
        setNotice("Execution requested.");
      } else if (kind === "cancel") {
        await api.cancelTask(detail.task.id, "Cancelled from ATLAS Desktop");
        setNotice("Mission cancelled.");
      } else {
        await api.retryTask(detail.task.id, false);
        setNotice("Mission retry initiated.");
      }
      await loadTaskDetail(detail.task.id);
      await loadTasks();
      onSummaryDirty?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to ${kind} mission.`);
    } finally {
      setActionBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <form
        onSubmit={(e) => void handleCreateMission(e)}
        className="atlas-surface rounded-2xl p-4 space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-[var(--atlas-text-primary)]">
            Launch Mission
          </h2>
          <select
            aria-label="Autonomy level"
            value={autonomy}
            onChange={(e) => setAutonomy(e.target.value as AutonomyLevel)}
            className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-2.5 py-1 text-xs text-[var(--atlas-text-primary)]"
          >
            <option value="assisted">Assisted</option>
            <option value="supervised">Supervised</option>
            <option value="autonomous">Autonomous</option>
          </select>
        </div>
        <div className="flex flex-wrap gap-2">
          <input
            type="text"
            value={objective}
            onChange={(e) => setObjective(e.target.value)}
            placeholder="Describe a mission goal for ATLAS to plan..."
            aria-label="Mission objective"
            className="min-w-[220px] flex-1 rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-2 text-xs text-[var(--atlas-text-primary)] placeholder:text-[var(--atlas-text-muted)] focus:border-[var(--atlas-accent-primary)] focus:outline-none"
          />
          <button
            type="submit"
            disabled={isCreating || !objective.trim()}
            className="rounded-lg bg-[var(--atlas-accent-primary)] px-4 py-2 text-xs font-semibold text-slate-950 transition hover:brightness-110 disabled:opacity-50"
          >
            {isCreating ? "Planning..." : "Create & Plan"}
          </button>
        </div>
      </form>

      {notice && (
        <p
          role="status"
          className="rounded-xl border px-3 py-2 text-xs"
          style={{
            borderColor: "rgba(34, 211, 238, 0.4)",
            backgroundColor: "var(--atlas-accent-primary-soft)",
            color: "var(--atlas-accent-primary)",
          }}
        >
          {notice}
        </p>
      )}
      {error && (
        <p
          role="alert"
          className="rounded-xl border px-3 py-2 text-xs"
          style={{
            borderColor: "rgba(248, 113, 113, 0.4)",
            backgroundColor: "var(--atlas-status-danger-soft)",
            color: "var(--atlas-status-danger)",
          }}
        >
          {error}
        </p>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div role="group" aria-label="Filter missions by status" className="flex flex-wrap gap-1.5">
          {STATUS_FILTERS.map((s) => {
            const active = statusFilter === s;
            return (
              <button
                key={s}
                type="button"
                aria-pressed={active}
                onClick={() => setStatusFilter(s)}
                className={`rounded-full border px-2.5 py-1 text-[11px] font-medium capitalize ${
                  active
                    ? "border-[var(--atlas-accent-primary)]/45 bg-[var(--atlas-accent-primary-soft)] text-[var(--atlas-accent-primary)]"
                    : "border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] text-[var(--atlas-text-secondary)]"
                }`}
              >
                {s.replace(/_/g, " ")}
              </button>
            );
          })}
        </div>
        <button
          type="button"
          onClick={() => void loadTasks()}
          className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] px-3 py-1 text-xs text-[var(--atlas-text-primary)]"
        >
          Refresh
        </button>
      </div>

      <div className="grid gap-4 lg:grid-cols-12">
        <section
          aria-label="Missions list"
          className="atlas-surface rounded-2xl p-3 lg:col-span-5 space-y-2"
        >
          {isLoading ? (
            <p className="p-4 text-xs text-[var(--atlas-text-muted)]">
              Loading missions...
            </p>
          ) : tasks.length === 0 ? (
            <p className="p-4 text-xs text-[var(--atlas-text-muted)]">
              No missions found for this filter.
            </p>
          ) : (
            tasks.map((task) => {
              const selected = task.id === selectedTaskId;
              return (
                <button
                  key={task.id}
                  type="button"
                  onClick={() => setSelectedTaskId(task.id)}
                  className={`w-full rounded-xl border p-3 text-left transition-colors ${
                    selected
                      ? "border-[var(--atlas-accent-primary)]/45 bg-[var(--atlas-accent-primary-soft)]"
                      : "border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] hover:border-[var(--atlas-border-strong)]"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <p className="truncate text-xs font-semibold text-[var(--atlas-text-primary)]">
                      {task.title}
                    </p>
                    <span className="shrink-0 rounded-full border border-[var(--atlas-border-strong)] px-2 py-0.5 font-mono text-[10px] uppercase text-[var(--atlas-text-secondary)]">
                      {task.status.replace(/_/g, " ")}
                    </span>
                  </div>
                  <p className="mt-1 line-clamp-2 text-[11px] text-[var(--atlas-text-secondary)]">
                    {task.objective}
                  </p>
                  <p className="atlas-tabular mt-1.5 font-mono text-[10px] text-[var(--atlas-text-muted)]">
                    {task.autonomy_level} · {formatDesktopDate(task.updated_at)}
                  </p>
                </button>
              );
            })
          )}
        </section>

        <section
          aria-label="Mission details"
          className="atlas-surface rounded-2xl p-4 lg:col-span-7 space-y-4"
        >
          {detailLoading ? (
            <p className="text-xs text-[var(--atlas-text-muted)]">
              Loading mission telemetry...
            </p>
          ) : !detail ? (
            <p className="text-xs text-[var(--atlas-text-muted)]">
              Select a mission to inspect its plan steps, execution state, and events.
            </p>
          ) : (
            <>
              <div className="flex flex-wrap items-start justify-between gap-2 border-b border-[var(--atlas-border-subtle)] pb-3">
                <div className="min-w-0">
                  <h3 className="text-sm font-semibold text-[var(--atlas-text-primary)]">
                    {detail.task.title}
                  </h3>
                  <p className="mt-1 text-xs text-[var(--atlas-text-secondary)]">
                    {detail.task.objective}
                  </p>
                </div>
                <span className="shrink-0 rounded-full border border-[var(--atlas-accent-primary)]/40 bg-[var(--atlas-accent-primary-soft)] px-2.5 py-0.5 font-mono text-[10px] font-semibold uppercase text-[var(--atlas-accent-primary)]">
                  {detail.task.status.replace(/_/g, " ")}
                </span>
              </div>

              <div className="flex flex-wrap gap-2">
                {detail.task.status === "created" && (
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() => void handleAction("plan")}
                    className="rounded-lg bg-[var(--atlas-accent-primary)] px-3 py-1.5 text-xs font-semibold text-slate-950 disabled:opacity-50"
                  >
                    Plan Mission
                  </button>
                )}
                {detail.task.status === "ready" && (
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() => void handleAction("execute")}
                    className="rounded-lg bg-[var(--atlas-accent-primary)] px-3 py-1.5 text-xs font-semibold text-slate-950 disabled:opacity-50"
                  >
                    Execute Mission
                  </button>
                )}
                {(detail.task.status === "failed" ||
                  detail.task.status === "expired") && (
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() => void handleAction("retry")}
                    className="rounded-lg border border-[var(--atlas-accent-primary)]/45 bg-[var(--atlas-accent-primary-soft)] px-3 py-1.5 text-xs font-semibold text-[var(--atlas-accent-primary)] disabled:opacity-50"
                  >
                    Retry
                  </button>
                )}
                {!["completed", "cancelled", "expired"].includes(
                  detail.task.status,
                ) && (
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() => void handleAction("cancel")}
                    className="rounded-lg border px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
                    style={{
                      borderColor: "rgba(248, 113, 113, 0.4)",
                      color: "var(--atlas-status-danger)",
                    }}
                  >
                    Cancel
                  </button>
                )}
              </div>

              <div className="space-y-2">
                <h4 className="font-mono text-[10px] font-semibold uppercase tracking-wider text-[var(--atlas-text-muted)]">
                  Execution Steps ({detail.steps.length})
                </h4>
                {detail.steps.length === 0 ? (
                  <p className="text-xs text-[var(--atlas-text-muted)]">
                    No plan steps generated yet.
                  </p>
                ) : (
                  <ul className="space-y-1.5">
                    {detail.steps.map((step) => (
                      <li
                        key={step.id}
                        className="flex items-center justify-between gap-2 rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] px-3 py-2 text-xs"
                      >
                        <div className="min-w-0">
                          <p className="truncate font-medium text-[var(--atlas-text-primary)]">
                            {step.step_order}. {step.title}
                          </p>
                          <p className="truncate font-mono text-[10px] text-[var(--atlas-text-muted)]">
                            {step.tool_name} ·{" "}
                            {agentByVersionId.get(step.agent_version_id) ?? "Agent"}
                          </p>
                        </div>
                        <span className="shrink-0 rounded-full border border-[var(--atlas-border-strong)] px-2 py-0.5 font-mono text-[10px] uppercase text-[var(--atlas-text-secondary)]">
                          {step.status}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="space-y-2">
                <h4 className="font-mono text-[10px] font-semibold uppercase tracking-wider text-[var(--atlas-text-muted)]">
                  Recent Events ({events.length})
                </h4>
                {events.length === 0 ? (
                  <p className="text-xs text-[var(--atlas-text-muted)]">
                    No execution events recorded.
                  </p>
                ) : (
                  <ul className="max-h-48 space-y-1 overflow-y-auto pr-1 text-[11px]">
                    {events.map((ev) => (
                      <li
                        key={ev.id}
                        className="flex items-center justify-between gap-2 rounded-lg border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] px-2.5 py-1.5"
                      >
                        <span className="truncate font-mono text-[var(--atlas-text-secondary)]">
                          #{ev.sequence} {ev.event_type}
                        </span>
                        <span className="atlas-tabular shrink-0 font-mono text-[10px] text-[var(--atlas-text-muted)]">
                          {formatDesktopDate(ev.created_at)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
