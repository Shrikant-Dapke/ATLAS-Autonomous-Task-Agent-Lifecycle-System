"use client";

import type {
  EmbeddingStatus,
  IndexingStatus,
  MemoryStatus,
  MemoryTrustLevel,
} from "@atlas/shared-types";

const PILL_BASE =
  "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wide whitespace-nowrap";

const MEMORY_STATUS_STYLES: Record<string, string> = {
  active: "border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  proposed: "border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300",
  rejected: "border-rose-500/35 bg-rose-500/10 text-rose-700 dark:text-rose-300",
  archived:
    "border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-elevated)] text-[var(--atlas-text-secondary)]",
  expired:
    "border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] text-[var(--atlas-text-muted)]",
};

const TRUST_STYLES: Record<string, string> = {
  verified: "border-cyan-500/35 bg-cyan-500/10 text-cyan-800 dark:text-cyan-300",
  system_recorded: "border-indigo-500/35 bg-indigo-500/10 text-indigo-800 dark:text-indigo-300",
  inferred: "border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-300",
};

const INDEXING_STYLES: Record<string, string> = {
  pending: "border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-300",
  indexing: "border-cyan-500/35 bg-cyan-500/10 text-cyan-800 dark:text-cyan-300",
  ready: "border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  ready_lexical_only:
    "border-indigo-500/35 bg-indigo-500/10 text-indigo-800 dark:text-indigo-300",
  failed: "border-rose-500/35 bg-rose-500/10 text-rose-700 dark:text-rose-300",
};

const CLASSIFICATION_STYLES: Record<string, string> = {
  public:
    "border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-elevated)] text-[var(--atlas-text-secondary)]",
  internal: "border-cyan-500/30 bg-cyan-500/10 text-cyan-800 dark:text-cyan-300",
  confidential: "border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300",
  local_private: "border-rose-500/40 bg-rose-500/10 text-rose-800 dark:text-rose-300",
};

const EMBEDDING_LABELS: Record<EmbeddingStatus, string> = {
  pending: "Vector pending",
  ready: "Vector ready",
  skipped_policy: "Lexical only",
  failed: "Vector degraded",
};

const EMBEDDING_STYLES: Record<EmbeddingStatus, string> = {
  pending: "border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300",
  ready: "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  skipped_policy:
    "border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] text-[var(--atlas-text-secondary)]",
  failed: "border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300",
};

export function MemoryStatusBadge({ status }: { status: MemoryStatus | string }) {
  return (
    <span className={`${PILL_BASE} ${MEMORY_STATUS_STYLES[status] ?? MEMORY_STATUS_STYLES.archived}`}>
      {status.replace(/_/g, " ")}
    </span>
  );
}

export function TrustLevelBadge({ level }: { level: MemoryTrustLevel | string }) {
  return (
    <span className={`${PILL_BASE} ${TRUST_STYLES[level] ?? TRUST_STYLES.inferred}`}>
      {level.replace(/_/g, " ")}
    </span>
  );
}

export function IndexingStatusBadge({ status }: { status: IndexingStatus | string }) {
  const label =
    status === "ready_lexical_only" ? "Lexical Ready" : status.replace(/_/g, " ");
  return (
    <span className={`${PILL_BASE} ${INDEXING_STYLES[status] ?? INDEXING_STYLES.pending}`}>
      {status === "indexing" && (
        <span aria-hidden="true" className="h-1.5 w-1.5 animate-pulse rounded-full bg-current" />
      )}
      {label}
    </span>
  );
}

export function ClassificationBadge({
  classification,
}: {
  classification: string;
}) {
  return (
    <span
      className={`${PILL_BASE} ${CLASSIFICATION_STYLES[classification] ?? CLASSIFICATION_STYLES.internal}`}
    >
      {classification.replace(/_/g, " ")}
    </span>
  );
}

export function EmbeddingStatusBadge({ status }: { status: EmbeddingStatus }) {
  return (
    <span className={`${PILL_BASE} ${EMBEDDING_STYLES[status]}`}>
      {EMBEDDING_LABELS[status]}
    </span>
  );
}
