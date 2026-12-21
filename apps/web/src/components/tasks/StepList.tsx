"use client";

import Link from "next/link";
import type {
  AgentItem,
  TaskStepItem,
  ToolDefinitionItem,
} from "@atlas/shared-types";
import { truncateHash } from "@/lib/format";
import { JsonTextViewer, RiskBadge, StatusBadge } from "@/components/ui";

export function StepList({
  steps,
  agentsByVersionId,
  toolsByName,
  selectedStepKey,
  onSelectStep,
  blockedByMap,
}: {
  steps: readonly TaskStepItem[];
  agentsByVersionId?: ReadonlyMap<string, { agent: AgentItem; version: number }>;
  toolsByName?: ReadonlyMap<string, ToolDefinitionItem>;
  selectedStepKey?: string | null;
  onSelectStep?: (stepKey: string) => void;
  blockedByMap?: ReadonlyMap<string, string[]>;
}) {
  if (!steps.length) {
    return (
      <p className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/50 px-4 py-3 text-xs text-[var(--atlas-text-muted)]">
        No plan steps recorded yet.
      </p>
    );
  }

  const ordered = [...steps].sort((a, b) => a.step_order - b.step_order);

  return (
    <ol className="space-y-3" aria-label="Task steps">
      {ordered.map((step) => {
        const matchedAgent = agentsByVersionId?.get(step.agent_version_id);
        const toolMeta = toolsByName?.get(step.tool_name);
        const isSelected = selectedStepKey === step.step_key;
        const blockedBy = blockedByMap?.get(step.step_key) ?? [];

        return (
          <li
            key={step.id}
            data-step-row={step.step_key}
            className={`space-y-3 rounded-xl border p-4 text-xs transition ${
              isSelected
                ? "border-[var(--atlas-accent-primary)]/60 bg-[var(--atlas-accent-primary-soft)]/25"
                : "border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/45 hover:border-[var(--atlas-border-strong)]"
            }`}
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] px-2 py-0.5 font-mono text-[11px] text-[var(--atlas-text-secondary)]">
                    Step {step.step_order}
                  </span>
                  {onSelectStep ? (
                    <button
                      type="button"
                      onClick={() => onSelectStep(step.step_key)}
                      className="text-left text-sm font-semibold text-[var(--atlas-text-primary)] hover:text-[var(--atlas-accent-primary)]"
                    >
                      {step.title}
                    </button>
                  ) : (
                    <h4 className="text-sm font-semibold text-[var(--atlas-text-primary)]">
                      {step.title}
                    </h4>
                  )}
                  <span className="font-mono text-[11px] text-[var(--atlas-text-muted)]">
                    ({step.step_key})
                  </span>
                </div>
                {step.description && (
                  <p className="whitespace-pre-wrap break-words text-[var(--atlas-text-secondary)]">
                    {step.description}
                  </p>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge
                  status={step.status}
                  domain="step"
                  labelOverride={blockedBy.length > 0 ? "Blocked" : undefined}
                />
                {toolMeta?.default_risk_class && (
                  <RiskBadge riskClass={toolMeta.default_risk_class} />
                )}
              </div>
            </div>

            {blockedBy.length > 0 && (
              <p className="rounded-lg border border-[var(--atlas-status-high)]/40 bg-[var(--atlas-status-high-soft)] px-3 py-1.5 text-[11px] text-[var(--atlas-status-high)]">
                Blocked by upstream step{blockedBy.length === 1 ? "" : "s"}:{" "}
                <span className="font-mono font-semibold">
                  {blockedBy.join(", ")}
                </span>
              </p>
            )}

            <dl className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-lg border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)]/80 p-2.5">
                <dt className="font-mono text-[10px] uppercase tracking-wider text-[var(--atlas-text-muted)]">
                  Assigned Agent
                </dt>
                <dd className="mt-0.5 text-[var(--atlas-text-primary)]">
                  {matchedAgent ? (
                    <span>
                      {matchedAgent.agent.name}{" "}
                      <span className="font-mono text-[11px] text-[var(--atlas-text-muted)]">
                        v{matchedAgent.version}
                      </span>
                    </span>
                  ) : (
                    <span>
                      Task-scoped agent{" "}
                      <span
                        title={step.agent_version_id}
                        className="font-mono text-[11px] text-[var(--atlas-text-muted)]"
                      >
                        ({truncateHash(step.agent_version_id, 8, 4)})
                      </span>
                    </span>
                  )}
                </dd>
              </div>
              <div className="rounded-lg border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)]/80 p-2.5">
                <dt className="font-mono text-[10px] uppercase tracking-wider text-[var(--atlas-text-muted)]">
                  Tool &amp; Target
                </dt>
                <dd className="mt-0.5 flex flex-wrap items-center gap-1.5 font-mono text-[var(--atlas-text-primary)]">
                  <span>
                    {step.tool_name} v{step.tool_version}
                  </span>
                  <span className="rounded border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-elevated)] px-1.5 py-0.5 text-[10px] text-[var(--atlas-text-secondary)]">
                    {step.execution_target ??
                      toolMeta?.default_target ??
                      "default"}
                  </span>
                </dd>
              </div>
              <div className="rounded-lg border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)]/80 p-2.5">
                <dt className="font-mono text-[10px] uppercase tracking-wider text-[var(--atlas-text-muted)]">
                  Dependencies
                </dt>
                <dd className="mt-0.5 font-mono text-[var(--atlas-text-secondary)]">
                  {step.dependencies.length > 0
                    ? step.dependencies.join(", ")
                    : "None"}
                </dd>
              </div>
              <div className="rounded-lg border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)]/80 p-2.5">
                <dt className="font-mono text-[10px] uppercase tracking-wider text-[var(--atlas-text-muted)]">
                  Latest Execution
                </dt>
                <dd className="mt-0.5">
                  {step.latest_execution_id ? (
                    <Link
                      href={`/executions/${encodeURIComponent(step.latest_execution_id)}`}
                      className="break-all font-mono text-[var(--atlas-accent-primary)] hover:underline"
                    >
                      {truncateHash(step.latest_execution_id, 8, 4)}
                    </Link>
                  ) : (
                    <span className="text-[var(--atlas-text-muted)]">
                      Not executed
                    </span>
                  )}
                  <span className="ml-2 font-mono text-[11px] text-[var(--atlas-text-muted)]">
                    (attempt {step.attempt}/{step.max_retries + 1})
                  </span>
                </dd>
              </div>
            </dl>

            {step.expected_output && (
              <p className="text-[var(--atlas-text-secondary)]">
                <span className="text-[var(--atlas-text-muted)]">
                  Expected Output:
                </span>{" "}
                {step.expected_output}
              </p>
            )}

            <div className="space-y-2">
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
          </li>
        );
      })}
    </ol>
  );
}
