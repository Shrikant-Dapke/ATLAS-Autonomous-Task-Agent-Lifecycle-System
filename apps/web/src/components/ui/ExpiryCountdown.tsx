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
    return <span className="text-xs text-slate-500">—</span>;
  }

  if (info.isExpired) {
    return (
      <span className="inline-flex items-center rounded-full border border-rose-500/40 bg-rose-500/10 px-2 py-0.5 text-xs font-medium text-rose-300">
        Expired (awaiting sweep)
      </span>
    );
  }

  return (
    <span
      title={`Expires at ${expiresAt}`}
      className={`font-mono text-xs font-medium ${
        info.isUrgent ? "text-amber-300" : "text-slate-300"
      }`}
    >
      {info.label}
    </span>
  );
}
