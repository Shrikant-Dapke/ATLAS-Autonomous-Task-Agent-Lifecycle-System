"use client";

import Link from "next/link";
import type { ExecutionSummary, TaskSummary } from "@atlas/shared-types";
import { EmptyState, RiskBadge, StatusBadge } from "@/components/ui";
import { formatDurationBetween, formatRelativeTime } from "@/lib/format";

const STAGE_LABELS = ["Plan", "Ready", "Execute", "Done"] as const;

interface StageVisual {
  completedStages: number;
  activeIndex: number | null;
  activeTone: string;
}

function getStageVisual(status: string): StageVisual {
  switch (status) {
    case "created":
    case "understanding":
    case "planning":
    case "replanning":
      return {
        completedStages: 0,
        activeIndex: 0,
        activeTone: "var(--atlas-accent-ai)",
      };
    case "ready":
      return {
        completedStages: 1,
        activeIndex: 1,
        activeTone: "var(--atlas-accent-primary)",
      };
    case "awaiting_approval":
      return {
        completedStages: 1,
        activeIndex: 1,
        activeTone: "var(--atlas-status-warn)",
      };
    case "running":
    case "verifying":
      return {
        completedStages: 2,
        activeIndex: 2,
        activeTone: "var(--atlas-accent-primary)",
      };
    case "completed":
      return {
        completedStages: 4,
        activeIndex: null,
        activeTone: "var(--atlas-status-ok)",
      };
    case "failed":
      return {
        completedStages: 2,
        activeIndex: 2,
        activeTone: "var(--atlas-status-danger)",
      };
    default:
      return {
        completedStages: 0,
        activeIndex: null,
        activeTone: "var(--atlas-text-muted)",
      };
  }
}

function extractIntentMeta(
  intent: Record<string, unknown> | null | undefined,
): { agentSlug: string | null; category: string | null } {
  if (!intent || typeof intent !== "object") {
    return { agentSlug: null, category: null };
  }
  const rawAgent = intent.recommended_agent_slug;
  const rawCategory = intent.task_category;
  return {
    agentSlug:
      typeof rawAgent === "string" && rawAgent.trim().length > 0
        ? rawAgent.trim()
        : null,
    category:
      typeof rawCategory === "string" && rawCategory.trim().length > 0
        ? rawCategory.trim()
        : null,
  };
}

function formatSlugLabel(slug: string): string {
  return slug.replace(/[-_]+/g, " ");
}

function MissionStageDots({ status }: { status: string }) {
  const { completedStages, activeIndex, activeTone } = getStageVisual(status);
  return (
    <span
      aria-hidden="true"
      className="inline-flex items-center gap-1"
      title={`Lifecycle stage: ${status.replace(/_/g, " ")}`}
    >
      {STAGE_LABELS.map((stage, idx) => {
        const isDone = idx < completedStages;
        const isActive = idx === activeIndex;
        const bg = isActive
          ? activeTone
          : isDone
            ? "var(--atlas-status-ok)"
            : "var(--atlas-bg-elevated)";
        return (
          <span
            key={stage}
            style={{ backgroundColor: bg }}
            className="h-1.5 w-3.5 rounded-full transition-colors"
          />
        );
      })}
    </span>
  );
}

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
      className={`grid grid-cols-1 gap-5 ${
        executions !== null ? "lg:grid-cols-2" : ""
      }`}
    >
      <section
        aria-label="Recent missions"
        className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-4 sm:p-5"
      >
        <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-[var(--atlas-text-primary)]">
            Recent Missions
          </h2>
          <Link
            href="/tasks"
            className="text-xs font-medium text-[var(--atlas-accent-primary)] hover:underline"
          >
            View all &rarr;
          </Link>
        </div>

        {tasks.length === 0 ? (
          <EmptyState
            title="No tasks yet"
            description="Launch a goal above or open the builder to plan and execute agent workflows."
            action={
              canCreateTask ? (
                <Link
                  href="/tasks/new"
                  className="rounded-lg border border-[var(--atlas-accent-primary)]/45 bg-[var(--atlas-accent-primary-soft)] px-3.5 py-1.5 text-xs font-semibold text-[var(--atlas-accent-primary)] transition hover:brightness-110"
                >
                  Create your first task
                </Link>
              ) : undefined
            }
          />
        ) : (
          <div className="divide-y divide-[var(--atlas-border-subtle)] overflow-hidden rounded-lg border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/55">
            {tasks.map((task) => {
              const { agentSlug, category } = extractIntentMeta(task.intent_json);
              return (
                <Link
                  key={task.id}
                  href={`/tasks/${task.id}`}
                  className="block p-3.5 transition hover:bg-[var(--atlas-bg-elevated)]/65 sm:p-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <p className="min-w-0 truncate text-sm font-medium text-[var(--atlas-text-primary)]">
                      {task.title}
                    </p>
                    <StatusBadge status={task.status} domain="task" />
                  </div>

                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-[var(--atlas-text-secondary)]">
                      <MissionStageDots status={task.status} />
                      {agentSlug && (
                        <span className="rounded border border-[var(--atlas-accent-ai)]/30 bg-[var(--atlas-accent-ai-soft)] px-1.5 py-0.5 font-mono text-[10px] capitalize text-[var(--atlas-accent-ai)]">
                          {formatSlugLabel(agentSlug)}
                        </span>
                      )}
                      {category &&
                        (!agentSlug ||
                          formatSlugLabel(category).toLowerCase() !==
                            formatSlugLabel(agentSlug).toLowerCase()) && (
                          <span className="rounded border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-elevated)] px-1.5 py-0.5 font-mono text-[10px] capitalize text-[var(--atlas-text-secondary)]">
                            {formatSlugLabel(category)}
                          </span>
                        )}
                      <span className="capitalize">{task.autonomy_level}</span>
                      <span>&middot;</span>
                      <span>{task.data_classification}</span>
                    </div>

                    <span className="font-mono text-[11px] tabular-nums text-[var(--atlas-text-muted)]">
                      Updated {formatRelativeTime(task.updated_at)}
                    </span>
                  </div>
                </Link>
              );
            })}
          </div>
        )}
      </section>

      {executions !== null && (
        <section
          aria-label="Recent executions"
          className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-4 sm:p-5"
        >
          <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-[var(--atlas-text-primary)]">
              Recent Executions
            </h2>
            <Link
              href="/executions"
              className="text-xs font-medium text-[var(--atlas-accent-primary)] hover:underline"
            >
              View all &rarr;
            </Link>
          </div>

          {executions.length === 0 ? (
            <EmptyState
              title="No recent executions"
              description="Tool executions across your missions and direct invocations will appear here."
            />
          ) : (
            <div className="divide-y divide-[var(--atlas-border-subtle)] overflow-hidden rounded-lg border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/55">
              {executions.map((exec) => (
                <div
                  key={exec.id}
                  className="p-3.5 transition hover:bg-[var(--atlas-bg-elevated)]/65 sm:p-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <Link
                      href={`/executions/${exec.id}`}
                      className="min-w-0 truncate font-mono text-sm font-medium text-[var(--atlas-accent-primary)] hover:underline"
                    >
                      {exec.tool_name}{" "}
                      <span className="font-sans text-xs font-normal text-[var(--atlas-text-muted)]">
                        v{exec.tool_version}
                      </span>
                    </Link>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <RiskBadge riskClass={exec.risk_class} />
                      <StatusBadge status={exec.status} domain="execution" />
                    </div>
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-[var(--atlas-text-secondary)]">
                    <span>{exec.execution_location}</span>
                    <span>&middot;</span>
                    <span className="font-mono text-[11px] tabular-nums">
                      Duration:{" "}
                      {formatDurationBetween(exec.started_at, exec.finished_at)}
                    </span>
                    <span>&middot;</span>
                    <span className="font-mono text-[11px] tabular-nums text-[var(--atlas-text-muted)]">
                      {formatRelativeTime(exec.created_at)}
                    </span>
                    {exec.task_id && (
                      <>
                        <span>&middot;</span>
                        <Link
                          href={`/tasks/${exec.task_id}`}
                          className="text-[var(--atlas-accent-primary)] hover:underline"
                        >
                          Mission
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
