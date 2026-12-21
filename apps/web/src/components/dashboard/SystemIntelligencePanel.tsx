"use client";

import Link from "next/link";
import type { DashboardExecutionsSummary } from "@atlas/shared-types";
import { useShellStatus, type PlatformHealthState } from "@/components/shell";

const HEALTH_META: Record<
  PlatformHealthState,
  { label: string; dotClass: string; textClass: string }
> = {
  checking: {
    label: "Checking",
    dotClass: "bg-[var(--atlas-text-muted)] animate-pulse",
    textClass: "text-[var(--atlas-text-secondary)]",
  },
  operational: {
    label: "Operational",
    dotClass: "bg-[var(--atlas-status-ok)]",
    textClass: "text-[var(--atlas-status-ok)]",
  },
  degraded: {
    label: "Degraded",
    dotClass: "bg-[var(--atlas-status-warn)]",
    textClass: "text-[var(--atlas-status-warn)]",
  },
  offline: {
    label: "Offline",
    dotClass: "bg-[var(--atlas-status-danger)]",
    textClass: "text-[var(--atlas-status-danger)]",
  },
};

function safeCount(record: Record<string, number>, key: string): number {
  const value = record[key];
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

export function SystemIntelligencePanel({
  executions,
  canReadDevices,
}: {
  executions: DashboardExecutionsSummary | null;
  canReadDevices: boolean;
}) {
  const {
    health,
    ready,
    healthState,
    isCheckingHealth,
    devices,
    onlineDevicesCount,
    refreshHealth,
  } = useShellStatus();

  const meta = HEALTH_META[healthState];
  const counts24h = executions?.last_24h_by_status ?? {};
  const completed24h = safeCount(counts24h, "completed");
  const failed24h = safeCount(counts24h, "failed");
  const denied24h = safeCount(counts24h, "denied");
  const timedOut24h = safeCount(counts24h, "timed_out");

  return (
    <section
      aria-label="System intelligence"
      className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)]/85 px-4 py-3.5 sm:px-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2.5">
          {/* Platform Health */}
          <div className="flex items-center gap-2.5">
            <span
              aria-hidden="true"
              className={`h-2 w-2 rounded-full ${meta.dotClass}`}
            />
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-[11px] font-semibold uppercase tracking-wider text-[var(--atlas-text-muted)]">
                System
              </span>
              <span className={`font-mono text-xs font-semibold ${meta.textClass}`}>
                {meta.label}
              </span>
              {health && (
                <span className="font-mono text-[11px] text-[var(--atlas-text-muted)]">
                  API {health.status}
                </span>
              )}
              {ready && (
                <span className="font-mono text-[11px] text-[var(--atlas-text-muted)]">
                  &middot; DB {ready.components.database.status} &middot; Redis{" "}
                  {ready.components.redis.status}
                </span>
              )}
            </div>
          </div>

          {/* Desktop Nodes */}
          {canReadDevices && (
            <Link
              href="/settings"
              className="flex items-center gap-2 text-xs text-[var(--atlas-text-secondary)] transition hover:text-[var(--atlas-text-primary)]"
            >
              <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--atlas-text-muted)]">
                Desktop Nodes
              </span>
              <span className="font-mono font-semibold tabular-nums text-[var(--atlas-text-primary)]">
                {onlineDevicesCount}/{devices.length} online
              </span>
            </Link>
          )}

          {/* Execution Engine 24h */}
          {executions !== null && (
            <Link
              href="/executions"
              className="flex flex-wrap items-center gap-2 text-xs text-[var(--atlas-text-secondary)] transition hover:text-[var(--atlas-text-primary)]"
            >
              <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--atlas-text-muted)]">
                Executions (24h)
              </span>
              <span className="font-mono tabular-nums text-[var(--atlas-text-primary)]">
                {executions.active_total} active &middot; {completed24h} ok &middot;{" "}
                {failed24h} failed
                {denied24h > 0 ? ` · ${denied24h} denied` : ""}
                {timedOut24h > 0 ? ` · ${timedOut24h} timed out` : ""}
              </span>
            </Link>
          )}
        </div>

        <button
          type="button"
          disabled={isCheckingHealth}
          onClick={() => void refreshHealth()}
          className="rounded-md border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-elevated)] px-2.5 py-1 text-[11px] font-medium text-[var(--atlas-text-secondary)] transition hover:border-[var(--atlas-border-strong)] hover:text-[var(--atlas-text-primary)] disabled:opacity-50"
        >
          {isCheckingHealth ? "Checking..." : "Re-check"}
        </button>
      </div>
    </section>
  );
}
