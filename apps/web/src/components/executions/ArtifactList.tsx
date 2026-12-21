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
      <p className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/50 px-4 py-3 text-xs text-[var(--atlas-text-muted)]">
        No artifacts produced by this execution.
      </p>
    );
  }

  return (
    <div className="space-y-3">
      {isForeign && (
        <div className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-elevated)]/70 px-4 py-2.5 text-xs text-[var(--atlas-text-secondary)]">
          Artifact downloads are restricted to the execution owner.
        </div>
      )}
      {!isForeign && !canDownload && (
        <div className="rounded-lg border border-[var(--atlas-status-warn)]/45 bg-[var(--atlas-status-warn-soft)] px-4 py-2.5 text-xs text-[var(--atlas-status-warn)]">
          Your account lacks artifacts:read:own permission to download artifacts.
        </div>
      )}
      {downloadError && (
        <div
          role="alert"
          className="rounded-lg border border-[var(--atlas-status-danger)]/45 bg-[var(--atlas-status-danger-soft)] px-4 py-2.5 text-xs text-[var(--atlas-status-danger)]"
        >
          {downloadError}
        </div>
      )}

      <ul className="space-y-3" aria-label="Execution artifacts">
        {artifacts.map((artifact) => (
          <li
            key={artifact.id}
            className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/60 p-4 text-xs"
          >
            <div className="space-y-1.5 min-w-0">
              <p className="font-mono text-sm font-medium text-[var(--atlas-text-primary)] break-all">
                {artifact.filename}
              </p>
              <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--atlas-text-muted)]">
                <span className="rounded-md border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] px-1.5 py-0.5 font-mono text-[var(--atlas-text-secondary)]">
                  {artifact.media_type}
                </span>
                <span className="font-mono tabular-nums text-[var(--atlas-text-secondary)]">
                  {formatBytes(artifact.size_bytes)}
                </span>
                <span className="tabular-nums">
                  Created {formatDateTime(artifact.created_at)}
                </span>
              </div>
              <HashChip hash={artifact.sha256} label="SHA-256" />
            </div>

            {canDownload && (
              <button
                type="button"
                disabled={downloadingId === artifact.id}
                onClick={() => void handleDownload(artifact)}
                className="shrink-0 rounded-lg border border-[var(--atlas-accent-primary)]/40 bg-[var(--atlas-accent-primary-soft)] px-3 py-1.5 text-xs font-medium text-[var(--atlas-accent-primary)] transition-colors hover:bg-[var(--atlas-accent-primary)]/20 disabled:cursor-not-allowed disabled:opacity-50"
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
