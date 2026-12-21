"use client";

import Link from "next/link";
import type {
  AgentItem,
  ToolDefinitionItem,
} from "@atlas/shared-types";
import type { MissionDagModel, MissionDagNode } from "@/lib/mission-dag";
import {
  formatDateTime,
  formatDurationBetween,
  truncateHash,
} from "@/lib/format";
import { JsonTextViewer, RiskBadge, StatusBadge } from "@/components/ui";

export function MissionNodeInspector({
  dag,
  node,
  onSelectStep,
  agentsByVersionId,
  toolsByName,
}: {
  dag: MissionDagModel;
  node: MissionDagNode | null;
  onSelectStep: (stepKey: string) => void;
  agentsByVersionId?: ReadonlyMap<string, { agent: AgentItem; version: number }>;
  toolsByName?: ReadonlyMap<string, ToolDefinitionItem>;
}) {
  if (!node) {
    return (
      <aside
        aria-label="Node Inspector"
        className="rounded-xl border border-dashed border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)]/70 p-5 text-xs text-[var(--atlas-text-muted)]"
      >
        Select any node in the Mission DAG to inspect its dependencies, agent routing, tool configuration, and execution details.
      </aside>
    );
  }

  const step = node.step;
  const matchedAgent = node.agentVersionId
    ? agentsByVersionId?.get(node.agentVersionId)
    : undefined;
  const toolMeta = toolsByName?.get(node.toolName);
  const children = dag.childrenByKey.get(node.stepKey) ?? [];

  return (
    <aside
      aria-label="Node Inspector"
      className="space-y-4 rounded-xl border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] p-4 text-xs sm:p-5"
    >
      <div className="space-y-2 border-b border-[var(--atlas-border-subtle)] pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-mono text-[10px] uppercase tracking-wider text-[var(--atlas-text-muted)]">
            Step {node.stepOrder} &middot; {node.stepKey}
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            {node.isHistorical ? (
              <span className="rounded-full border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-elevated)] px-2 py-0.5 font-mono text-[10px] text-[var(--atlas-text-secondary)]">
                Archived
              </span>
            ) : (
              <StatusBadge
                status={node.backendStatus}
                domain="step"
                labelOverride={node.visualStatus === "blocked" ? "Blocked" : undefined}
              />
            )}
            {toolMeta?.default_risk_class && (
              <RiskBadge riskClass={toolMeta.default_risk_class} />
            )}
          </div>
        </div>

        <h4 className="text-sm font-semibold text-[var(--atlas-text-primary)]">
          {node.title}
        </h4>
        {node.description && (
          <p className="whitespace-pre-wrap break-words leading-relaxed text-[var(--atlas-text-secondary)]">
            {node.description}
          </p>
        )}
      </div>

      {node.isHistorical && (
        <div className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-elevated)]/70 px-3 py-2 text-[11px] text-[var(--atlas-text-secondary)]">
          Archived revision &mdash; execution telemetry, live status, and step outputs are only recorded for the active plan revision.
        </div>
      )}

      {node.blockedBy.length > 0 && (
        <div
          role="status"
          className="rounded-lg border border-[var(--atlas-status-high)]/45 bg-[var(--atlas-status-high-soft)] px-3 py-2 text-[11px] text-[var(--atlas-status-high)]"
        >
          Blocked by upstream step{node.blockedBy.length === 1 ? "" : "s"}:{" "}
          <span className="font-mono font-semibold">
            {node.blockedBy.join(", ")}
          </span>
        </div>
      )}

      {node.waitingOnApprovalBy.length > 0 && (
        <div
          role="status"
          className="rounded-lg border border-[var(--atlas-status-warn)]/45 bg-[var(--atlas-status-warn-soft)] px-3 py-2 text-[11px] text-[var(--atlas-status-warn)]"
        >
          Waiting on approval for upstream step:{" "}
          <span className="font-mono font-semibold">
            {node.waitingOnApprovalBy.join(", ")}
          </span>
        </div>
      )}

      <dl className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <div className="rounded-lg border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/60 p-2.5">
          <dt className="font-mono text-[10px] uppercase tracking-wider text-[var(--atlas-text-muted)]">
            Agent
          </dt>
          <dd className="mt-0.5 text-[var(--atlas-text-primary)]">
            {matchedAgent ? (
              <span>
                {matchedAgent.agent.name}{" "}
                <span className="font-mono text-[10px] text-[var(--atlas-text-muted)]">
                  v{matchedAgent.version}
                </span>
              </span>
            ) : node.agentSlug ? (
              <span className="capitalize">
                {node.agentSlug.replace(/[-_]+/g, " ")}
                {node.agentVersion !== null && (
                  <span className="ml-1 font-mono text-[10px] text-[var(--atlas-text-muted)]">
                    v{node.agentVersion}
                  </span>
                )}
              </span>
            ) : (
              <span>
                Task-scoped agent{" "}
                {node.agentVersionId && (
                  <span className="font-mono text-[10px] text-[var(--atlas-text-muted)]">
                    ({truncateHash(node.agentVersionId, 8, 4)})
                  </span>
                )}
              </span>
            )}
          </dd>
        </div>

        <div className="rounded-lg border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/60 p-2.5">
          <dt className="font-mono text-[10px] uppercase tracking-wider text-[var(--atlas-text-muted)]">
            Tool &amp; Target
          </dt>
          <dd className="mt-0.5 space-y-0.5 font-mono text-[var(--atlas-text-primary)]">
            <p className="truncate">
              {node.toolName} v{node.toolVersion}
            </p>
            <p className="text-[10px] text-[var(--atlas-text-muted)]">
              {node.executionTarget ?? toolMeta?.default_target ?? "default"}
            </p>
          </dd>
        </div>

        {step && (
          <>
            <div className="rounded-lg border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/60 p-2.5">
              <dt className="font-mono text-[10px] uppercase tracking-wider text-[var(--atlas-text-muted)]">
                Execution
              </dt>
              <dd className="mt-0.5">
                {step.latest_execution_id ? (
                  <Link
                    href={`/executions/${encodeURIComponent(step.latest_execution_id)}`}
                    className="font-mono text-[var(--atlas-accent-primary)] hover:underline"
                  >
                    {truncateHash(step.latest_execution_id, 8, 4)} &rarr;
                  </Link>
                ) : (
                  <span className="text-[var(--atlas-text-muted)]">
                    Not executed
                  </span>
                )}
                <p className="font-mono text-[10px] text-[var(--atlas-text-muted)]">
                  Attempt {step.attempt}/{step.max_retries + 1}
                </p>
              </dd>
            </div>

            <div className="rounded-lg border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/60 p-2.5">
              <dt className="font-mono text-[10px] uppercase tracking-wider text-[var(--atlas-text-muted)]">
                Timing
              </dt>
              <dd className="mt-0.5 font-mono text-[11px] tabular-nums text-[var(--atlas-text-primary)]">
                <p>{formatDurationBetween(step.started_at, step.finished_at)}</p>
                <p className="text-[10px] text-[var(--atlas-text-muted)]">
                  {step.started_at ? formatDateTime(step.started_at) : "Not started"}
                </p>
              </dd>
            </div>
          </>
        )}
      </dl>

      {/* Dependency Jump Links */}
      <div className="space-y-2 border-t border-[var(--atlas-border-subtle)] pt-3">
        <div className="space-y-1">
          <p className="font-mono text-[10px] uppercase tracking-wider text-[var(--atlas-text-muted)]">
            Depends On ({node.dependencies.length})
          </p>
          {node.dependencies.length === 0 ? (
            <p className="text-[11px] text-[var(--atlas-text-muted)]">
              Root node (no upstream dependencies)
            </p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {node.dependencies.map((depKey) => (
                <button
                  key={depKey}
                  type="button"
                  onClick={() => onSelectStep(depKey)}
                  className="rounded border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-elevated)] px-2 py-0.5 font-mono text-[10px] text-[var(--atlas-text-primary)] transition hover:border-[var(--atlas-accent-primary)]/50"
                >
                  &larr; {depKey}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="space-y-1">
          <p className="font-mono text-[10px] uppercase tracking-wider text-[var(--atlas-text-muted)]">
            Unlocks ({children.length})
          </p>
          {children.length === 0 ? (
            <p className="text-[11px] text-[var(--atlas-text-muted)]">
              Leaf node (no downstream dependents)
            </p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {children.map((childKey) => (
                <button
                  key={childKey}
                  type="button"
                  onClick={() => onSelectStep(childKey)}
                  className="rounded border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-elevated)] px-2 py-0.5 font-mono text-[10px] text-[var(--atlas-text-primary)] transition hover:border-[var(--atlas-accent-primary)]/50"
                >
                  {childKey} &rarr;
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {step?.expected_output && (
        <div className="border-t border-[var(--atlas-border-subtle)] pt-3">
          <p className="font-mono text-[10px] uppercase tracking-wider text-[var(--atlas-text-muted)]">
            Expected Output
          </p>
          <p className="mt-1 text-[var(--atlas-text-secondary)]">
            {step.expected_output}
          </p>
        </div>
      )}

      {/* Safe Click-to-Reveal T12/T13 Viewers (Live Mode Only) */}
      {step && (
        <div className="space-y-2 border-t border-[var(--atlas-border-subtle)] pt-3">
          <JsonTextViewer
            data={step.input_redacted_json}
            title="Redacted Step Input"
            defaultExpanded={false}
            showSensitiveNotice={true}
            emptyLabel="No redacted step input recorded."
          />
          {step.output_json !== null && (
            <JsonTextViewer
              data={step.output_json}
              title="Step Output"
              defaultExpanded={false}
              showSensitiveNotice={true}
              emptyLabel="No step output recorded."
            />
          )}
          {step.error_json !== null && (
            <JsonTextViewer
              data={step.error_json}
              title="Step Error"
              defaultExpanded={false}
              showSensitiveNotice={true}
              emptyLabel="No step error recorded."
            />
          )}
        </div>
      )}
    </aside>
  );
}
