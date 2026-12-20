"use client";

import type { PolicyDecisionItem } from "@atlas/shared-types";
import { formatDateTime } from "@/lib/format";
import { POLICY_DECISION_META, TONE_BADGE_CLASSES } from "@/lib/status-maps";
import { HashChip, JsonTextViewer, RiskBadge } from "@/components/ui";

export function PolicyDecisionList({
  decisions,
}: {
  decisions: readonly PolicyDecisionItem[];
}) {
  if (!decisions.length) {
    return (
      <p className="rounded-xl border border-slate-800 bg-slate-900/40 px-4 py-3 text-xs text-slate-400">
        No policy decisions recorded yet.
      </p>
    );
  }

  return (
    <ul className="space-y-3" aria-label="Policy decisions">
      {decisions.map((decision) => {
        const meta = POLICY_DECISION_META[decision.decision] ?? {
          label: decision.decision,
          tone: "neutral" as const,
        };
        return (
          <li
            key={decision.id}
            className="rounded-xl border border-slate-800 bg-slate-900/60 p-4 space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${TONE_BADGE_CLASSES[meta.tone]}`}
                >
                  {meta.label}
                </span>
                <RiskBadge riskClass={decision.risk_class} />
                <span className="rounded border border-slate-700 bg-slate-950 px-2 py-0.5 font-mono text-[11px] text-slate-300">
                  {decision.resolved_target}
                </span>
                <span className="text-[11px] text-slate-400">
                  Policy {decision.policy_version}
                </span>
              </div>
              <time
                dateTime={decision.created_at}
                className="text-xs text-slate-400"
              >
                {formatDateTime(decision.created_at)}
              </time>
            </div>

            {decision.reason_codes.length > 0 && (
              <div className="space-y-1">
                <p className="text-[11px] font-medium uppercase tracking-wide text-slate-400">
                  Reason Codes
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {decision.reason_codes.map((code, idx) => (
                    <span
                      key={`${decision.id}-${code}-${idx}`}
                      className="rounded border border-slate-700/90 bg-slate-950 px-2 py-0.5 font-mono text-[11px] text-slate-200"
                    >
                      {code}
                    </span>
                  ))}
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <HashChip hash={decision.action_hash} label="Policy Hash" />
            </div>

            <JsonTextViewer
              data={decision.context_snapshot_json}
              title="Policy Context Snapshot"
              defaultExpanded={false}
              emptyLabel="No policy context snapshot recorded."
            />
          </li>
        );
      })}
    </ul>
  );
}
