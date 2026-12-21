"use client";

import { useMemo, useState } from "react";
import type {
  AgentItem,
  TaskPlanItem,
  TaskStepItem,
  ToolDefinitionItem,
} from "@atlas/shared-types";
import { formatDateTime } from "@/lib/format";
import { buildMissionDag } from "@/lib/mission-dag";
import { HashChip, StatusBadge } from "@/components/ui";
import { StepDependencyView } from "./StepDependencyView";
import { StepList } from "./StepList";

export function PlanPreview({
  plan,
  steps,
  isHistorical = false,
  selectedStepKey: controlledSelectedKey,
  onSelectStep: controlledOnSelect,
  agentsByVersionId,
  toolsByName,
}: {
  plan: TaskPlanItem;
  steps: readonly TaskStepItem[];
  isHistorical?: boolean;
  selectedStepKey?: string | null;
  onSelectStep?: (stepKey: string) => void;
  agentsByVersionId?: ReadonlyMap<string, { agent: AgentItem; version: number }>;
  toolsByName?: ReadonlyMap<string, ToolDefinitionItem>;
}) {
  const [internalSelectedKey, setInternalSelectedKey] = useState<string | null>(
    null,
  );
  const selectedStepKey =
    controlledSelectedKey !== undefined
      ? controlledSelectedKey
      : internalSelectedKey;
  const handleSelectStep = (stepKey: string) => {
    if (controlledOnSelect) {
      controlledOnSelect(stepKey);
    } else {
      setInternalSelectedKey(stepKey);
    }
  };

  const dag = useMemo(
    () => buildMissionDag(steps, plan.graph_json, { isHistorical }),
    [isHistorical, plan.graph_json, steps],
  );

  const summary =
    typeof plan.graph_json?.summary === "string"
      ? plan.graph_json.summary
      : null;
  const verificationStrategy =
    typeof plan.graph_json?.verification_strategy === "string"
      ? plan.graph_json.verification_strategy
      : null;
  const validationErrors = Array.isArray(plan.validation_errors_json)
    ? plan.validation_errors_json
    : [];

  return (
    <section
      aria-label="Plan Preview"
      className="space-y-5 rounded-2xl border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] p-5 sm:p-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[var(--atlas-border-subtle)] pb-4">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-base font-semibold text-[var(--atlas-text-primary)]">
              Plan Revision #{plan.revision}
            </h3>
            <StatusBadge status={plan.status} domain="task" />
            {dag.isHistorical && (
              <span className="rounded-full border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-elevated)] px-2 py-0.5 font-mono text-[10px] text-[var(--atlas-text-secondary)]">
                Archived Revision
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--atlas-text-secondary)]">
            <span>
              Provider:{" "}
              <span className="font-mono text-[var(--atlas-text-primary)]">
                {plan.planner_provider}
              </span>
            </span>
            <span>&middot;</span>
            <span>
              Model:{" "}
              <span className="font-mono text-[var(--atlas-text-primary)]">
                {plan.planner_model || "default"}
              </span>
            </span>
            <span>&middot;</span>
            <span className="font-mono text-[11px] text-[var(--atlas-text-muted)]">
              {formatDateTime(plan.created_at)}
            </span>
          </div>
        </div>
        <HashChip hash={plan.plan_hash} label="Plan Hash" />
      </div>

      {summary && (
        <div className="space-y-1 text-xs">
          <h4 className="font-mono text-[10px] font-semibold uppercase tracking-wider text-[var(--atlas-text-muted)]">
            Summary
          </h4>
          <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-[var(--atlas-text-primary)]">
            {summary}
          </p>
        </div>
      )}

      {verificationStrategy && (
        <div className="space-y-1 text-xs">
          <h4 className="font-mono text-[10px] font-semibold uppercase tracking-wider text-[var(--atlas-text-muted)]">
            Verification Strategy
          </h4>
          <p className="whitespace-pre-wrap break-words text-[var(--atlas-text-secondary)]">
            {verificationStrategy}
          </p>
        </div>
      )}

      {validationErrors.length > 0 && (
        <div
          role="alert"
          className="space-y-2 rounded-xl border border-[var(--atlas-status-danger)]/45 bg-[var(--atlas-status-danger-soft)] p-4 text-xs"
        >
          <h4 className="font-semibold text-[var(--atlas-status-danger)]">
            Plan Validation Errors ({validationErrors.length})
          </h4>
          <ul className="list-disc space-y-1 pl-5 text-[var(--atlas-text-primary)]">
            {validationErrors.map((issue, idx) => {
              const code =
                typeof issue.code === "string"
                  ? issue.code
                  : "VALIDATION_ERROR";
              const msg =
                typeof issue.message === "string"
                  ? issue.message
                  : JSON.stringify(issue);
              const stepKey =
                typeof issue.step_key === "string"
                  ? ` [${issue.step_key}]`
                  : "";
              return (
                <li key={`${code}-${idx}`} className="break-words">
                  <span className="font-mono text-[var(--atlas-status-danger)]">
                    {code}
                    {stepKey}:
                  </span>{" "}
                  {msg}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {dag.nodes.length > 0 && (
        <StepDependencyView
          steps={steps}
          graphJson={plan.graph_json}
          isHistorical={dag.isHistorical}
          selectedStepKey={selectedStepKey}
          onSelectStep={handleSelectStep}
          agentsByVersionId={agentsByVersionId}
          toolsByName={toolsByName}
        />
      )}

      {!dag.isHistorical && steps.length > 0 && (
        <div className="space-y-2.5 border-t border-[var(--atlas-border-subtle)] pt-4">
          <h4 className="font-mono text-[11px] font-semibold uppercase tracking-wider text-[var(--atlas-text-secondary)]">
            Planned Steps ({steps.length})
          </h4>
          <StepList
            steps={steps}
            agentsByVersionId={agentsByVersionId}
            toolsByName={toolsByName}
            selectedStepKey={selectedStepKey}
            onSelectStep={handleSelectStep}
            blockedByMap={dag.blockedByMap}
          />
        </div>
      )}
    </section>
  );
}
