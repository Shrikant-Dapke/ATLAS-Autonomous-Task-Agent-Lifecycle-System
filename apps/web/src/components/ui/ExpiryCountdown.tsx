"use client";

import { useEffect, useState } from "react";
import { formatCountdown } from "@/lib/format";

/**
 * Live countdown for approval expiry timestamps.
 * Intentionally avoids `aria-live` updates every second to protect screen readers.
 */
export function ExpiryCountdown({
  expiresAt,
  status = "pending",
  onExpire,
}: {
  expiresAt: string;
  status?: string;
  onExpire?: () => void;
}) {
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const isPending = status === "pending";

  useEffect(() => {
    if (!isPending) return;
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, [isPending]);

  const info = formatCountdown(expiresAt, nowMs);

  useEffect(() => {
    if (isPending && info.isExpired && onExpire) {
      onExpire();
    }
  }, [info.isExpired, isPending, onExpire]);

  if (!isPending) {
    return (
      <span className="text-xs text-[var(--atlas-text-muted)]">—</span>
    );
  }

  if (info.isExpired) {
    return (
      <span className="inline-flex items-center rounded-full border border-[var(--atlas-status-danger)]/40 bg-[var(--atlas-status-danger-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--atlas-status-danger)]">
        Expired (awaiting sweep)
      </span>
    );
  }

  return (
    <span
      title={`Expires at ${expiresAt}`}
      className={`atlas-tabular font-mono text-xs font-medium ${
        info.isUrgent
          ? "text-[var(--atlas-status-warn)]"
          : "text-[var(--atlas-text-secondary)]"
      }`}
    >
      {info.label}
    </span>
  );
}
