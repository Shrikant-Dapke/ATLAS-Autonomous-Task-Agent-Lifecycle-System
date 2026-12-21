"use client";

import { AtlasApiError } from "@/lib/api-client";

export function ErrorState({
  error,
  title = "Unable to load data",
  onRetry,
}: {
  error: unknown;
  title?: string;
  onRetry?: () => void;
}) {
  const isApiErr = error instanceof AtlasApiError;
  const message = isApiErr
    ? error.message
    : error instanceof Error
      ? error.message
      : "An unexpected error occurred.";
  const requestId =
    isApiErr && error.requestId !== "unknown" ? error.requestId : null;
  const code = isApiErr ? error.code : null;

  return (
    <div
      role="alert"
      className="rounded-xl border border-[var(--atlas-status-danger)]/40 bg-[var(--atlas-status-danger-soft)] p-5 space-y-2.5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h3 className="text-sm font-semibold text-[var(--atlas-status-danger)]">
            {title}
          </h3>
          <p className="text-sm text-[var(--atlas-text-primary)]">{message}</p>
          {(code || requestId) && (
            <p className="atlas-tabular font-mono text-xs text-[var(--atlas-text-secondary)]">
              {code ? `Code: ${code}` : ""}
              {code && requestId ? " · " : ""}
              {requestId ? `Request ID: ${requestId}` : ""}
            </p>
          )}
        </div>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="rounded-lg border border-[var(--atlas-status-danger)]/45 bg-[var(--atlas-bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--atlas-text-primary)] transition-colors hover:bg-[var(--atlas-bg-elevated)]"
          >
            Retry
          </button>
        )}
      </div>
    </div>
  );
}
