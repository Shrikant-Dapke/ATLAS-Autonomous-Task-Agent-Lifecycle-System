"use client";

import Link from "next/link";
import { useState } from "react";
import type { MemoryItem } from "@atlas/shared-types";
import { useToast } from "@/components/shell";
import {
  EmptyState,
  ErrorState,
  LoadingState,
  Pagination,
} from "@/components/ui";
import { useAuth } from "@/lib/auth-context";
import { formatDateTime } from "@/lib/format";
import { useApiResource } from "@/lib/use-api-resource";
import {
  ClassificationBadge,
  MemoryStatusBadge,
  TrustLevelBadge,
} from "./MemoryBadge";

const PAGE_SIZE = 15;

export function ProposedQueuePanel({
  canWrite,
  onMutated,
}: {
  canWrite: boolean;
  onMutated?: () => void;
}) {
  const { api, user, authedRequest } = useAuth();
  const { pushToast } = useToast();
  const [offset, setOffset] = useState(0);
  const [busyIds, setBusyIds] = useState<Record<string, "approve" | "reject">>({});

  const { data, error, isLoading, refetch } = useApiResource(
    (token) =>
      api.listMemories(token, {
        status: "proposed",
        limit: PAGE_SIZE,
        offset,
      }),
    [user?.id, offset],
    { enabled: Boolean(user?.id) },
  );

  const handleDecision = async (
    item: MemoryItem,
    decision: "approve" | "reject",
  ) => {
    if (!canWrite || busyIds[item.id]) return;
    setBusyIds((prev) => ({ ...prev, [item.id]: decision }));
    try {
      if (decision === "approve") {
        await authedRequest((token) => api.approveMemory(token, item.id));
        pushToast({
          tone: "success",
          title: "Memory approved",
          description: "Promoted to active memory for future missions.",
        });
      } else {
        await authedRequest((token) => api.rejectMemory(token, item.id));
        pushToast({
          tone: "info",
          title: "Candidate rejected",
          description: "Will not be used during task planning.",
        });
      }
      await refetch();
      onMutated?.();
    } catch (err) {
      pushToast({
        tone: "error",
        title:
          decision === "approve"
            ? "Could not approve memory"
            : "Could not reject memory",
        description: err instanceof Error ? err.message : "Please retry.",
      });
    } finally {
      setBusyIds((prev) => {
        const next = { ...prev };
        delete next[item.id];
        return next;
      });
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-amber-500/35 bg-amber-500/10 px-4 py-3 text-xs leading-relaxed text-amber-900 dark:text-amber-200">
        <strong>Human Governance Gate:</strong> Inferred memory candidates
        extracted from completed missions stay quarantined here and are{" "}
        <strong>never injected into agent planning</strong> until you explicitly
        approve them.
      </div>

      {isLoading ? (
        <LoadingState label="Loading proposed review queue..." />
      ) : error ? (
        <ErrorState
          title="Could not load review queue"
          error={error}
          onRetry={() => void refetch()}
        />
      ) : !data || data.items.length === 0 ? (
        <EmptyState
          title="Review queue is clear"
          description="No inferred memory candidates are waiting for review. Extract memories from a completed mission to populate candidates here."
        />
      ) : (
        <div className="space-y-3">
          {data.items.map((item) => {
            const busy = busyIds[item.id];
            return (
              <article
                key={item.id}
                className="min-w-0 rounded-2xl border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <h3 className="text-sm font-semibold text-[var(--atlas-text-primary)] break-words">
                        {item.title || `${item.memory_type} candidate`}
                      </h3>
                      <MemoryStatusBadge status={item.status} />
                      <TrustLevelBadge level={item.trust_level} />
                      <ClassificationBadge
                        classification={item.data_classification}
                      />
                      <span className="rounded-full border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] px-2 py-0.5 font-mono text-[10px] text-[var(--atlas-text-secondary)]">
                        {Math.round(item.confidence * 100)}% confidence
                      </span>
                    </div>
                    <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-[var(--atlas-text-secondary)]">
                      {item.content}
                    </p>
                  </div>

                  {canWrite && (
                    <div className="flex shrink-0 items-center gap-2">
                      <button
                        type="button"
                        disabled={Boolean(busy)}
                        onClick={() => void handleDecision(item, "reject")}
                        className="rounded-lg border border-rose-500/35 px-3 py-1.5 text-xs font-medium text-rose-700 transition hover:bg-rose-500/10 disabled:opacity-50 dark:text-rose-300"
                      >
                        {busy === "reject" ? "Rejecting..." : "Reject"}
                      </button>
                      <button
                        type="button"
                        disabled={Boolean(busy)}
                        onClick={() => void handleDecision(item, "approve")}
                        className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-50"
                      >
                        {busy === "approve" ? "Approving..." : "Approve"}
                      </button>
                    </div>
                  )}
                </div>

                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--atlas-border-subtle)] pt-2.5 text-[11px] text-[var(--atlas-text-muted)]">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono uppercase">{item.memory_type}</span>
                    {item.source_task_id && (
                      <Link
                        href={`/tasks/${encodeURIComponent(item.source_task_id)}`}
                        className="font-mono text-[var(--atlas-accent-primary)] hover:underline"
                      >
                        Source Mission &rarr;
                      </Link>
                    )}
                    {item.tags.map((tag) => (
                      <span
                        key={tag}
                        className="rounded-md border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] px-1.5 py-0.5 font-mono text-[10px]"
                      >
                        #{tag}
                      </span>
                    ))}
                  </div>
                  <span className="font-mono tabular-nums">
                    {formatDateTime(item.created_at)}
                  </span>
                </div>
              </article>
            );
          })}

          <Pagination
            total={data.total}
            limit={PAGE_SIZE}
            offset={offset}
            onPageChange={setOffset}
          />
        </div>
      )}
    </div>
  );
}
