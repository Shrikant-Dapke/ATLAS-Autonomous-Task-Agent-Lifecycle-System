"use client";

export function LoadingState({
  label = "Loading...",
  rows = 3,
}: {
  label?: string;
  rows?: number;
}) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="rounded-xl border border-slate-800 bg-slate-900/50 p-5 space-y-3"
    >
      <p className="text-xs font-medium text-slate-400">{label}</p>
      <div className="space-y-2.5" aria-hidden="true">
        {Array.from({ length: rows }).map((_, idx) => (
          <div
            key={idx}
            className="h-4 animate-pulse rounded bg-slate-800/80"
            style={{ width: idx === rows - 1 ? "65%" : "100%" }}
          />
        ))}
      </div>
    </div>
  );
}
