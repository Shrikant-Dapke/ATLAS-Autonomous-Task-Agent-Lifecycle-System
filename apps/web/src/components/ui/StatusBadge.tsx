"use client";

import { getStatusMeta, TONE_BADGE_CLASSES } from "@/lib/status-maps";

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
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium whitespace-nowrap ${TONE_BADGE_CLASSES[meta.tone]}`}
    >
      {labelOverride ?? meta.label}
    </span>
  );
}
