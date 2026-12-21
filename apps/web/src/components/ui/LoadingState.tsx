"use client";

export type LoadingStateVariant =
  | "default"
  | "cards"
  | "table"
  | "detail"
  | "dag";

export function LoadingState({
  label = "Loading...",
  rows = 3,
  variant = "default",
}: {
  label?: string;
  rows?: number;
  variant?: LoadingStateVariant;
}) {
  if (variant === "cards") {
    return (
      <div role="status" aria-live="polite" className="space-y-4">
        <p className="text-xs font-medium text-[var(--atlas-text-muted)]">
          {label}
        </p>
        <div
          aria-hidden="true"
          className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4"
        >
          {Array.from({ length: Math.max(2, Math.min(rows, 8)) }).map(
            (_, idx) => (
              <div
                key={idx}
                className="atlas-surface rounded-xl p-5 space-y-3"
              >
                <div className="atlas-pulse h-3 w-24 rounded bg-[var(--atlas-bg-elevated)]" />
                <div className="atlas-pulse h-7 w-16 rounded bg-[var(--atlas-bg-elevated)]" />
                <div className="atlas-pulse h-3 w-3/4 rounded bg-[var(--atlas-bg-elevated)]" />
              </div>
            ),
          )}
        </div>
      </div>
    );
  }

  if (variant === "table") {
    return (
      <div
        role="status"
        aria-live="polite"
        className="atlas-surface overflow-hidden rounded-xl"
      >
        <div className="border-b border-[var(--atlas-border-subtle)] px-4 py-3">
          <p className="text-xs font-medium text-[var(--atlas-text-muted)]">
            {label}
          </p>
        </div>
        <div
          aria-hidden="true"
          className="divide-y divide-[var(--atlas-border-subtle)]"
        >
          {Array.from({ length: rows }).map((_, idx) => (
            <div key={idx} className="flex items-center gap-4 px-4 py-3.5">
              <div className="atlas-pulse h-4 flex-1 rounded bg-[var(--atlas-bg-elevated)]" />
              <div className="atlas-pulse h-5 w-20 rounded-full bg-[var(--atlas-bg-elevated)]" />
              <div className="atlas-pulse hidden h-4 w-24 rounded bg-[var(--atlas-bg-elevated)] sm:block" />
              <div className="atlas-pulse h-7 w-16 rounded-lg bg-[var(--atlas-bg-elevated)]" />
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (variant === "dag") {
    return (
      <div
        role="status"
        aria-live="polite"
        className="atlas-surface rounded-xl p-5 space-y-4"
      >
        <p className="text-xs font-medium text-[var(--atlas-text-muted)]">
          {label}
        </p>
        <div
          aria-hidden="true"
          className="flex flex-wrap items-center justify-center gap-6 py-4"
        >
          <div className="atlas-pulse h-20 w-44 rounded-xl bg-[var(--atlas-bg-elevated)]" />
          <div className="atlas-pulse h-0.5 w-8 bg-[var(--atlas-border-strong)]" />
          <div className="space-y-3">
            <div className="atlas-pulse h-16 w-44 rounded-xl bg-[var(--atlas-bg-elevated)]" />
            <div className="atlas-pulse h-16 w-44 rounded-xl bg-[var(--atlas-bg-elevated)]" />
          </div>
          <div className="atlas-pulse h-0.5 w-8 bg-[var(--atlas-border-strong)]" />
          <div className="atlas-pulse h-20 w-44 rounded-xl bg-[var(--atlas-bg-elevated)]" />
        </div>
      </div>
    );
  }

  if (variant === "detail") {
    return (
      <div role="status" aria-live="polite" className="space-y-4">
        <p className="text-xs font-medium text-[var(--atlas-text-muted)]">
          {label}
        </p>
        <div aria-hidden="true" className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          <div className="atlas-surface rounded-xl p-5 space-y-3 lg:col-span-2">
            <div className="atlas-pulse h-6 w-2/3 rounded bg-[var(--atlas-bg-elevated)]" />
            <div className="atlas-pulse h-4 w-full rounded bg-[var(--atlas-bg-elevated)]" />
            <div className="atlas-pulse h-4 w-5/6 rounded bg-[var(--atlas-bg-elevated)]" />
            <div className="grid grid-cols-2 gap-3 pt-2">
              <div className="atlas-pulse h-16 rounded-lg bg-[var(--atlas-bg-elevated)]" />
              <div className="atlas-pulse h-16 rounded-lg bg-[var(--atlas-bg-elevated)]" />
            </div>
          </div>
          <div className="atlas-surface rounded-xl p-5 space-y-3">
            {Array.from({ length: Math.max(2, rows) }).map((_, idx) => (
              <div
                key={idx}
                className="atlas-pulse h-10 rounded-lg bg-[var(--atlas-bg-elevated)]"
              />
            ))}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className="atlas-surface rounded-xl p-5 space-y-3"
    >
      <p className="text-xs font-medium text-[var(--atlas-text-muted)]">
        {label}
      </p>
      <div className="space-y-2.5" aria-hidden="true">
        {Array.from({ length: rows }).map((_, idx) => (
          <div
            key={idx}
            className="atlas-pulse h-4 rounded bg-[var(--atlas-bg-elevated)]"
            style={{ width: idx === rows - 1 ? "65%" : "100%" }}
          />
        ))}
      </div>
    </div>
  );
}
