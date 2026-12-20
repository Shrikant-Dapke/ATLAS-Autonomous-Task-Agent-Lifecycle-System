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
  const requestId = isApiErr && error.requestId !== "unknown" ? error.requestId : null;
  const code = isApiErr ? error.code : null;

  return (
    <div
      role="alert"
      className="rounded-xl border border-rose-800/70 bg-rose-950/30 p-5 space-y-2.5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h3 className="text-sm font-semibold text-rose-200">{title}</h3>
          <p className="text-sm text-rose-100/90">{message}</p>
          {(code || requestId) && (
            <p className="text-xs text-rose-300/80 font-mono">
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
            className="rounded-lg border border-rose-700/80 bg-rose-950/60 px-3 py-1.5 text-xs font-medium text-rose-100 hover:bg-rose-900/60"
          >
            Retry
          </button>
        )}
      </div>
    </div>
  );
}
