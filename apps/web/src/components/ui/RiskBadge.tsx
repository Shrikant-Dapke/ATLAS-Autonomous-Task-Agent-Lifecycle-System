"use client";

import {
  getRiskMeta,
  TONE_BADGE_CLASSES,
  TONE_DOT_CLASSES,
} from "@/lib/status-maps";

export function RiskBadge({ riskClass }: { riskClass: string }) {
  const meta = getRiskMeta(riskClass);
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium tracking-[0.01em] whitespace-nowrap ${TONE_BADGE_CLASSES[meta.tone]}`}
    >
      <span
        aria-hidden="true"
        className={`h-1.5 w-1.5 shrink-0 rounded-full ${TONE_DOT_CLASSES[meta.tone]}`}
      />
      {meta.label} Risk
    </span>
  );
}
