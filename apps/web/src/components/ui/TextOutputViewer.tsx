"use client";

import { useState } from "react";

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
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-950/70">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
        <div className="flex items-center gap-2">
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded((prev) => !prev)}
            className="text-xs font-medium text-slate-200 hover:text-cyan-300"
          >
            {expanded ? "Hide" : "Show"} {title}
          </button>
          {showSensitiveNotice && (
            <span className="text-[11px] text-amber-300/80">
              May contain sensitive data
            </span>
          )}
        </div>
        {hasContent && (
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="rounded border border-slate-700 px-2 py-0.5 text-[11px] text-slate-300 hover:bg-slate-800"
          >
            {copied ? "Copied" : "Copy"}
          </button>
        )}
      </div>
      {expanded && (
        <div className="border-t border-slate-800 p-4 space-y-2">
          {!hasContent ? (
            <p className="text-xs text-slate-500">{emptyLabel}</p>
          ) : (
            <>
              <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-slate-900 p-3 font-mono text-xs text-slate-200">
                {visibleText}
              </pre>
              {isTruncated && (
                <div className="flex items-center justify-between text-[11px] text-slate-400">
                  <span>
                    Showing first {maxChars.toLocaleString()} of{" "}
                    {content.length.toLocaleString()} characters.
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowFull(true)}
                    className="text-cyan-400 hover:underline"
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
