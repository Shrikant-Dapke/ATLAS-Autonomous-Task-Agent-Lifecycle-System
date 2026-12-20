"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { FormEvent, useEffect, useId, useMemo, useRef, useState } from "react";
import type {
  AgentItem,
  AutonomyLevel,
  DataClassification,
  DeviceItem,
  TaskDetailResponse,
  ToolDefinitionItem,
  WorkspaceItem,
} from "@atlas/shared-types";
import { AtlasApiError } from "@/lib/api-client";
import { useAuth } from "@/lib/auth-context";
import { hasPermission } from "@/lib/validation";
import { PlanPreview } from "./PlanPreview";

const MAX_ALLOWED_AGENTS = 20;
const PLAN_POLL_INTERVAL_MS = 3000;
const PLAN_POLL_MAX_ATTEMPTS = 20;

function createIdempotencyKey(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return `task-${Date.now()}-${Math.random().toString(16).slice(2, 14)}`;
}

export function TaskBuilderForm({
  planPollIntervalMs = PLAN_POLL_INTERVAL_MS,
}: {
  planPollIntervalMs?: number;
} = {}) {
  const router = useRouter();
  const { api, accessToken, profile, authedRequest } = useAuth();

  const objectiveId = useId();
  const titleId = useId();
  const priorityId = useId();
  const autonomyId = useId();
  const classificationId = useId();
  const localOnlyId = useId();
  const deviceIdInput = useId();
  const workspaceIdInput = useId();
  const maxRetriesId = useId();
  const maxReplansId = useId();

  const permissions = profile?.permissions;
  const canReadAgents = hasPermission(permissions, "agents:read");
  const canReadTools = hasPermission(permissions, "tools:read");
  const canReadDevices = hasPermission(permissions, "devices:manage:own");
  const canReadWorkspaces = hasPermission(permissions, "workspaces:manage:own");
  const canExecute = hasPermission(permissions, "tools:execute");

  // Catalog state (best-effort)
  const [agents, setAgents] = useState<AgentItem[]>([]);
  const [tools, setTools] = useState<ToolDefinitionItem[]>([]);
  const [devices, setDevices] = useState<DeviceItem[]>([]);
  const [workspaces, setWorkspaces] = useState<WorkspaceItem[]>([]);

  // Form state
  const [objective, setObjective] = useState("");
  const [title, setTitle] = useState("");
  const [priority, setPriority] = useState(0);
  const [autonomyLevel, setAutonomyLevel] =
    useState<AutonomyLevel>("assisted");
  const [dataClassification, setDataClassification] =
    useState<DataClassification>("internal");
  const [localOnly, setLocalOnly] = useState(false);
  const [selectedDeviceId, setSelectedDeviceId] = useState("");
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState("");
  const [maxRetries, setMaxRetries] = useState<string>("");
  const [maxReplans, setMaxReplans] = useState<string>("");
  const [allowedAgentIds, setAllowedAgentIds] = useState<string[]>([]);

  // Idempotency & lifecycle state
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() =>
    createIdempotencyKey(),
  );
  const submittedWithKeyRef = useRef<string | null>(null);
  const submittingRef = useRef(false);
  const mountedRef = useRef(true);
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [phase, setPhase] = useState<
    "configure" | "creating" | "planning" | "polling_plan" | "preview" | "executing"
  >("configure");
  const [validationError, setValidationError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<{
    title: string;
    message: string;
    code?: string;
    requestId?: string;
  } | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [createdTaskId, setCreatedTaskId] = useState<string | null>(null);
  const [planDetail, setPlanDetail] = useState<TaskDetailResponse | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (pollTimerRef.current !== null) {
        clearTimeout(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!accessToken) return;
    let active = true;

    const loadCatalogs = async () => {
      const jobs: Promise<void>[] = [];
      if (canReadAgents) {
        jobs.push(
          authedRequest((token) => api.listAgents(token))
            .then((res) => {
              if (active) {
                setAgents(res.filter((ag) => ag.status === "active"));
              }
            })
            .catch(() => {}),
        );
      }
      if (canReadTools) {
        jobs.push(
          authedRequest((token) => api.listTools(token, { enabled_only: true }))
            .then((res) => {
              if (active) setTools(res.items);
            })
            .catch(() => {}),
        );
      }
      if (canReadDevices) {
        jobs.push(
          authedRequest((token) => api.listDevices(token))
            .then((res) => {
              if (active) {
                setDevices(res.filter((d) => d.status !== "revoked"));
              }
            })
            .catch(() => {}),
        );
      }
      if (canReadWorkspaces) {
        jobs.push(
          authedRequest((token) => api.listWorkspaces(token))
            .then((res) => {
              if (active) setWorkspaces(res.filter((w) => w.is_active));
            })
            .catch(() => {}),
        );
      }
      await Promise.allSettled(jobs);
    };

    void loadCatalogs();
    return () => {
      active = false;
    };
  }, [
    accessToken,
    api,
    authedRequest,
    canReadAgents,
    canReadDevices,
    canReadTools,
    canReadWorkspaces,
  ]);

  const markFieldEdited = () => {
    if (validationError) setValidationError(null);
    if (
      submittedWithKeyRef.current !== null &&
      submittedWithKeyRef.current === idempotencyKey
    ) {
      // T5/F18: Rotate idempotency key after any edit following a prior attempt.
      submittedWithKeyRef.current = null;
      setIdempotencyKey(createIdempotencyKey());
      setCreatedTaskId(null);
      setPlanDetail(null);
      if (phase === "preview") setPhase("configure");
    }
  };

  const agentsByVersionId = useMemo(() => {
    const map = new Map<string, { agent: AgentItem; version: number }>();
    for (const agent of agents) {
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
  }, [agents]);

  const toolsByName = useMemo(() => {
    const map = new Map<string, ToolDefinitionItem>();
    for (const tool of tools) {
      if (!map.has(tool.name)) {
        map.set(tool.name, tool);
      }
    }
    return map;
  }, [tools]);

  const filteredWorkspaces = useMemo(() => {
    if (!selectedDeviceId) return workspaces;
    return workspaces.filter((ws) => ws.device_id === selectedDeviceId);
  }, [selectedDeviceId, workspaces]);

  const handleToggleAgent = (agentId: string) => {
    markFieldEdited();
    setAllowedAgentIds((prev) => {
      if (prev.includes(agentId)) {
        return prev.filter((id) => id !== agentId);
      }
      if (prev.length >= MAX_ALLOWED_AGENTS) {
        return prev;
      }
      return [...prev, agentId];
    });
  };

  const handleClassificationChange = (next: DataClassification) => {
    markFieldEdited();
    setDataClassification(next);
    if (next === "local_private") {
      setLocalOnly(true);
    }
  };

  const handleWorkspaceChange = (nextWsId: string) => {
    markFieldEdited();
    setSelectedWorkspaceId(nextWsId);
    if (nextWsId) {
      const ws = workspaces.find((w) => w.id === nextWsId);
      if (ws && ws.device_id !== selectedDeviceId) {
        setSelectedDeviceId(ws.device_id);
      }
    }
  };

  const handleDeviceChange = (nextDevId: string) => {
    markFieldEdited();
    setSelectedDeviceId(nextDevId);
    if (selectedWorkspaceId) {
      const ws = workspaces.find((w) => w.id === selectedWorkspaceId);
      if (ws && nextDevId && ws.device_id !== nextDevId) {
        setSelectedWorkspaceId("");
      }
    }
  };

  const pollPersistedPlan = (taskId: string, attempt: number) => {
    if (!mountedRef.current) return;
    if (attempt >= PLAN_POLL_MAX_ATTEMPTS) {
      setPhase("preview");
      setStatusNotice(
        "Planning is still taking longer than expected. Open Task Detail to monitor live progress.",
      );
      return;
    }

    pollTimerRef.current = setTimeout(async () => {
      pollTimerRef.current = null;
      if (!mountedRef.current) return;
      try {
        const detail = await authedRequest((token) =>
          api.getTaskDetail(token, taskId),
        );
        if (!mountedRef.current) return;
        setPlanDetail(detail);
        if (
          detail.task.status === "understanding" ||
          detail.task.status === "planning"
        ) {
          pollPersistedPlan(taskId, attempt + 1);
          return;
        }
        setStatusNotice(null);
        setPhase("preview");
      } catch {
        if (!mountedRef.current) return;
        pollPersistedPlan(taskId, attempt + 1);
      }
    }, planPollIntervalMs);
  };

  const runPlan = async (taskId: string, replan: boolean) => {
    setPhase("planning");
    setSubmitError(null);
    setStatusNotice(null);
    try {
      const detail = await authedRequest((token) =>
        api.planTask(token, taskId, { replan }),
      );
      if (!mountedRef.current) return;
      setPlanDetail(detail);
      setPhase("preview");
    } catch (err) {
      if (!mountedRef.current) return;
      if (err instanceof AtlasApiError && err.status === 504) {
        setPhase("polling_plan");
        setStatusNotice(
          "Planning in progress - checking persisted status...",
        );
        pollPersistedPlan(taskId, 0);
        return;
      }
      if (err instanceof AtlasApiError) {
        setSubmitError({
          title:
            err.code === "REPLAN_BUDGET_EXCEEDED"
              ? "Replan Budget Exceeded"
              : "Planning Failed",
          message: err.message,
          code: err.code,
          requestId:
            err.requestId && err.requestId !== "unknown"
              ? err.requestId
              : undefined,
        });
      } else {
        setSubmitError({
          title: "Planning Failed",
          message:
            err instanceof Error
              ? err.message
              : "Unable to generate execution plan.",
        });
      }
      // Best-effort fetch persisted task state so user can open Task Detail.
      try {
        const persisted = await authedRequest((token) =>
          api.getTaskDetail(token, taskId),
        );
        if (mountedRef.current) setPlanDetail(persisted);
      } catch {
        // Ignore secondary fetch error.
      }
      if (mountedRef.current) {
        setPhase(planDetail ? "preview" : "configure");
      }
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submittingRef.current) return;

    const trimmedObjective = objective.trim();
    if (trimmedObjective.length < 4 || trimmedObjective.length > 4000) {
      setValidationError(
        "Objective must be between 4 and 4000 characters.",
      );
      return;
    }
    const trimmedTitle = title.trim();
    if (
      trimmedTitle.length > 0 &&
      (trimmedTitle.length < 2 || trimmedTitle.length > 200)
    ) {
      setValidationError(
        "Title must be between 2 and 200 characters when provided.",
      );
      return;
    }
    if (!Number.isInteger(priority) || priority < 0 || priority > 100) {
      setValidationError("Priority must be an integer between 0 and 100.");
      return;
    }

    let parsedMaxRetries: number | null = null;
    if (maxRetries.trim() !== "") {
      const n = Number(maxRetries);
      if (!Number.isInteger(n) || n < 0 || n > 10) {
        setValidationError("Max retries must be an integer between 0 and 10.");
        return;
      }
      parsedMaxRetries = n;
    }

    let parsedMaxReplans: number | null = null;
    if (maxReplans.trim() !== "") {
      const n = Number(maxReplans);
      if (!Number.isInteger(n) || n < 0 || n > 5) {
        setValidationError("Max replans must be an integer between 0 and 5.");
        return;
      }
      parsedMaxReplans = n;
    }

    if (allowedAgentIds.length > MAX_ALLOWED_AGENTS) {
      setValidationError(
        `Select at most ${MAX_ALLOWED_AGENTS} allowed agents.`,
      );
      return;
    }

    const executionPreferences: Record<string, unknown> = {};
    if (localOnly || dataClassification === "local_private") {
      executionPreferences.local_only = true;
    }
    if (selectedDeviceId) {
      executionPreferences.device_id = selectedDeviceId;
    }
    if (selectedWorkspaceId) {
      executionPreferences.workspace_id = selectedWorkspaceId;
    }
    if (allowedAgentIds.length > 0) {
      executionPreferences.allowed_agent_ids = allowedAgentIds;
    }

    submittingRef.current = true;
    setValidationError(null);
    setSubmitError(null);
    setStatusNotice(null);
    setPhase("creating");
    submittedWithKeyRef.current = idempotencyKey;

    try {
      const task = await authedRequest((token) =>
        api.createTask(token, {
          objective: trimmedObjective,
          ...(trimmedTitle ? { title: trimmedTitle } : {}),
          priority,
          autonomy_level: autonomyLevel,
          data_classification: dataClassification,
          execution_preferences: executionPreferences,
          idempotency_key: idempotencyKey,
          ...(parsedMaxRetries !== null ? { max_retries: parsedMaxRetries } : {}),
          ...(parsedMaxReplans !== null ? { max_replans: parsedMaxReplans } : {}),
        }),
      );
      if (!mountedRef.current) return;
      setCreatedTaskId(task.id);
      await runPlan(task.id, false);
    } catch (err) {
      if (!mountedRef.current) return;
      if (err instanceof AtlasApiError) {
        setSubmitError({
          title:
            err.status === 409
              ? "Task Creation Conflict"
              : "Unable to Create Task",
          message: err.message,
          code: err.code,
          requestId:
            err.requestId && err.requestId !== "unknown"
              ? err.requestId
              : undefined,
        });
      } else {
        setSubmitError({
          title: "Unable to Create Task",
          message:
            err instanceof Error
              ? err.message
              : "An unexpected error occurred.",
        });
      }
      setPhase("configure");
    } finally {
      submittingRef.current = false;
    }
  };

  const handleExecute = async () => {
    if (!createdTaskId || submittingRef.current) return;
    submittingRef.current = true;
    setPhase("executing");
    setSubmitError(null);
    try {
      await authedRequest((token) => api.executeTask(token, createdTaskId));
      router.push(`/tasks/${encodeURIComponent(createdTaskId)}`);
    } catch (err) {
      if (!mountedRef.current) return;
      if (err instanceof AtlasApiError) {
        setSubmitError({
          title: "Execution Failed to Start",
          message: err.message,
          code: err.code,
          requestId:
            err.requestId && err.requestId !== "unknown"
              ? err.requestId
              : undefined,
        });
      } else {
        setSubmitError({
          title: "Execution Failed to Start",
          message:
            err instanceof Error ? err.message : "Unable to start execution.",
        });
      }
      setPhase("preview");
    } finally {
      submittingRef.current = false;
    }
  };

  const isBusy =
    phase === "creating" ||
    phase === "planning" ||
    phase === "polling_plan" ||
    phase === "executing";
  const latestPlan =
    planDetail && planDetail.plans.length > 0
      ? planDetail.plans[planDetail.plans.length - 1]
      : null;

  return (
    <div className="space-y-6">
      <form
        onSubmit={(e) => void handleSubmit(e)}
        aria-label="Create and plan task"
        className="rounded-2xl border border-slate-800 bg-slate-900/60 p-6 space-y-5"
      >
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <label
              htmlFor={objectiveId}
              className="block text-xs font-medium text-slate-200"
            >
              Task Objective <span className="text-rose-400">*</span>
            </label>
            <span className="font-mono text-[11px] text-slate-400">
              {objective.trim().length}/4000
            </span>
          </div>
          <textarea
            id={objectiveId}
            rows={4}
            maxLength={4000}
            disabled={isBusy}
            value={objective}
            onChange={(e) => {
              markFieldEdited();
              setObjective(e.target.value);
            }}
            placeholder="Describe the goal you want ATLAS to plan and execute..."
            className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none disabled:opacity-50"
          />
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4">
          <div className="space-y-1 md:col-span-2">
            <label
              htmlFor={titleId}
              className="block text-xs font-medium text-slate-300"
            >
              Title (optional)
            </label>
            <input
              id={titleId}
              type="text"
              maxLength={200}
              disabled={isBusy}
              value={title}
              onChange={(e) => {
                markFieldEdited();
                setTitle(e.target.value);
              }}
              placeholder="Auto-derived from objective if blank"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none disabled:opacity-50"
            />
          </div>

          <div className="space-y-1">
            <label
              htmlFor={priorityId}
              className="block text-xs font-medium text-slate-300"
            >
              Priority (0-100)
            </label>
            <input
              id={priorityId}
              type="number"
              min={0}
              max={100}
              disabled={isBusy}
              value={priority}
              onChange={(e) => {
                markFieldEdited();
                setPriority(Number(e.target.value));
              }}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none disabled:opacity-50"
            />
          </div>

          <div className="space-y-1">
            <label
              htmlFor={autonomyId}
              className="block text-xs font-medium text-slate-300"
            >
              Autonomy Level
            </label>
            <select
              id={autonomyId}
              disabled={isBusy}
              value={autonomyLevel}
              onChange={(e) => {
                markFieldEdited();
                setAutonomyLevel(e.target.value as AutonomyLevel);
              }}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none disabled:opacity-50"
            >
              <option value="supervised">Supervised</option>
              <option value="assisted">Assisted</option>
              <option value="autonomous">Autonomous</option>
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4">
          <div className="space-y-1">
            <label
              htmlFor={classificationId}
              className="block text-xs font-medium text-slate-300"
            >
              Data Classification
            </label>
            <select
              id={classificationId}
              disabled={isBusy}
              value={dataClassification}
              onChange={(e) =>
                handleClassificationChange(e.target.value as DataClassification)
              }
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none disabled:opacity-50"
            >
              <option value="public">Public</option>
              <option value="internal">Internal</option>
              <option value="confidential">Confidential</option>
              <option value="local_private">Local Private</option>
            </select>
          </div>

          <div className="space-y-1">
            <label
              htmlFor={maxRetriesId}
              className="block text-xs font-medium text-slate-300"
            >
              Max Retries (0-10)
            </label>
            <input
              id={maxRetriesId}
              type="number"
              min={0}
              max={10}
              disabled={isBusy}
              value={maxRetries}
              onChange={(e) => {
                markFieldEdited();
                setMaxRetries(e.target.value);
              }}
              placeholder="Default"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none disabled:opacity-50"
            />
          </div>

          <div className="space-y-1">
            <label
              htmlFor={maxReplansId}
              className="block text-xs font-medium text-slate-300"
            >
              Max Replans (0-5)
            </label>
            <input
              id={maxReplansId}
              type="number"
              min={0}
              max={5}
              disabled={isBusy}
              value={maxReplans}
              onChange={(e) => {
                markFieldEdited();
                setMaxReplans(e.target.value);
              }}
              placeholder="Default"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none disabled:opacity-50"
            />
          </div>

          <div className="flex items-end pb-1">
            <label
              htmlFor={localOnlyId}
              className="inline-flex items-center gap-2 text-xs text-slate-200 cursor-pointer"
            >
              <input
                id={localOnlyId}
                type="checkbox"
                checked={localOnly || dataClassification === "local_private"}
                disabled={isBusy || dataClassification === "local_private"}
                onChange={(e) => {
                  markFieldEdited();
                  setLocalOnly(e.target.checked);
                }}
                className="h-4 w-4 rounded border-slate-600 bg-slate-950 text-cyan-500 focus:ring-cyan-500 disabled:opacity-60"
              />
              <span>
                Local only
                {dataClassification === "local_private" && (
                  <span className="ml-1 text-[11px] text-amber-300">
                    (locked)
                  </span>
                )}
              </span>
            </label>
          </div>
        </div>

        {(devices.length > 0 || workspaces.length > 0) && (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div className="space-y-1">
              <label
                htmlFor={deviceIdInput}
                className="block text-xs font-medium text-slate-300"
              >
                Desktop Device (optional)
              </label>
              <select
                id={deviceIdInput}
                disabled={isBusy}
                value={selectedDeviceId}
                onChange={(e) => handleDeviceChange(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none disabled:opacity-50"
              >
                <option value="">No device binding</option>
                {devices.map((dev) => (
                  <option key={dev.id} value={dev.id}>
                    {dev.name} ({dev.platform} - {dev.status})
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <label
                htmlFor={workspaceIdInput}
                className="block text-xs font-medium text-slate-300"
              >
                Workspace (optional)
              </label>
              <select
                id={workspaceIdInput}
                disabled={isBusy}
                value={selectedWorkspaceId}
                onChange={(e) => handleWorkspaceChange(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none disabled:opacity-50"
              >
                <option value="">No workspace binding</option>
                {filteredWorkspaces.map((ws) => (
                  <option key={ws.id} value={ws.id}>
                    {ws.label} ({ws.access_mode})
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}

        {agents.length > 0 && (
          <fieldset className="space-y-2">
            <legend className="text-xs font-medium text-slate-300">
              Allowed Agents (optional allow-list, max {MAX_ALLOWED_AGENTS})
            </legend>
            <p className="text-[11px] text-slate-400">
              Leave all unchecked to allow the planner to choose from all
              accessible active agents.
            </p>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {agents.map((agent) => {
                const checked = allowedAgentIds.includes(agent.id);
                const disabled =
                  isBusy ||
                  (!checked && allowedAgentIds.length >= MAX_ALLOWED_AGENTS);
                return (
                  <label
                    key={agent.id}
                    className={`flex items-start gap-2.5 rounded-xl border p-3 text-xs cursor-pointer transition-colors ${
                      checked
                        ? "border-cyan-500/50 bg-cyan-500/10 text-cyan-100"
                        : "border-slate-800 bg-slate-950/60 text-slate-300 hover:border-slate-700"
                    } ${disabled ? "opacity-60 cursor-not-allowed" : ""}`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={disabled}
                      onChange={() => handleToggleAgent(agent.id)}
                      className="mt-0.5 h-3.5 w-3.5 rounded border-slate-600 bg-slate-950 text-cyan-500"
                    />
                    <div className="min-w-0 space-y-0.5">
                      <p className="font-medium text-slate-100 truncate">
                        {agent.name}
                      </p>
                      <p className="font-mono text-[10px] text-slate-400 truncate">
                        {agent.slug}
                      </p>
                      {agent.latest_version && (
                        <p className="text-[10px] text-slate-400 truncate">
                          Tools:{" "}
                          {agent.latest_version.allowed_tools.join(", ")}
                        </p>
                      )}
                    </div>
                  </label>
                );
              })}
            </div>
          </fieldset>
        )}

        {validationError && (
          <div
            role="alert"
            className="rounded-lg border border-amber-700/70 bg-amber-950/30 px-4 py-2.5 text-xs text-amber-100"
          >
            {validationError}
          </div>
        )}

        {submitError && (
          <div
            role="alert"
            className="rounded-xl border border-rose-800/70 bg-rose-950/30 p-4 text-xs text-rose-100 space-y-1"
          >
            <p className="font-semibold text-rose-200">{submitError.title}</p>
            <p>{submitError.message}</p>
            {(submitError.code || submitError.requestId) && (
              <p className="font-mono text-[11px] text-rose-300">
                {submitError.code ? `Code: ${submitError.code}` : ""}
                {submitError.code && submitError.requestId ? " | " : ""}
                {submitError.requestId
                  ? `Request ID: ${submitError.requestId}`
                  : ""}
              </p>
            )}
          </div>
        )}

        {statusNotice && (
          <div
            role="status"
            aria-live="polite"
            className="rounded-xl border border-cyan-700/60 bg-cyan-950/30 p-4 text-xs text-cyan-100"
          >
            {statusNotice}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800 pt-4">
          <span className="font-mono text-[10px] text-slate-500">
            Idempotency Key: {idempotencyKey.slice(0, 12)}...
          </span>
          <div className="flex flex-wrap items-center gap-2.5">
            {createdTaskId && (
              <Link
                href={`/tasks/${encodeURIComponent(createdTaskId)}`}
                className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800"
              >
                Open Task Detail
              </Link>
            )}
            <button
              type="submit"
              disabled={isBusy}
              className="rounded-lg border border-cyan-500/60 bg-cyan-500/20 px-4 py-2 text-xs font-semibold text-cyan-100 hover:bg-cyan-500/30 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {phase === "creating"
                ? "Creating Task..."
                : phase === "planning" || phase === "polling_plan"
                  ? "Generating Plan..."
                  : "Create & Plan Task"}
            </button>
          </div>
        </div>
      </form>

      {planDetail && latestPlan && (
        <div className="space-y-4">
          <PlanPreview
            plan={latestPlan}
            steps={planDetail.steps}
            agentsByVersionId={agentsByVersionId}
            toolsByName={toolsByName}
          />
          <div className="flex flex-wrap items-center justify-end gap-2.5">
            <Link
              href={`/tasks/${encodeURIComponent(planDetail.task.id)}`}
              className="rounded-lg border border-slate-700 bg-slate-900 px-4 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800"
            >
              Open Task Detail
            </Link>
            {planDetail.task.replan_count < planDetail.task.max_replans &&
              (planDetail.task.status === "ready" ||
                planDetail.task.status === "failed") && (
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => void runPlan(planDetail.task.id, true)}
                  className="rounded-lg border border-amber-500/50 bg-amber-600/20 px-4 py-2 text-xs font-medium text-amber-200 hover:bg-amber-600/30 disabled:opacity-50"
                >
                  Replan
                </button>
              )}
            {canExecute &&
              planDetail.task.status === "ready" &&
              Boolean(planDetail.task.current_plan_id) && (
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => void handleExecute()}
                  className="rounded-lg border border-emerald-500/60 bg-emerald-600/90 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-emerald-500 disabled:opacity-50"
                >
                  {phase === "executing" ? "Starting..." : "Execute Task"}
                </button>
              )}
          </div>
        </div>
      )}
    </div>
  );
}
