"use client";

import { useState } from "react";
import type { ExecutionArtifactItem } from "@atlas/shared-types";
import { AtlasApiError } from "@/lib/api-client";
import { formatBytes, formatDateTime } from "@/lib/format";
import { HashChip } from "@/components/ui";

export function ArtifactList({
  artifacts,
  canDownload,
  isForeign,
  onDownload,
}: {
  artifacts: readonly ExecutionArtifactItem[];
  canDownload: boolean;
  isForeign: boolean;
  onDownload: (artifact: ExecutionArtifactItem) => Promise<void>;
}) {
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  const handleDownload = async (artifact: ExecutionArtifactItem) => {
    if (!canDownload || downloadingId !== null) return;
    setDownloadingId(artifact.id);
    setDownloadError(null);
    try {
      await onDownload(artifact);
    } catch (err) {
      if (err instanceof AtlasApiError) {
        setDownloadError(err.message);
      } else {
        setDownloadError(
          err instanceof Error
            ? err.message
            : "Failed to download artifact.",
        );
      }
    } finally {
      setDownloadingId(null);
    }
  };

  if (!artifacts.length) {
    return (
      <p className="rounded-xl border border-slate-800 bg-slate-900/40 px-4 py-3 text-xs text-slate-400">
        No artifacts produced by this execution.
      </p>
    );
  }

  return (
    <div className="space-y-3">
      {isForeign && (
        <div className="rounded-lg border border-slate-700 bg-slate-950/60 px-4 py-2.5 text-xs text-slate-300">
          Artifact downloads are restricted to the execution owner.
        </div>
      )}
      {!isForeign && !canDownload && (
        <div className="rounded-lg border border-amber-700/60 bg-amber-950/25 px-4 py-2.5 text-xs text-amber-200">
          Your account lacks artifacts:read:own permission to download artifacts.
        </div>
      )}
      {downloadError && (
        <div
          role="alert"
          className="rounded-lg border border-rose-800/70 bg-rose-950/30 px-4 py-2.5 text-xs text-rose-100"
        >
          {downloadError}
        </div>
      )}

      <ul className="space-y-3" aria-label="Execution artifacts">
        {artifacts.map((artifact) => (
          <li
            key={artifact.id}
            className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-800 bg-slate-900/60 p-4 text-xs"
          >
            <div className="space-y-1.5 min-w-0">
              <p className="font-mono text-sm font-medium text-slate-100 break-all">
                {artifact.filename}
              </p>
              <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
                <span className="rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 font-mono text-slate-300">
                  {artifact.media_type}
                </span>
                <span className="font-mono text-slate-300">
                  {formatBytes(artifact.size_bytes)}
                </span>
                <span>Created {formatDateTime(artifact.created_at)}</span>
              </div>
              <HashChip hash={artifact.sha256} label="SHA-256" />
            </div>

            {canDownload && (
              <button
                type="button"
                disabled={downloadingId === artifact.id}
                onClick={() => void handleDownload(artifact)}
                className="shrink-0 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-3 py-1.5 text-xs font-medium text-cyan-200 hover:bg-cyan-500/25 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {downloadingId === artifact.id ? "Downloading..." : "Download"}
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
