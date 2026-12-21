"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import type {
  AgentItem,
  ApprovalItem,
  ExecutionDetailResponse,
  TaskDetailResponse,
} from "@atlas/shared-types";
import { AtlasApiError } from "@/lib/api-client";
import { useAuth } from "@/lib/auth-context";
import { formatDateTime } from "@/lib/format";
import { useApiResource } from "@/lib/use-api-resource";
import { hasPermission } from "@/lib/validation";
import { PolicyDecisionList } from "@/components/executions/PolicyDecisionList";
import { ErrorState, LoadingState } from "@/components/ui";
import { ApprovalSummaryCard } from "./ApprovalSummaryCard";
import { DecisionPanel } from "./DecisionPanel";

interface ApprovalDetailBundle {
  approval: ApprovalItem;
  executionDetail: ExecutionDetailResponse | null;
  taskDetail: TaskDetailResponse | null;
  agentLabel: string | null;
  secondaryNotice: string | null;
}

function resolveAgentLabel(
  agents: readonly AgentItem[],
  agentVersionId: string | null | undefined,
): string | null {
  if (!agentVersionId) return null;
  for (const agent of agents) {
    if (agent.latest_version?.id === agentVersionId) {
      return `${agent.name} v${agent.latest_version.version}`;
    }
    const ver = agent.versions.find((v) => v.id === agentVersionId);
    if (ver) {
      return `${agent.name} v${ver.version}`;
    }
  }
  return null;
}

export function ApprovalDetailView({ approvalId }: { approvalId: string }) {
  const { api, user, profile, authedRequest } = useAuth();

  const canReadExecutions = hasPermission(
    profile?.permissions,
    "executions:read:own",
  );
  const canReadTasks = hasPermission(profile?.permissions, "tasks:read:own");
  const canReadAgents = hasPermission(profile?.permissions, "agents:read");

  const { data, error, isLoading, isRefreshing, lastUpdatedAt, refetch } =
    useApiResource<ApprovalDetailBundle>(
      async (token) => {
        const approval = await api.getApproval(token, approvalId);

        let executionDetail: ExecutionDetailResponse | null = null;
        let taskDetail: TaskDetailResponse | null = null;
        let agentLabel: string | null = null;
        const notices: string[] = [];

        if (canReadExecutions) {
          try {
            executionDetail = await api.getExecutionDetail(
              token,
              approval.execution_id,
            );
          } catch (err) {
            if (err instanceof AtlasApiError && err.status === 401) {
              throw err;
            }
            notices.push(
              "Linked execution and policy decision details could not be loaded.",
            );
          }
        } else {
          notices.push(
            "Linked execution and policy decision details require executions:read:own permission.",
          );
        }

        if (executionDetail?.execution.task_id) {
          if (canReadTasks) {
            try {
              taskDetail = await api.getTaskDetail(
                token,
                executionDetail.execution.task_id,
              );
            } catch (err) {
              if (err instanceof AtlasApiError && err.status === 401) {
                throw err;
              }
              notices.push("Associated task details could not be loaded.");
            }
          } else {
            notices.push(
              "Associated task details require tasks:read:own permission.",
            );
          }
        }

        if (
          executionDetail?.execution.agent_version_id &&
          canReadAgents &&
          typeof api.listAgents === "function"
        ) {
          try {
            const agents = await api.listAgents(token);
            agentLabel = resolveAgentLabel(
              agents,
              executionDetail.execution.agent_version_id,
            );
          } catch (err) {
            if (err instanceof AtlasApiError && err.status === 401) {
              throw err;
            }
          }
        }

        return {
          approval,
          executionDetail,
          taskDetail,
          agentLabel,
          secondaryNotice: notices.length > 0 ? notices.join(" ") : null,
        };
      },
      [approvalId, canReadExecutions, canReadTasks, canReadAgents],
      {
        enabled: Boolean(user?.id && approvalId),
      },
    );

  const [isLocallyExpired, setIsLocallyExpired] = useState(false);

  useEffect(() => {
    setIsLocallyExpired(false);
  }, [approvalId, data?.approval.status, data?.approval.expires_at]);

  const handleExpire = useCallback(() => {
    setIsLocallyExpired(true);
  }, []);

  const isUnavailable =
    !isLoading &&
    error instanceof AtlasApiError &&
    (error.status === 403 || error.status === 404);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          href="/approvals"
          className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--atlas-text-primary)] transition-colors hover:border-[var(--atlas-border-strong)] hover:bg-[var(--atlas-bg-elevated)]"
        >
          &larr; Back to Approval Center
        </Link>

        <div className="flex flex-wrap items-center gap-3 text-xs text-[var(--atlas-text-muted)]">
          {lastUpdatedAt && (
            <span className="tabular-nums">
              Updated {formatDateTime(lastUpdatedAt)}
            </span>
          )}
          <button
            type="button"
            disabled={isRefreshing}
            onClick={() => void refetch()}
            className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--atlas-text-primary)] transition-colors hover:bg-[var(--atlas-bg-elevated)] disabled:opacity-50"
          >
            {isRefreshing ? "Refreshing..." : "Refresh"}
          </button>
        </div>
      </div>

      {isLoading && <LoadingState label="Loading approval details..." rows={4} />}

      {isUnavailable && (
        <div
          role="alert"
          className="rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-8 space-y-3"
        >
          <h2 className="text-lg font-semibold text-[var(--atlas-text-primary)]">
            Approval Not Available
          </h2>
          <p className="text-sm text-[var(--atlas-text-secondary)]">
            This approval request could not be found or you do not have access to
            view it.
          </p>
          <Link
            href="/approvals"
            className="inline-block text-sm font-medium text-[var(--atlas-accent-primary)] hover:underline"
          >
            Return to Approval Center
          </Link>
        </div>
      )}

      {!isLoading && !isUnavailable && error !== null && (
        <ErrorState
          error={error}
          title="Unable to load approval"
          onRetry={() => void refetch()}
        />
      )}

      {!isLoading && error === null && data && (
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_400px] xl:items-start">
          {/* Primary contextual review column */}
          <div className="space-y-6 min-w-0">
            <ApprovalSummaryCard
              approval={data.approval}
              executionDetail={data.executionDetail}
              taskDetail={data.taskDetail}
              secondaryNotice={data.secondaryNotice}
              isLocallyExpired={isLocallyExpired}
              onExpire={handleExpire}
              agentLabel={data.agentLabel}
            />

            <section
              aria-label="Policy Decisions"
              className="rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-5 sm:p-6 space-y-4"
            >
              <div>
                <h2 className="text-base font-semibold text-[var(--atlas-text-primary)]">
                  Policy Decisions
                </h2>
                <p className="mt-0.5 text-xs text-[var(--atlas-text-muted)]">
                  Deterministic policy evaluations and reason codes explaining why
                  this gate triggered.
                </p>
              </div>
              {data.executionDetail ? (
                <PolicyDecisionList
                  decisions={data.executionDetail.policy_decisions}
                />
              ) : (
                <p className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/50 px-4 py-3 text-xs text-[var(--atlas-text-muted)]">
                  Policy decisions are unavailable because linked execution details
                  could not be loaded.
                </p>
              )}
            </section>
          </div>

          {/* Sticky authoritative DecisionPanel column */}
          <div className="xl:sticky xl:top-20 min-w-0">
            <DecisionPanel
              approval={data.approval}
              currentUserId={user?.id}
              permissions={profile?.permissions}
              isLocallyExpired={isLocallyExpired}
              onApprove={(payload) =>
                authedRequest((token) =>
                  api.approveAction(token, data.approval.id, payload),
                )
              }
              onReject={(payload) =>
                authedRequest((token) =>
                  api.rejectAction(token, data.approval.id, payload),
                )
              }
              onCancel={(payload) =>
                authedRequest((token) =>
                  api.cancelApproval(token, data.approval.id, payload),
                )
              }
              onRefresh={() => refetch()}
            />
          </div>
        </div>
      )}
    </div>
  );
}
