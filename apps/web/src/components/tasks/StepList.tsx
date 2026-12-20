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
}: {
  steps: readonly TaskStepItem[];
  agentsByVersionId?: ReadonlyMap<string, { agent: AgentItem; version: number }>;
  toolsByName?: ReadonlyMap<string, ToolDefinitionItem>;
}) {
  if (!steps.length) {
    return (
      <p className="rounded-xl border border-slate-800 bg-slate-900/40 px-4 py-3 text-xs text-slate-400">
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
        return (
          <li
            key={step.id}
            className="rounded-xl border border-slate-800 bg-slate-900/60 p-4 space-y-3 text-xs"
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded border border-slate-700 bg-slate-950 px-2 py-0.5 font-mono text-[11px] text-slate-300">
                    Step {step.step_order}
                  </span>
                  <h4 className="text-sm font-semibold text-white">
                    {step.title}
                  </h4>
                  <span className="font-mono text-[11px] text-slate-400">
                    ({step.step_key})
                  </span>
                </div>
                {step.description && (
                  <p className="text-slate-300 whitespace-pre-wrap break-words">
                    {step.description}
                  </p>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge status={step.status} domain="step" />
                {toolMeta?.default_risk_class && (
                  <RiskBadge riskClass={toolMeta.default_risk_class} />
                )}
              </div>
            </div>

            <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-lg border border-slate-800/80 bg-slate-950/50 p-2.5">
                <dt className="text-slate-400">Assigned Agent</dt>
                <dd className="mt-0.5 text-slate-100">
                  {matchedAgent ? (
                    <span>
                      {matchedAgent.agent.name}{" "}
                      <span className="font-mono text-[11px] text-slate-400">
                        v{matchedAgent.version}
                      </span>
                    </span>
                  ) : (
                    <span>
                      Task-scoped agent{" "}
                      <span
                        title={step.agent_version_id}
                        className="font-mono text-[11px] text-slate-400"
                      >
                        ({truncateHash(step.agent_version_id, 8, 4)})
                      </span>
                    </span>
                  )}
                </dd>
              </div>
              <div className="rounded-lg border border-slate-800/80 bg-slate-950/50 p-2.5">
                <dt className="text-slate-400">Tool &amp; Target</dt>
                <dd className="mt-0.5 flex flex-wrap items-center gap-1.5 font-mono text-slate-100">
                  <span>
                    {step.tool_name} v{step.tool_version}
                  </span>
                  <span className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-300">
                    {step.execution_target ??
                      toolMeta?.default_target ??
                      "default"}
                  </span>
                </dd>
              </div>
              <div className="rounded-lg border border-slate-800/80 bg-slate-950/50 p-2.5">
                <dt className="text-slate-400">Dependencies</dt>
                <dd className="mt-0.5 font-mono text-slate-200">
                  {step.dependencies.length > 0
                    ? step.dependencies.join(", ")
                    : "None"}
                </dd>
              </div>
              <div className="rounded-lg border border-slate-800/80 bg-slate-950/50 p-2.5">
                <dt className="text-slate-400">Latest Execution</dt>
                <dd className="mt-0.5">
                  {step.latest_execution_id ? (
                    <Link
                      href={`/executions/${encodeURIComponent(step.latest_execution_id)}`}
                      className="font-mono text-cyan-300 hover:underline break-all"
                    >
                      {truncateHash(step.latest_execution_id, 8, 4)}
                    </Link>
                  ) : (
                    <span className="text-slate-500">Not executed</span>
                  )}
                  <span className="ml-2 text-[11px] text-slate-400">
                    (attempt {step.attempt}/{step.max_retries + 1})
                  </span>
                </dd>
              </div>
            </dl>

            {step.expected_output && (
              <p className="text-slate-300">
                <span className="text-slate-400">Expected Output:</span>{" "}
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
