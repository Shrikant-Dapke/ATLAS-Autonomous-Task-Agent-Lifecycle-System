"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useAuth } from "@/lib/auth-context";
import { formatDateTime } from "@/lib/format";
import { hasPermission } from "@/lib/validation";
import { useShellStatus, type PlatformHealthState } from "./ShellStatusContext";

const STATE_META: Record<
  PlatformHealthState,
  { label: string; dot: string; text: string; ring: string }
> = {
  checking: {
    label: "Checking",
    dot: "bg-[var(--atlas-text-muted)] atlas-pulse",
    text: "text-[var(--atlas-text-secondary)]",
    ring: "border-[var(--atlas-border-subtle)]",
  },
  operational: {
    label: "Operational",
    dot: "bg-[var(--atlas-status-ok)]",
    text: "text-[var(--atlas-status-ok)]",
    ring: "border-[var(--atlas-status-ok)]/30",
  },
  degraded: {
    label: "Degraded",
    dot: "bg-[var(--atlas-status-warn)] atlas-pulse",
    text: "text-[var(--atlas-status-warn)]",
    ring: "border-[var(--atlas-status-warn)]/35",
  },
  offline: {
    label: "Offline",
    dot: "bg-[var(--atlas-status-danger)]",
    text: "text-[var(--atlas-status-danger)]",
    ring: "border-[var(--atlas-status-danger)]/35",
  },
};

function ComponentRow({
  label,
  status,
  detail,
}: {
  label: string;
  status: string;
  detail?: string | null;
}) {
  const isOk = status === "ok" || status === "ready";
  return (
    <div className="flex items-center justify-between gap-3 rounded-lg border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] px-3 py-2 text-xs">
      <div className="min-w-0">
        <p className="font-medium text-[var(--atlas-text-primary)]">{label}</p>
        {detail && (
          <p className="truncate text-[11px] text-[var(--atlas-text-muted)]">
            {detail}
          </p>
        )}
      </div>
      <span
        className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 font-mono text-[11px] font-medium ${
          isOk
            ? "border-[var(--atlas-status-ok)]/35 bg-[var(--atlas-status-ok-soft)] text-[var(--atlas-status-ok)]"
            : "border-[var(--atlas-status-danger)]/35 bg-[var(--atlas-status-danger-soft)] text-[var(--atlas-status-danger)]"
        }`}
      >
        <span
          aria-hidden="true"
          className={`h-1.5 w-1.5 rounded-full ${
            isOk
              ? "bg-[var(--atlas-status-ok)]"
              : "bg-[var(--atlas-status-danger)]"
          }`}
        />
        {status}
      </span>
    </div>
  );
}

export function SystemStatusPill() {
  const auth = useAuth();
  const canReadDevices = hasPermission(
    auth?.profile?.permissions,
    "devices:manage:own",
  );
  const {
    health,
    ready,
    healthState,
    healthError,
    isCheckingHealth,
    lastHealthCheckAt,
    devices,
    onlineDevicesCount,
    refreshHealth,
  } = useShellStatus();

  const [open, setOpen] = useState(false);
  const popoverId = useId();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    const onPointerDown = (event: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setOpen(false);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    document.addEventListener("mousedown", onPointerDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("mousedown", onPointerDown);
    };
  }, [open]);

  const meta = STATE_META[healthState];

  return (
    <div ref={containerRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={open}
        aria-controls={popoverId}
        aria-label={`Platform health — ${meta.label}`}
        onClick={() => setOpen((prev) => !prev)}
        className={`inline-flex items-center gap-2 rounded-full border bg-[var(--atlas-bg-surface)] px-2.5 py-1.5 text-xs font-medium transition-colors hover:bg-[var(--atlas-bg-elevated)] ${meta.ring}`}
      >
        <span
          aria-hidden="true"
          className={`h-2 w-2 rounded-full ${meta.dot}`}
        />
        <span className={`hidden sm:inline ${meta.text}`}>{meta.label}</span>
        {auth?.user && canReadDevices && devices.length > 0 && (
          <span className="atlas-tabular hidden md:inline border-l border-[var(--atlas-border-subtle)] pl-2 font-mono text-[11px] text-[var(--atlas-text-muted)]">
            {onlineDevicesCount}/{devices.length} dev
          </span>
        )}
      </button>

      {open && (
        <div
          id={popoverId}
          role="region"
          aria-label="Platform health details"
          className="atlas-fade-in absolute right-0 top-full z-50 mt-2 w-80 max-w-[calc(100vw-2rem)] rounded-2xl border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-elevated)] p-4 shadow-[var(--atlas-shadow-elevated)] space-y-3"
        >
          <div className="flex items-start justify-between gap-2">
            <div>
              <h3 className="text-xs font-semibold tracking-wide text-[var(--atlas-text-primary)]">
                Platform Health
              </h3>
              <p className="text-[11px] text-[var(--atlas-text-muted)]">
                {health
                  ? `${health.service} v${health.version} · ${health.environment}`
                  : healthError ?? "Checking backend connectivity..."}
              </p>
            </div>
            <span
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${meta.ring} ${meta.text}`}
            >
              {meta.label}
            </span>
          </div>

          <div className="space-y-2">
            <ComponentRow
              label="Backend API"
              status={health ? health.status : healthError ? "offline" : "unknown"}
              detail={health ? "Liveness probe /api/v1/health" : healthError}
            />
            <ComponentRow
              label="PostgreSQL"
              status={ready?.components.database.status ?? "unknown"}
              detail={ready?.components.database.detail ?? "Transactional store"}
            />
            <ComponentRow
              label="Redis"
              status={ready?.components.redis.status ?? "unknown"}
              detail={ready?.components.redis.detail ?? "Queue & realtime bus"}
            />
            {auth?.user && canReadDevices && (
              <ComponentRow
                label="Desktop Bridge Devices"
                status={onlineDevicesCount > 0 ? "ok" : "offline"}
                detail={
                  devices.length > 0
                    ? `${onlineDevicesCount} of ${devices.length} enrolled device${devices.length === 1 ? "" : "s"} online`
                    : "No desktop devices enrolled yet"
                }
              />
            )}
          </div>

          <div className="flex items-center justify-between gap-2 border-t border-[var(--atlas-border-subtle)] pt-3 text-[11px] text-[var(--atlas-text-muted)]">
            <span className="atlas-tabular truncate">
              {lastHealthCheckAt
                ? `Checked ${formatDateTime(lastHealthCheckAt)}`
                : "Not checked yet"}
            </span>
            <button
              type="button"
              disabled={isCheckingHealth}
              onClick={() => void refreshHealth()}
              className="shrink-0 rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] px-2.5 py-1 font-medium text-[var(--atlas-text-primary)] transition-colors hover:bg-[var(--atlas-bg-canvas)] disabled:opacity-50"
            >
              {isCheckingHealth ? "Checking..." : "Re-check"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
