"use client";

export type StreamConnectionState =
  | "idle"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "polling"
  | "closed"
  | "error";

const STATE_STYLES: Record<
  StreamConnectionState,
  { label: string; dot: string; text: string; border: string }
> = {
  idle: {
    label: "Idle",
    dot: "bg-[var(--atlas-text-muted)]",
    text: "text-[var(--atlas-text-secondary)]",
    border: "border-[var(--atlas-border-subtle)]",
  },
  connecting: {
    label: "Connecting...",
    dot: "bg-[var(--atlas-accent-primary)] atlas-pulse",
    text: "text-[var(--atlas-accent-primary)]",
    border: "border-[var(--atlas-accent-primary)]/35",
  },
  connected: {
    label: "Live",
    dot: "bg-[var(--atlas-status-ok)] atlas-pulse",
    text: "text-[var(--atlas-status-ok)]",
    border: "border-[var(--atlas-status-ok)]/35",
  },
  reconnecting: {
    label: "Reconnecting...",
    dot: "bg-[var(--atlas-status-warn)] atlas-pulse",
    text: "text-[var(--atlas-status-warn)]",
    border: "border-[var(--atlas-status-warn)]/35",
  },
  polling: {
    label: "Live updates unavailable — polling",
    dot: "bg-[var(--atlas-status-warn)]",
    text: "text-[var(--atlas-status-warn)]",
    border: "border-[var(--atlas-status-warn)]/35",
  },
  closed: {
    label: "Stream closed",
    dot: "bg-[var(--atlas-text-muted)]",
    text: "text-[var(--atlas-text-secondary)]",
    border: "border-[var(--atlas-border-subtle)]",
  },
  error: {
    label: "Stream error",
    dot: "bg-[var(--atlas-status-danger)]",
    text: "text-[var(--atlas-status-danger)]",
    border: "border-[var(--atlas-status-danger)]/35",
  },
};

export function ConnectionIndicator({
  state,
  detail,
}: {
  state: StreamConnectionState;
  detail?: string | null;
}) {
  const meta = STATE_STYLES[state];
  return (
    <span
      role="status"
      aria-live="polite"
      className={`inline-flex items-center gap-1.5 rounded-full border bg-[var(--atlas-bg-surface)] px-2.5 py-0.5 text-[11px] font-medium ${meta.border} ${meta.text}`}
    >
      <span
        className={`h-1.5 w-1.5 rounded-full ${meta.dot}`}
        aria-hidden="true"
      />
      <span>{detail ? `${meta.label} (${detail})` : meta.label}</span>
    </span>
  );
}
