"use client";

import type {
  AgentItem,
  TaskPlanItem,
  TaskStepItem,
  ToolDefinitionItem,
} from "@atlas/shared-types";
import { formatDateTime } from "@/lib/format";
import { HashChip, StatusBadge } from "@/components/ui";
import { StepDependencyView } from "./StepDependencyView";
import { StepList } from "./StepList";

export function PlanPreview({
  plan,
  steps,
  agentsByVersionId,
  toolsByName,
}: {
  plan: TaskPlanItem;
  steps: readonly TaskStepItem[];
  agentsByVersionId?: ReadonlyMap<string, { agent: AgentItem; version: number }>;
  toolsByName?: ReadonlyMap<string, ToolDefinitionItem>;
}) {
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
      className="rounded-2xl border border-slate-800 bg-slate-900/60 p-6 space-y-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-800 pb-4">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-base font-semibold text-white">
              Plan Revision #{plan.revision}
            </h3>
            <StatusBadge status={plan.status} domain="task" />
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
            <span>
              Provider:{" "}
              <span className="font-mono text-slate-200">
                {plan.planner_provider}
              </span>
            </span>
            <span>&middot;</span>
            <span>
              Model:{" "}
              <span className="font-mono text-slate-200">
                {plan.planner_model || "default"}
              </span>
            </span>
            <span>&middot;</span>
            <span>{formatDateTime(plan.created_at)}</span>
          </div>
        </div>
        <HashChip hash={plan.plan_hash} label="Plan Hash" />
      </div>

      {summary && (
        <div className="space-y-1 text-xs">
          <h4 className="font-semibold uppercase tracking-wide text-slate-400">
            Summary
          </h4>
          <p className="text-sm text-slate-200 whitespace-pre-wrap break-words">
            {summary}
          </p>
        </div>
      )}

      {verificationStrategy && (
        <div className="space-y-1 text-xs">
          <h4 className="font-semibold uppercase tracking-wide text-slate-400">
            Verification Strategy
          </h4>
          <p className="text-slate-300 whitespace-pre-wrap break-words">
            {verificationStrategy}
          </p>
        </div>
      )}

      {validationErrors.length > 0 && (
        <div
          role="alert"
          className="rounded-xl border border-rose-800/70 bg-rose-950/30 p-4 space-y-2 text-xs"
        >
          <h4 className="font-semibold text-rose-200">
            Plan Validation Errors ({validationErrors.length})
          </h4>
          <ul className="list-disc pl-5 space-y-1 text-rose-100/90">
            {validationErrors.map((issue, idx) => {
              const code =
                typeof issue.code === "string" ? issue.code : "VALIDATION_ERROR";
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
                  <span className="font-mono text-rose-300">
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

      {steps.length > 0 && (
        <>
          <StepDependencyView steps={steps} />
          <div className="space-y-2">
            <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-400">
              Planned Steps ({steps.length})
            </h4>
            <StepList
              steps={steps}
              agentsByVersionId={agentsByVersionId}
              toolsByName={toolsByName}
            />
          </div>
        </>
      )}
    </section>
  );
}
