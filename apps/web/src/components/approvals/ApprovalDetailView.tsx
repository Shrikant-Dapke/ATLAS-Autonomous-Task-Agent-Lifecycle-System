"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import type {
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
  secondaryNotice: string | null;
}

export function ApprovalDetailView({ approvalId }: { approvalId: string }) {
  const { api, user, profile, authedRequest } = useAuth();

  const canReadExecutions = hasPermission(
    profile?.permissions,
    "executions:read:own",
  );
  const canReadTasks = hasPermission(profile?.permissions, "tasks:read:own");

  const { data, error, isLoading, isRefreshing, lastUpdatedAt, refetch } =
    useApiResource<ApprovalDetailBundle>(
      async (token) => {
        const approval = await api.getApproval(token, approvalId);

        let executionDetail: ExecutionDetailResponse | null = null;
        let taskDetail: TaskDetailResponse | null = null;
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

        return {
          approval,
          executionDetail,
          taskDetail,
          secondaryNotice: notices.length > 0 ? notices.join(" ") : null,
        };
      },
      [approvalId, canReadExecutions, canReadTasks],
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
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-slate-700 hover:bg-slate-800"
        >
          &larr; Back to Approval Center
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

      {isLoading && <LoadingState label="Loading approval details..." rows={4} />}

      {isUnavailable && (
        <div
          role="alert"
          className="rounded-2xl border border-slate-800 bg-slate-900/70 p-8 space-y-3"
        >
          <h2 className="text-lg font-semibold text-white">
            Approval Not Available
          </h2>
          <p className="text-sm text-slate-300">
            This approval request could not be found or you do not have access to
            view it.
          </p>
          <Link
            href="/approvals"
            className="inline-block text-sm font-medium text-cyan-400 hover:underline"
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
        <div className="space-y-6">
          <ApprovalSummaryCard
            approval={data.approval}
            executionDetail={data.executionDetail}
            taskDetail={data.taskDetail}
            secondaryNotice={data.secondaryNotice}
            isLocallyExpired={isLocallyExpired}
            onExpire={handleExpire}
          />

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

          <section
            aria-label="Policy Decisions"
            className="rounded-2xl border border-slate-800 bg-slate-900/60 p-6 space-y-4"
          >
            <h2 className="text-base font-semibold text-white">
              Policy Decisions
            </h2>
            {data.executionDetail ? (
              <PolicyDecisionList
                decisions={data.executionDetail.policy_decisions}
              />
            ) : (
              <p className="rounded-xl border border-slate-800 bg-slate-950/40 px-4 py-3 text-xs text-slate-400">
                Policy decisions are unavailable because linked execution details
                could not be loaded.
              </p>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
