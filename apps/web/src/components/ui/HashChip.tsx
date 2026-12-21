"use client";

import { useState } from "react";
import { useToast } from "@/components/shell";
import { truncateHash } from "@/lib/format";

export function HashChip({
  hash,
  label,
}: {
  hash: string;
  label?: string;
}) {
  const { pushToast } = useToast();
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    if (typeof navigator === "undefined" || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(hash);
      setCopied(true);
      pushToast({
        tone: "success",
        title: "Copied to clipboard",
        description: label ? `${label} hash copied.` : "SHA-256 hash copied.",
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
    <span className="inline-flex flex-wrap items-center gap-1.5">
      {label && (
        <span className="text-xs text-[var(--atlas-text-secondary)]">
          {label}
        </span>
      )}
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((prev) => !prev)}
        className="atlas-tabular rounded-md border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] px-2 py-0.5 font-mono text-[11px] text-[var(--atlas-accent-primary)] transition-colors hover:border-[var(--atlas-accent-primary)]/50 hover:bg-[var(--atlas-bg-elevated)] break-all text-left"
      >
        {expanded ? hash : truncateHash(hash)}
      </button>
      <button
        type="button"
        onClick={() => void handleCopy()}
        className="rounded-md border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--atlas-text-secondary)] transition-colors hover:border-[var(--atlas-border-strong)] hover:text-[var(--atlas-text-primary)]"
      >
        {copied ? "Copied" : "Copy"}
      </button>
    </span>
  );
}
