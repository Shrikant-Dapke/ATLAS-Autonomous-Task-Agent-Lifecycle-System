"use client";

import Link from "next/link";
import type { ExecutionSummary, TaskSummary } from "@atlas/shared-types";
import { EmptyState, RiskBadge, StatusBadge } from "@/components/ui";
import { formatDurationBetween, formatRelativeTime } from "@/lib/format";

export function RecentActivity({
  tasks,
  executions,
  canCreateTask,
}: {
  tasks: readonly TaskSummary[];
  executions: readonly ExecutionSummary[] | null;
  canCreateTask: boolean;
}) {
  return (
    <div
      className={`grid grid-cols-1 gap-6 ${
        executions !== null ? "lg:grid-cols-2" : ""
      }`}
    >
      <section
        aria-label="Recent tasks"
        className="rounded-xl border border-slate-800 bg-slate-900/60 p-5"
      >
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-100">Recent Tasks</h2>
          <div className="flex items-center gap-3">
            {canCreateTask && (
              <Link
                href="/tasks/new"
                className="rounded-md border border-cyan-500/40 bg-cyan-500/15 px-2.5 py-1 text-xs font-medium text-cyan-200 hover:bg-cyan-500/25"
              >
                New Task
              </Link>
            )}
            <Link
              href="/tasks"
              className="text-xs font-medium text-cyan-300 hover:text-cyan-200"
            >
              View all &rarr;
            </Link>
          </div>
        </div>

        {tasks.length === 0 ? (
          <EmptyState
            title="No tasks yet"
            description="Create a task to plan and execute agent workflows."
            action={
              canCreateTask ? (
                <Link
                  href="/tasks/new"
                  className="rounded-lg border border-cyan-500/50 bg-cyan-500/20 px-3.5 py-1.5 text-xs font-semibold text-cyan-100 hover:bg-cyan-500/30"
                >
                  Create your first task
                </Link>
              ) : undefined
            }
          />
        ) : (
          <div className="divide-y divide-slate-800/80 overflow-hidden rounded-lg border border-slate-800 bg-slate-950/40">
            {tasks.map((task) => (
              <Link
                key={task.id}
                href={`/tasks/${task.id}`}
                className="block p-4 transition hover:bg-slate-900/80"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <p className="min-w-0 truncate text-sm font-medium text-slate-100">
                    {task.title}
                  </p>
                  <StatusBadge status={task.status} domain="task" />
                </div>
                <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400">
                  <span>{task.autonomy_level}</span>
                  <span>&middot;</span>
                  <span>{task.data_classification}</span>
                  <span>&middot;</span>
                  <span>Updated {formatRelativeTime(task.updated_at)}</span>
                </div>
              </Link>
            ))}
          </div>
        )}
      </section>

      {executions !== null && (
        <section
          aria-label="Recent executions"
          className="rounded-xl border border-slate-800 bg-slate-900/60 p-5"
        >
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-100">
              Recent Executions
            </h2>
            <Link
              href="/executions"
              className="text-xs font-medium text-cyan-300 hover:text-cyan-200"
            >
              View all &rarr;
            </Link>
          </div>

          {executions.length === 0 ? (
            <EmptyState
              title="No recent executions"
              description="Tool executions across your tasks and direct invocations will appear here."
            />
          ) : (
            <div className="divide-y divide-slate-800/80 overflow-hidden rounded-lg border border-slate-800 bg-slate-950/40">
              {executions.map((exec) => (
                <div
                  key={exec.id}
                  className="p-4 transition hover:bg-slate-900/80"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <Link
                      href={`/executions/${exec.id}`}
                      className="min-w-0 truncate font-mono text-sm font-medium text-cyan-200 hover:text-cyan-100"
                    >
                      {exec.tool_name}{" "}
                      <span className="font-sans text-xs font-normal text-slate-400">
                        v{exec.tool_version}
                      </span>
                    </Link>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <RiskBadge riskClass={exec.risk_class} />
                      <StatusBadge status={exec.status} domain="execution" />
                    </div>
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400">
                    <span>{exec.execution_location}</span>
                    <span>&middot;</span>
                    <span>
                      Duration:{" "}
                      {formatDurationBetween(exec.started_at, exec.finished_at)}
                    </span>
                    <span>&middot;</span>
                    <span>{formatRelativeTime(exec.created_at)}</span>
                    {exec.task_id && (
                      <>
                        <span>&middot;</span>
                        <Link
                          href={`/tasks/${exec.task_id}`}
                          className="text-cyan-300 hover:text-cyan-200"
                        >
                          Task
                        </Link>
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
