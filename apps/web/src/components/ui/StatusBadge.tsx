"use client";

import {
  ACTIVE_PULSE_STATUSES,
  getStatusMeta,
  TONE_BADGE_CLASSES,
  TONE_DOT_CLASSES,
} from "@/lib/status-maps";

export function StatusBadge({
  status,
  domain = "task",
  labelOverride,
}: {
  status: string;
  domain?: "task" | "step" | "execution" | "approval";
  labelOverride?: string;
}) {
  const meta = getStatusMeta(status, domain);
  const shouldPulse = ACTIVE_PULSE_STATUSES.has(status) && !labelOverride;
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium tracking-[0.01em] whitespace-nowrap ${TONE_BADGE_CLASSES[meta.tone]}`}
    >
      <span
        aria-hidden="true"
        className={`h-1.5 w-1.5 shrink-0 rounded-full ${TONE_DOT_CLASSES[meta.tone]} ${
          shouldPulse ? "atlas-pulse" : ""
        }`}
      />
      {labelOverride ?? meta.label}
    </span>
  );
}
