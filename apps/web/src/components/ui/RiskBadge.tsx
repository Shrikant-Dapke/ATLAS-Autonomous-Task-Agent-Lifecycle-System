"use client";

import { getRiskMeta, TONE_BADGE_CLASSES } from "@/lib/status-maps";

export function RiskBadge({ riskClass }: { riskClass: string }) {
  const meta = getRiskMeta(riskClass);
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium whitespace-nowrap ${TONE_BADGE_CLASSES[meta.tone]}`}
    >
      {meta.label} Risk
    </span>
  );
}
