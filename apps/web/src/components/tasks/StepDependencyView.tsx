"use client";

import type { TaskStepItem } from "@atlas/shared-types";
import { StatusBadge } from "@/components/ui";

export function StepDependencyView({
  steps,
}: {
  steps: readonly TaskStepItem[];
}) {
  if (!steps.length) {
    return null;
  }

  const ordered = [...steps].sort((a, b) => a.step_order - b.step_order);

  return (
    <div className="space-y-2">
      <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-400">
        Execution Graph Order
      </h4>
      <ol
        aria-label="Step dependency graph"
        className="flex flex-wrap items-stretch gap-2"
      >
        {ordered.map((step, index) => (
          <li key={step.id} className="flex items-center gap-2">
            <div className="rounded-xl border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs space-y-1 min-w-[160px]">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[11px] text-slate-400">
                  #{step.step_order} {step.step_key}
                </span>
                <StatusBadge status={step.status} domain="step" />
              </div>
              <p className="font-medium text-slate-100 truncate max-w-[200px]">
                {step.title}
              </p>
              <div className="flex flex-wrap items-center gap-1 text-[11px] text-slate-400">
                {step.execution_target && (
                  <span className="rounded border border-slate-800 bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                    {step.execution_target}
                  </span>
                )}
                {step.dependencies.length > 0 ? (
                  <span className="text-[10px] text-slate-400">
                    after: {step.dependencies.join(", ")}
                  </span>
                ) : (
                  <span className="text-[10px] text-slate-500">root</span>
                )}
              </div>
            </div>
            {index < ordered.length - 1 && (
              <span
                aria-hidden="true"
                className="text-slate-600 text-sm font-mono"
              >
                &rarr;
              </span>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}
