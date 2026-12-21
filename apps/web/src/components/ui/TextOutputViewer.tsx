"use client";

import { useState } from "react";
import { useToast } from "@/components/shell";

const DEFAULT_MAX_CHARS = 16_384;

/**
 * Renders untrusted tool outputs strictly as escaped plain text.
 * Collapsed by default with a sensitivity notice (F7, T12, T13).
 */
export function TextOutputViewer({
  content,
  title = "Output",
  defaultExpanded = false,
  maxChars = DEFAULT_MAX_CHARS,
  showSensitiveNotice = true,
  emptyLabel = "No output recorded.",
}: {
  content: string | null | undefined;
  title?: string;
  defaultExpanded?: boolean;
  maxChars?: number;
  showSensitiveNotice?: boolean;
  emptyLabel?: string;
}) {
  const { pushToast } = useToast();
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [showFull, setShowFull] = useState(false);
  const [copied, setCopied] = useState(false);

  const hasContent = typeof content === "string" && content.length > 0;
  const isTruncated = hasContent && content.length > maxChars && !showFull;
  const visibleText = hasContent
    ? isTruncated
      ? content.slice(0, maxChars)
      : content
    : "";

  const handleCopy = async () => {
    if (!hasContent || typeof navigator === "undefined" || !navigator.clipboard) {
      return;
    }
    try {
      await navigator.clipboard.writeText(content);
      setCopied(true);
      pushToast({
        tone: "success",
        title: "Copied to clipboard",
        description: `${title} copied as plain text.`,
      });
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
      pushToast({
        tone: "error",
        title: "Clipboard copy failed",
      });
    }
  };

  return (
    <div className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)]">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
        <div className="flex items-center gap-2">
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded((prev) => !prev)}
            className="text-xs font-medium text-[var(--atlas-text-primary)] transition-colors hover:text-[var(--atlas-accent-primary)]"
          >
            {expanded ? "Hide" : "Show"} {title}
          </button>
          {showSensitiveNotice && (
            <span className="text-[11px] text-[var(--atlas-status-warn)]">
              May contain sensitive data
            </span>
          )}
        </div>
        {hasContent && (
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="rounded-md border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-elevated)] px-2 py-0.5 text-[11px] text-[var(--atlas-text-secondary)] transition-colors hover:border-[var(--atlas-border-strong)] hover:text-[var(--atlas-text-primary)]"
          >
            {copied ? "Copied" : "Copy"}
          </button>
        )}
      </div>
      {expanded && (
        <div className="border-t border-[var(--atlas-border-subtle)] p-4 space-y-2">
          {!hasContent ? (
            <p className="text-xs text-[var(--atlas-text-muted)]">
              {emptyLabel}
            </p>
          ) : (
            <>
              <pre className="atlas-tabular max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] p-3 font-mono text-xs text-[var(--atlas-text-primary)]">
                {visibleText}
              </pre>
              {isTruncated && (
                <div className="flex items-center justify-between text-[11px] text-[var(--atlas-text-secondary)]">
                  <span>
                    Showing first {maxChars.toLocaleString()} of{" "}
                    {content.length.toLocaleString()} characters.
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowFull(true)}
                    className="font-medium text-[var(--atlas-accent-primary)] hover:underline"
                  >
                    Show full output
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
