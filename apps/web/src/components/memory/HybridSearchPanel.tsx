"use client";

import Link from "next/link";
import { FormEvent, useId, useState } from "react";
import type {
  DataClassification,
  EmbeddingStatus,
  MemorySearchResponse,
  MemoryType,
} from "@atlas/shared-types";
import { EmptyState, ErrorState } from "@/components/ui";
import { useAuth } from "@/lib/auth-context";
import { formatDateTime } from "@/lib/format";
import { ClassificationBadge, TrustLevelBadge } from "./MemoryBadge";

const QUERY_EMBEDDING_LABELS: Record<EmbeddingStatus, string> = {
  ready: "Embeddings: Vector Ready",
  skipped_policy: "Embeddings: Policy Skipped",
  failed: "Embeddings: Degraded",
  pending: "Embeddings: Pending",
};

const QUERY_EMBEDDING_STYLES: Record<EmbeddingStatus, string> = {
  ready:
    "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  skipped_policy:
    "border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] text-[var(--atlas-text-secondary)]",
  failed:
    "border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300",
  pending:
    "border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300",
};

const MEMORY_TYPES: readonly MemoryType[] = [
  "semantic",
  "preference",
  "procedural",
  "episodic",
  "conversational",
];

const CLASSIFICATIONS: readonly DataClassification[] = [
  "public",
  "internal",
  "confidential",
  "local_private",
];

export function HybridSearchPanel({
  canReadKnowledge,
  onJumpToDocument,
}: {
  canReadKnowledge: boolean;
  onJumpToDocument?: (documentId: string) => void;
}) {
  const { api, authedRequest } = useAuth();
  const queryId = useId();
  const includeKnowId = useId();

  const [query, setQuery] = useState("");
  const [includeKnowledge, setIncludeKnowledge] = useState(canReadKnowledge);
  const [selectedType, setSelectedType] = useState<MemoryType | "">("");
  const [selectedClass, setSelectedClass] = useState<DataClassification | "">("");
  const [isSearching, setIsSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<MemorySearchResponse | null>(null);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) {
      setError("Enter a search query.");
      return;
    }

    setIsSearching(true);
    setError(null);
    try {
      const response = await authedRequest((token) =>
        api.searchMemories(token, {
          query: trimmed,
          include_knowledge: canReadKnowledge && includeKnowledge,
          memory_types: selectedType ? [selectedType] : undefined,
          data_classifications: selectedClass ? [selectedClass] : undefined,
          limit: 20,
        }),
      );
      setResult(response);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Search failed.");
    } finally {
      setIsSearching(false);
    }
  };

  return (
    <div className="space-y-4">
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="space-y-3 rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-4 sm:p-5"
      >
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-[220px] flex-1">
            <label
              htmlFor={queryId}
              className="mb-1 block font-mono text-[10px] font-semibold uppercase tracking-wider text-[var(--atlas-text-muted)]"
            >
              Semantic &amp; Lexical Query
            </label>
            <input
              id={queryId}
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="e.g., PostgreSQL migration rollback procedure or canary threshold..."
              className="w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-2 text-sm text-[var(--atlas-text-primary)] placeholder:text-[var(--atlas-text-muted)] focus:border-[var(--atlas-accent-primary)] focus:outline-none"
            />
          </div>
          <button
            type="submit"
            disabled={isSearching}
            className="rounded-lg bg-[var(--atlas-accent-primary)] px-4 py-2 text-xs font-semibold text-slate-950 transition hover:brightness-110 disabled:opacity-60 atlas-on-accent"
          >
            {isSearching ? "Searching..." : "Search"}
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-4 text-xs text-[var(--atlas-text-secondary)]">
          {canReadKnowledge && (
            <label
              htmlFor={includeKnowId}
              className="inline-flex cursor-pointer items-center gap-2"
            >
              <input
                id={includeKnowId}
                type="checkbox"
                checked={includeKnowledge}
                onChange={(e) => setIncludeKnowledge(e.target.checked)}
                className="h-3.5 w-3.5 accent-[var(--atlas-accent-primary)]"
              />
              Include Knowledge Documents
            </label>
          )}

          <select
            aria-label="Filter by memory type"
            value={selectedType}
            onChange={(e) => setSelectedType(e.target.value as MemoryType | "")}
            className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-2.5 py-1 text-xs text-[var(--atlas-text-primary)]"
          >
            <option value="">All types</option>
            {MEMORY_TYPES.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by classification"
            value={selectedClass}
            onChange={(e) =>
              setSelectedClass(e.target.value as DataClassification | "")
            }
            className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-2.5 py-1 text-xs text-[var(--atlas-text-primary)]"
          >
            <option value="">All classifications</option>
            {CLASSIFICATIONS.map((c) => (
              <option key={c} value={c}>
                {c.replace(/_/g, " ")}
              </option>
            ))}
          </select>
        </div>
      </form>

      {error && (
        <ErrorState title="Search failed" error={new Error(error)} />
      )}

      {!result && !error && (
        <EmptyState
          title="Run a hybrid search"
          description="Combines PostgreSQL full-text lexical matching and pgvector cosine similarity (when cloud embeddings are permitted) via Reciprocal Rank Fusion."
        />
      )}

      {result && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-elevated)]/40 px-4 py-2.5 text-xs">
            <span className="font-mono text-[var(--atlas-text-secondary)]">
              {result.total} result{result.total === 1 ? "" : "s"} for &ldquo;
              <span className="text-[var(--atlas-text-primary)]">
                {result.query}
              </span>
              &rdquo;
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full border border-[var(--atlas-accent-primary)]/40 bg-[var(--atlas-accent-primary-soft)] px-2.5 py-0.5 font-mono text-[10px] font-semibold uppercase text-[var(--atlas-accent-primary)]">
                {result.retrieval_mode === "hybrid"
                  ? "Hybrid RRF"
                  : "Lexical Only"}
              </span>
              <span
                className={`inline-flex items-center rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wide whitespace-nowrap ${QUERY_EMBEDDING_STYLES[result.embedding_status]}`}
              >
                {QUERY_EMBEDDING_LABELS[result.embedding_status]}
              </span>
            </div>
          </div>

          {result.hits.length === 0 ? (
            <EmptyState
              title="No matching memories or chunks"
              description="Try broader terms or include knowledge documents."
            />
          ) : (
            result.hits.map((hit) => (
              <article
                key={`${hit.source_kind}-${hit.id}`}
                className="min-w-0 rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="rounded-full border border-indigo-500/35 bg-indigo-500/10 px-2 py-0.5 font-mono text-[10px] font-semibold uppercase text-indigo-800 dark:text-indigo-300">
                      {hit.source_kind === "knowledge_chunk"
                        ? "Knowledge Chunk"
                        : "Memory"}
                    </span>
                    <h3 className="text-sm font-semibold text-[var(--atlas-text-primary)] break-words">
                      {hit.title || hit.memory_type || "Untitled"}
                    </h3>
                    {hit.trust_level && (
                      <TrustLevelBadge level={hit.trust_level} />
                    )}
                    <ClassificationBadge
                      classification={hit.data_classification}
                    />
                  </div>

                  <div className="flex flex-wrap items-center gap-2 font-mono text-[10px] text-[var(--atlas-text-secondary)]">
                    <span className="rounded border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] px-1.5 py-0.5">
                      RRF {hit.rrf_score.toFixed(4)}
                    </span>
                    {hit.vector_score !== null && (
                      <span className="rounded border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] px-1.5 py-0.5">
                        Vec {hit.vector_score.toFixed(3)}
                      </span>
                    )}
                    {hit.lexical_score !== null && (
                      <span className="rounded border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] px-1.5 py-0.5">
                        Lex {hit.lexical_score.toFixed(3)}
                      </span>
                    )}
                  </div>
                </div>

                <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-relaxed text-[var(--atlas-text-secondary)]">
                  {hit.excerpt}
                </p>

                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--atlas-border-subtle)] pt-2 text-[11px] text-[var(--atlas-text-muted)]">
                  <div className="flex flex-wrap items-center gap-3">
                    {hit.source_task_id && (
                      <Link
                        href={`/tasks/${encodeURIComponent(hit.source_task_id)}`}
                        className="font-mono text-[var(--atlas-accent-primary)] hover:underline"
                      >
                        Source Mission &rarr;
                      </Link>
                    )}
                    {hit.source_kind === "knowledge_chunk" &&
                      hit.document_id &&
                      onJumpToDocument && (
                        <button
                          type="button"
                          onClick={() => onJumpToDocument(hit.document_id!)}
                          className="font-mono text-[var(--atlas-accent-primary)] hover:underline"
                        >
                          View Document &rarr;
                        </button>
                      )}
                    {hit.source_conversation_id && (
                      <span className="font-mono">
                        conv:{hit.source_conversation_id.slice(0, 8)}
                      </span>
                    )}
                  </div>
                  <span className="font-mono tabular-nums">
                    {formatDateTime(hit.created_at)}
                  </span>
                </div>
              </article>
            ))
          )}
        </div>
      )}
    </div>
  );
}
