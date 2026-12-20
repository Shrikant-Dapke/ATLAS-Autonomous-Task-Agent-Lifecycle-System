"use client";

import { FormEvent, useEffect, useId, useState } from "react";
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
}: {
  values: ExecutionFilterValues;
  onApply: (next: ExecutionFilterValues) => void;
  onClear: () => void;
}) {
  const statusId = useId();
  const toolNameId = useId();
  const taskIdId = useId();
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

  return (
    <form
      onSubmit={handleSubmit}
      aria-label="Filter executions"
      className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4 space-y-3"
    >
      <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
        <div className="space-y-1">
          <label
            htmlFor={statusId}
            className="block text-xs font-medium text-slate-300"
          >
            Status
          </label>
          <select
            id={statusId}
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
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
            className="block text-xs font-medium text-slate-300"
          >
            Tool Name
          </label>
          <input
            id={toolNameId}
            type="text"
            maxLength={120}
            value={toolName}
            onChange={(e) => setToolName(e.target.value)}
            placeholder="e.g. terminal.exec"
            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
          />
        </div>

        <div className="space-y-1 md:col-span-2">
          <label
            htmlFor={taskIdId}
            className="block text-xs font-medium text-slate-300"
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
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
            />
            <button
              type="submit"
              className="shrink-0 rounded-lg border border-cyan-500/40 bg-cyan-500/20 px-4 py-2 text-xs font-medium text-cyan-200 hover:bg-cyan-500/30"
            >
              Apply Filters
            </button>
            {hasAnyFilter && (
              <button
                type="button"
                onClick={handleClear}
                className="shrink-0 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800"
              >
                Clear
              </button>
            )}
          </div>
          {taskIdError && (
            <p
              id={taskIdErrorId}
              role="alert"
              className="text-xs text-rose-300"
            >
              {taskIdError}
            </p>
          )}
        </div>
      </div>
    </form>
  );
}
