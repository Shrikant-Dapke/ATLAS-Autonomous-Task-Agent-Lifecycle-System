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
  { label: string; dot: string; text: string }
> = {
  idle: { label: "Idle", dot: "bg-slate-500", text: "text-slate-400" },
  connecting: {
    label: "Connecting...",
    dot: "bg-cyan-400 animate-pulse",
    text: "text-cyan-300",
  },
  connected: { label: "Live", dot: "bg-emerald-400", text: "text-emerald-300" },
  reconnecting: {
    label: "Reconnecting...",
    dot: "bg-amber-400 animate-pulse",
    text: "text-amber-300",
  },
  polling: {
    label: "Live updates unavailable — polling",
    dot: "bg-amber-400",
    text: "text-amber-300",
  },
  closed: { label: "Stream closed", dot: "bg-slate-500", text: "text-slate-400" },
  error: { label: "Stream error", dot: "bg-rose-400", text: "text-rose-300" },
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
      className={`inline-flex items-center gap-1.5 rounded-full border border-slate-700 bg-slate-900 px-2.5 py-0.5 text-xs font-medium ${meta.text}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${meta.dot}`} aria-hidden="true" />
      <span>{detail ? `${meta.label} (${detail})` : meta.label}</span>
    </span>
  );
}
