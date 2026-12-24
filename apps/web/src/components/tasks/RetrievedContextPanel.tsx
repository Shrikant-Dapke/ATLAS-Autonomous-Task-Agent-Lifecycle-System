"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import type { TaskContextResponse } from "@atlas/shared-types";
import { useToast } from "@/components/shell";
import { ClassificationBadge } from "@/components/memory/MemoryBadge";
import { useAuth } from "@/lib/auth-context";

export function RetrievedContextPanel({
  taskId,
  taskStatus,
  context,
  canExtractMemories,
  loadNotice,
}: {
  taskId: string;
  taskStatus: string;
  context: TaskContextResponse | null;
  canExtractMemories: boolean;
  loadNotice?: string | null;
}) {
  const { api, authedRequest } = useAuth();
  const { pushToast } = useToast();

  // Collapsed by default per security and Mission Studio progressive-disclosure design.
  const [expanded, setExpanded] = useState(false);
  const [isExtracting, setIsExtracting] = useState(false);
  const [extractResult, setExtractResult] = useState<string | null>(null);
  const extractingRef = useRef(false);

  const items = context?.items ?? [];
  const degraded = Boolean(context?.degraded);
  const count = items.length;
  const canShowExtract =
    taskStatus === "completed" &&
    canExtractMemories &&
    typeof api?.extractTaskMemories === "function";

  const handleExtract = async () => {
    if (extractingRef.current || !canShowExtract) return;
    extractingRef.current = true;
    setIsExtracting(true);
    setExtractResult(null);
    try {
      const res = await authedRequest((token) =>
        api.extractTaskMemories(token, taskId, { mode: "auto" }),
      );
      if (res.status === "queued") {
        setExtractResult(
          "Memory extraction queued. New candidates will appear in the Review Queue.",
        );
        pushToast({
          tone: "info",
          title: "Extraction queued",
          description: "Review candidates once processing finishes.",
        });
      } else if (res.status === "skipped_policy") {
        setExtractResult(
          "Skipped by privacy policy: confidential or private tasks are not sent to cloud extraction.",
        );
        pushToast({
          tone: "warning",
          title: "Skipped by privacy policy",
        });
      } else {
        setExtractResult(
          res.created_count > 0
            ? `Created ${res.created_count} proposed memory candidate${res.created_count === 1 ? "" : "s"} awaiting your approval.`
            : "No new memory candidates were extracted (duplicates skipped).",
        );
        pushToast({
          tone: "success",
          title:
            res.created_count > 0
              ? `${res.created_count} proposed candidate${res.created_count === 1 ? "" : "s"} ready`
              : "Extraction complete",
        });
      }
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Failed to extract memories.";
      setExtractResult(msg);
      pushToast({
        tone: "error",
        title: "Memory extraction failed",
        description: msg,
      });
    } finally {
      extractingRef.current = false;
      setIsExtracting(false);
    }
  };

  return (
    <section
      aria-label="Retrieved Context Provenance"
      className="rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)]"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-4">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((prev) => !prev)}
          className="flex min-w-0 flex-1 items-center justify-between gap-3 text-left"
        >
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-semibold text-[var(--atlas-text-primary)] sm:text-base">
              Retrieved Context Provenance
            </h2>
            <span className="rounded-full border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-2 py-0.5 font-mono text-[10px] font-semibold tabular-nums text-[var(--atlas-text-secondary)]">
              {count} source{count === 1 ? "" : "s"}
            </span>
            {degraded && (
              <span className="rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 font-mono text-[10px] font-semibold uppercase text-amber-800 dark:text-amber-300">
                Degraded
              </span>
            )}
          </div>
          <span
            aria-hidden="true"
            className="font-mono text-xs text-[var(--atlas-text-muted)]"
          >
            {expanded ? "Hide" : "Show"}
          </span>
        </button>
      </div>

      {expanded && (
        <div className="space-y-4 border-t border-[var(--atlas-border-subtle)] px-5 py-4">
          {loadNotice && (
            <p className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
              {loadNotice}
            </p>
          )}

          {degraded && (
            <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-900 dark:text-amber-200">
              <strong>Retrieval Degraded:</strong> Memory or knowledge search
              was temporarily unavailable during planning. Planning proceeded
              without blocking execution.
            </div>
          )}

          {count === 0 ? (
            <p className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/60 px-4 py-3 text-xs text-[var(--atlas-text-muted)]">
              No memory or knowledge context was injected into this mission
              plan.
            </p>
          ) : (
            <div className="space-y-2.5">
              {items.map((item) => {
                const title =
                  typeof item.metadata?.title === "string" &&
                  item.metadata.title.trim()
                    ? item.metadata.title
                    : item.source_kind === "knowledge_chunk"
                      ? "Knowledge Chunk"
                      : "Memory";
                const classification =
                  typeof item.metadata?.data_classification === "string"
                    ? item.metadata.data_classification
                    : null;
                const memoryType =
                  typeof item.metadata?.memory_type === "string"
                    ? item.metadata.memory_type
                    : null;
                return (
                  <article
                    key={item.id}
                    className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/70 p-3.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="rounded-full border border-indigo-500/35 bg-indigo-500/10 px-2 py-0.5 font-mono text-[10px] font-semibold uppercase text-indigo-800 dark:text-indigo-300">
                          {item.source_kind === "knowledge_chunk"
                            ? "Knowledge Chunk"
                            : "Memory"}
                        </span>
                        <span className="text-xs font-semibold text-[var(--atlas-text-primary)] break-words">
                          {title}
                        </span>
                        {memoryType && (
                          <span className="font-mono text-[10px] uppercase text-[var(--atlas-text-muted)]">
                            {memoryType}
                          </span>
                        )}
                        {classification && (
                          <ClassificationBadge classification={classification} />
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-2 font-mono text-[10px] text-[var(--atlas-text-secondary)]">
                        <span className="rounded border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] px-1.5 py-0.5">
                          {item.retrieval_mode === "hybrid"
                            ? "Hybrid RRF"
                            : "Lexical"}
                        </span>
                        <span className="rounded border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] px-1.5 py-0.5 tabular-nums">
                          Score {item.score.toFixed(4)}
                        </span>
                      </div>
                    </div>

                    <p className="mt-2 whitespace-pre-wrap break-words text-xs leading-relaxed text-[var(--atlas-text-secondary)]">
                      {item.excerpt}
                    </p>
                  </article>
                );
              })}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--atlas-border-subtle)] pt-3 text-xs">
            <Link
              href="/memory"
              className="font-medium text-[var(--atlas-accent-primary)] hover:underline"
            >
              Open Memory &amp; Knowledge Hub &rarr;
            </Link>

            {canShowExtract && (
              <button
                type="button"
                disabled={isExtracting}
                onClick={() => void handleExtract()}
                className="rounded-lg border border-[var(--atlas-accent-primary)]/40 bg-[var(--atlas-accent-primary-soft)] px-3 py-1.5 text-xs font-semibold text-[var(--atlas-accent-primary)] transition hover:brightness-110 disabled:opacity-50"
              >
                {isExtracting ? "Extracting..." : "Extract Memories"}
              </button>
            )}
          </div>

          {extractResult && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-elevated)]/50 px-3 py-2 text-xs text-[var(--atlas-text-secondary)]">
              <span>{extractResult}</span>
              <Link
                href="/memory?tab=proposed"
                className="font-mono text-[11px] font-medium text-[var(--atlas-accent-primary)] hover:underline"
              >
                Review Queue &rarr;
              </Link>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
