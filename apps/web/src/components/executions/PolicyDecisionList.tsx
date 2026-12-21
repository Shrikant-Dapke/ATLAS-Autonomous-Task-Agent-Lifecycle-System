"use client";

import type { PolicyDecisionItem } from "@atlas/shared-types";
import { describePolicyReasonCode } from "@/components/approvals/policy-reasons";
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
      <p className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/50 px-4 py-3 text-xs text-[var(--atlas-text-muted)]">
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
            className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/60 p-4 space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${TONE_BADGE_CLASSES[meta.tone]}`}
                >
                  {meta.label}
                </span>
                <RiskBadge riskClass={decision.risk_class} />
                <span className="rounded-md border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] px-2 py-0.5 font-mono text-[11px] text-[var(--atlas-text-primary)]">
                  {decision.resolved_target}
                </span>
                <span className="text-[11px] text-[var(--atlas-text-muted)]">
                  Policy {decision.policy_version}
                </span>
              </div>
              <time
                dateTime={decision.created_at}
                className="text-xs tabular-nums text-[var(--atlas-text-muted)]"
              >
                {formatDateTime(decision.created_at)}
              </time>
            </div>

            {decision.reason_codes.length > 0 && (
              <div className="space-y-2">
                <p className="text-[11px] font-medium uppercase tracking-wider text-[var(--atlas-text-muted)]">
                  Reason Codes
                </p>
                <ul className="space-y-1.5">
                  {decision.reason_codes.map((code, idx) => {
                    const info = describePolicyReasonCode(code);
                    return (
                      <li
                        key={`${decision.id}-${code}-${idx}`}
                        className="flex flex-col gap-1 rounded-lg border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] px-3 py-2 sm:flex-row sm:items-start sm:justify-between sm:gap-3"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-xs font-medium text-[var(--atlas-text-primary)]">
                              {info.label}
                            </span>
                            <span
                              className={`inline-flex items-center rounded border px-1.5 py-0.5 font-mono text-[10px] ${TONE_BADGE_CLASSES[info.tone]}`}
                            >
                              {code}
                            </span>
                          </div>
                          <p className="text-[11px] text-[var(--atlas-text-secondary)]">
                            {info.description}
                          </p>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <HashChip hash={decision.action_hash} label="Policy Hash" />
            </div>

            <JsonTextViewer
              data={decision.context_snapshot_json}
              title="Policy Context Snapshot"
              defaultExpanded={false}
              showSensitiveNotice={false}
              emptyLabel="No policy context snapshot recorded."
            />
          </li>
        );
      })}
    </ul>
  );
}
