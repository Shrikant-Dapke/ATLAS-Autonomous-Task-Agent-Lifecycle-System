"use client";

import Link from "next/link";
import type {
  ExecutionArtifactItem,
  ExecutionDetailResponse,
} from "@atlas/shared-types";
import { AtlasApiError } from "@/lib/api-client";
import { useAuth } from "@/lib/auth-context";
import { formatDateTime, isApprovalOverduePending } from "@/lib/format";
import { getAvailableExecutionActions } from "@/lib/task-actions";
import { useApiResource } from "@/lib/use-api-resource";
import {
  ErrorState,
  HashChip,
  LoadingState,
  RiskBadge,
  StatusBadge,
} from "@/components/ui";
import { ArtifactList } from "./ArtifactList";
import { ExecutionOverview } from "./ExecutionOverview";
import { InvocationAttempts } from "./InvocationAttempts";
import { PolicyDecisionList } from "./PolicyDecisionList";

export function ExecutionDetailView({ executionId }: { executionId: string }) {
  const { api, user, profile, authedRequest } = useAuth();

  const { data, error, isLoading, isRefreshing, lastUpdatedAt, refetch } =
    useApiResource<ExecutionDetailResponse>(
      (token) => api.getExecutionDetail(token, executionId),
      [executionId],
      {
        enabled: Boolean(user?.id && executionId),
      },
    );

  const isUnavailable =
    !isLoading &&
    error instanceof AtlasApiError &&
    (error.status === 403 || error.status === 404);

  const handleArtifactDownload = async (artifact: ExecutionArtifactItem) => {
    if (!data) return;
    const { blob, filename } = await authedRequest((token) =>
      api.downloadExecutionArtifact(
        token,
        data.execution.id,
        artifact.id,
        artifact.filename,
      ),
    );
    const objectUrl = URL.createObjectURL(blob);
    try {
      const link = document.createElement("a");
      link.href = objectUrl;
      link.download = filename;
      link.rel = "noopener";
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          href="/executions"
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-slate-700 hover:bg-slate-800"
        >
          &larr; Back to Execution Explorer
        </Link>

        <div className="flex flex-wrap items-center gap-3 text-xs text-slate-400">
          {lastUpdatedAt && (
            <span>Updated {formatDateTime(lastUpdatedAt)}</span>
          )}
          <button
            type="button"
            disabled={isRefreshing}
            onClick={() => void refetch()}
            className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50"
          >
            {isRefreshing ? "Refreshing..." : "Refresh"}
          </button>
        </div>
      </div>

      {isLoading && (
        <LoadingState label="Loading execution details..." rows={4} />
      )}

      {isUnavailable && (
        <div
          role="alert"
          className="rounded-2xl border border-slate-800 bg-slate-900/70 p-8 space-y-3"
        >
          <h2 className="text-lg font-semibold text-white">
            Execution Not Available
          </h2>
          <p className="text-sm text-slate-300">
            This execution could not be found or you do not have access to view
            it.
          </p>
          <Link
            href="/executions"
            className="inline-block text-sm font-medium text-cyan-400 hover:underline"
          >
            Return to Execution Explorer
          </Link>
        </div>
      )}

      {!isLoading && !isUnavailable && error !== null && (
        <ErrorState
          error={error}
          title="Unable to load execution"
          onRetry={() => void refetch()}
        />
      )}

      {!isLoading && error === null && data && (() => {
        const hints = getAvailableExecutionActions(
          data.execution,
          user?.id,
          profile?.permissions,
        );
        return (
          <div className="space-y-6">
            <ExecutionOverview
              execution={data.execution}
              currentUserId={user?.id}
              permissions={profile?.permissions}
              onCancel={(payload) =>
                authedRequest((token) =>
                  api.cancelExecution(token, data.execution.id, payload),
                )
              }
              onRetry={() =>
                authedRequest((token) =>
                  api.retryExecution(token, data.execution.id, {}),
                )
              }
              onRequestReapproval={() =>
                authedRequest((token) =>
                  api.requestReapproval(token, data.execution.id, {}),
                )
              }
              onRefresh={() => refetch()}
            />

            <section
              aria-label="Policy Decisions"
              className="rounded-2xl border border-slate-800 bg-slate-900/60 p-6 space-y-4"
            >
              <h2 className="text-base font-semibold text-white">
                Policy Decisions
              </h2>
              <PolicyDecisionList decisions={data.policy_decisions} />
            </section>

            <section
              aria-label="Approval Records"
              className="rounded-2xl border border-slate-800 bg-slate-900/60 p-6 space-y-4"
            >
              <h2 className="text-base font-semibold text-white">
                Approval Records
              </h2>
              {data.approvals.length === 0 ? (
                <p className="rounded-xl border border-slate-800 bg-slate-900/40 px-4 py-3 text-xs text-slate-400">
                  No approval requests recorded for this execution.
                </p>
              ) : (
                <ul className="space-y-3" aria-label="Linked approvals">
                  {data.approvals.map((ap) => {
                    const overdue = isApprovalOverduePending(
                      ap.status,
                      ap.expires_at,
                    );
                    return (
                      <li
                        key={ap.id}
                        className="flex flex-wrap items-start justify-between gap-4 rounded-xl border border-slate-800 bg-slate-900/60 p-4 text-xs"
                      >
                        <div className="space-y-2 min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="rounded border border-slate-700 bg-slate-950 px-2 py-0.5 font-mono text-[11px] font-medium text-slate-200">
                              Request #{ap.request_sequence}
                            </span>
                            <StatusBadge
                              status={ap.status}
                              domain="approval"
                              labelOverride={
                                overdue ? "Expired (awaiting sweep)" : undefined
                              }
                            />
                            <RiskBadge riskClass={ap.risk_class} />
                          </div>
                          <HashChip hash={ap.action_hash} label="Action Hash" />
                          <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-400">
                            <span>
                              Requested: {formatDateTime(ap.requested_at)}
                            </span>
                            {ap.decided_at && (
                              <span>
                                Decided: {formatDateTime(ap.decided_at)}
                              </span>
                            )}
                          </div>
                          {ap.decision_reason && (
                            <p className="text-slate-300 break-words">
                              {ap.decision_reason}
                            </p>
                          )}
                        </div>
                        <Link
                          href={`/approvals/${encodeURIComponent(ap.id)}`}
                          className="shrink-0 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-3 py-1.5 text-xs font-medium text-cyan-200 hover:bg-cyan-500/25"
                        >
                          Inspect Approval
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            <section
              aria-label="Invocation Attempts"
              className="rounded-2xl border border-slate-800 bg-slate-900/60 p-6 space-y-4"
            >
              <h2 className="text-base font-semibold text-white">
                Invocation Attempts
              </h2>
              <InvocationAttempts invocations={data.invocations} />
            </section>

            <section
              aria-label="Artifacts"
              className="rounded-2xl border border-slate-800 bg-slate-900/60 p-6 space-y-4"
            >
              <h2 className="text-base font-semibold text-white">Artifacts</h2>
              <ArtifactList
                artifacts={data.artifacts}
                canDownload={hints.canDownloadArtifacts}
                isForeign={hints.isReadOnlyForeign}
                onDownload={handleArtifactDownload}
              />
            </section>
          </div>
        );
      })()}
    </div>
  );
}
