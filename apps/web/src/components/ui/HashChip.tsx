"use client";

import { useState } from "react";
import { truncateHash } from "@/lib/format";

export function HashChip({
  hash,
  label,
}: {
  hash: string;
  label?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    if (typeof navigator === "undefined" || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(hash);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  };

  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      {label && <span className="text-xs text-slate-400">{label}</span>}
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((prev) => !prev)}
        className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 font-mono text-[11px] text-cyan-200 hover:border-cyan-500/50 break-all text-left"
      >
        {expanded ? hash : truncateHash(hash)}
      </button>
      <button
        type="button"
        onClick={() => void handleCopy()}
        className="rounded border border-slate-700 px-1.5 py-0.5 text-[10px] text-slate-300 hover:bg-slate-800"
      >
        {copied ? "Copied" : "Copy"}
      </button>
    </span>
  );
}
