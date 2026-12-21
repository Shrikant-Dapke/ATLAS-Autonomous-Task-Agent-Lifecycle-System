"use client";

import { FormEvent, useEffect, useId, useState } from "react";
import type { TaskSummary } from "@atlas/shared-types";
import { EXECUTION_STATUS_META } from "@/lib/status-maps";

export const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidUuid(value: string): boolean {
  return UUID_REGEX.test(value.trim());
}

export interface ExecutionFilterValues {
  status: string;
  toolName: string;
  taskId: string;
}

const STATUS_OPTIONS = Object.entries(EXECUTION_STATUS_META).map(
  ([value, meta]) => ({
    value,
    label: meta.label,
  }),
);

export function ExecutionFilters({
  values,
  onApply,
  onClear,
  recentTasks,
}: {
  values: ExecutionFilterValues;
  onApply: (next: ExecutionFilterValues) => void;
  onClear: () => void;
  recentTasks?: readonly TaskSummary[];
}) {
  const statusId = useId();
  const toolNameId = useId();
  const taskIdId = useId();
  const missionPickerId = useId();
  const taskIdErrorId = useId();

  const [status, setStatus] = useState(values.status);
  const [toolName, setToolName] = useState(values.toolName);
  const [taskId, setTaskId] = useState(values.taskId);
  const [taskIdError, setTaskIdError] = useState<string | null>(null);

  useEffect(() => {
    setStatus(values.status);
    setToolName(values.toolName);
    setTaskId(values.taskId);
    setTaskIdError(null);
  }, [values.status, values.toolName, values.taskId]);

  const hasAnyFilter = Boolean(
    values.status ||
      values.toolName ||
      values.taskId ||
      status ||
      toolName.trim() ||
      taskId.trim(),
  );

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmedTool = toolName.trim();
    const trimmedTask = taskId.trim();

    if (trimmedTask && !isValidUuid(trimmedTask)) {
      setTaskIdError("Task ID must be a valid UUID.");
      return;
    }

    setTaskIdError(null);
    onApply({
      status,
      toolName: trimmedTool,
      taskId: trimmedTask,
    });
  };

  const handleClear = () => {
    setStatus("");
    setToolName("");
    setTaskId("");
    setTaskIdError(null);
    onClear();
  };

  const selectedMissionId =
    recentTasks?.some((t) => t.id === taskId.trim()) ? taskId.trim() : "";

  return (
    <form
      onSubmit={handleSubmit}
      aria-label="Filter executions"
      className="rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-4 space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--atlas-text-muted)]">
          Server-Side Filters
        </span>
        <span className="text-[11px] text-[var(--atlas-text-muted)]">
          Backed directly by <code className="font-mono">/api/v1/executions</code>
        </span>
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
        <div className="space-y-1">
          <label
            htmlFor={statusId}
            className="block text-xs font-medium text-[var(--atlas-text-secondary)]"
          >
            Status
          </label>
          <select
            id={statusId}
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            className="w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-2 text-xs text-[var(--atlas-text-primary)] focus:border-[var(--atlas-accent-primary)] focus:outline-none"
          >
            <option value="">All statuses</option>
            {STATUS_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1">
          <label
            htmlFor={toolNameId}
            className="block text-xs font-medium text-[var(--atlas-text-secondary)]"
          >
            Tool Name
          </label>
          <input
            id={toolNameId}
            type="text"
            maxLength={120}
            value={toolName}
            onChange={(e) => setToolName(e.target.value)}
            placeholder="e.g. terminal.execute"
            className="w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-2 text-xs text-[var(--atlas-text-primary)] placeholder:text-[var(--atlas-text-muted)] focus:border-[var(--atlas-accent-primary)] focus:outline-none"
          />
        </div>

        <div className="space-y-1 md:col-span-2">
          <label
            htmlFor={taskIdId}
            className="block text-xs font-medium text-[var(--atlas-text-secondary)]"
          >
            Task ID
          </label>
          <div className="flex flex-wrap gap-2 sm:flex-nowrap">
            <input
              id={taskIdId}
              type="text"
              value={taskId}
              aria-invalid={taskIdError !== null}
              aria-describedby={taskIdError ? taskIdErrorId : undefined}
              onChange={(e) => {
                setTaskId(e.target.value);
                if (taskIdError) setTaskIdError(null);
              }}
              placeholder="UUID"
              className="w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-2 font-mono text-xs text-[var(--atlas-text-primary)] placeholder:text-[var(--atlas-text-muted)] focus:border-[var(--atlas-accent-primary)] focus:outline-none"
            />
            <button
              type="submit"
              className="shrink-0 rounded-lg border border-[var(--atlas-accent-primary)]/45 bg-[var(--atlas-accent-primary-soft)] px-4 py-2 text-xs font-medium text-[var(--atlas-accent-primary)] transition-colors hover:bg-[var(--atlas-accent-primary)]/20"
            >
              Apply Filters
            </button>
            {hasAnyFilter && (
              <button
                type="button"
                onClick={handleClear}
                className="shrink-0 rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-2 text-xs font-medium text-[var(--atlas-text-secondary)] transition-colors hover:text-[var(--atlas-text-primary)]"
              >
                Clear
              </button>
            )}
          </div>
          {taskIdError && (
            <p
              id={taskIdErrorId}
              role="alert"
              className="text-xs text-[var(--atlas-status-danger)]"
            >
              {taskIdError}
            </p>
          )}
        </div>
      </div>

      {recentTasks && recentTasks.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 border-t border-[var(--atlas-border-subtle)] pt-3">
          <label
            htmlFor={missionPickerId}
            className="text-[11px] font-medium text-[var(--atlas-text-muted)]"
          >
            Mission quick-pick:
          </label>
          <select
            id={missionPickerId}
            value={selectedMissionId}
            onChange={(e) => {
              const nextTaskId = e.target.value;
              setTaskId(nextTaskId);
              setTaskIdError(null);
            }}
            className="max-w-sm rounded-lg border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] px-2.5 py-1 text-xs text-[var(--atlas-text-primary)] focus:border-[var(--atlas-accent-primary)] focus:outline-none"
          >
            <option value="">Choose a recent mission to fill Task ID...</option>
            {recentTasks.map((task) => (
              <option key={task.id} value={task.id}>
                {task.title}
              </option>
            ))}
          </select>
        </div>
      )}
    </form>
  );
}
