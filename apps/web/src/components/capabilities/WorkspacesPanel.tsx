"use client";

import { useMemo, useState } from "react";
import type { DeviceItem, WorkspaceItem } from "@atlas/shared-types";
import { useToast } from "@/components/shell";
import {
  ConfirmDialog,
  EmptyState,
  ErrorState,
  HashChip,
  LoadingState,
} from "@/components/ui";
import { useAuth } from "@/lib/auth-context";
import { formatDateTime } from "@/lib/format";
import { useApiResource } from "@/lib/use-api-resource";

export function WorkspacesPanel({
  canReadDevices,
  onMutated,
}: {
  canReadDevices: boolean;
  onMutated?: () => void;
}) {
  const { api, authedRequest } = useAuth();
  const { pushToast } = useToast();

  const [pendingRemove, setPendingRemove] = useState<WorkspaceItem | null>(
    null,
  );
  const [isRemoving, setIsRemoving] = useState(false);

  const workspacesResource = useApiResource(
    (token) => api.listWorkspaces(token),
    [],
  );

  // Best-effort device lookup so workspaces display human-readable device names & revoked alerts.
  const devicesResource = useApiResource(
    (token) => api.listDevices(token),
    [],
    { enabled: canReadDevices },
  );

  const workspaces = useMemo(
    () => workspacesResource.data ?? [],
    [workspacesResource.data],
  );

  const deviceById = useMemo(() => {
    const map = new Map<string, DeviceItem>();
    for (const dev of devicesResource.data ?? []) {
      map.set(dev.id, dev);
    }
    return map;
  }, [devicesResource.data]);

  const handleConfirmRemove = async () => {
    if (!pendingRemove || isRemoving) return;
    const target = pendingRemove;
    setIsRemoving(true);
    try {
      await authedRequest((token) => api.deactivateWorkspace(token, target.id));
      pushToast({
        tone: "success",
        title: "Workspace access removed",
        description: `Removed authorization for '${target.label}'.`,
      });
      setPendingRemove(null);
      await workspacesResource.refetch();
      onMutated?.();
    } catch (err) {
      pushToast({
        tone: "error",
        title: "Failed to remove workspace",
        description:
          err instanceof Error
            ? err.message
            : "Backend could not remove workspace authorization.",
      });
    } finally {
      setIsRemoving(false);
    }
  };

  if (workspacesResource.isLoading) {
    return (
      <LoadingState
        label="Loading authorized workspaces..."
        variant="table"
        rows={4}
      />
    );
  }

  if (workspacesResource.error && workspaces.length === 0) {
    return (
      <ErrorState
        title="Unable to load authorized workspaces"
        error={workspacesResource.error}
        onRetry={() => void workspacesResource.refetch()}
      />
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] px-4 py-3">
        <p className="text-xs text-[var(--atlas-text-secondary)]">
          Local directories explicitly authorized from paired ATLAS Desktop
          workstations.
        </p>
        <button
          type="button"
          disabled={workspacesResource.isRefreshing}
          onClick={() => {
            void workspacesResource.refetch();
            if (canReadDevices) void devicesResource.refetch();
          }}
          className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--atlas-text-primary)] transition-colors hover:bg-[var(--atlas-bg-canvas)] disabled:opacity-50"
        >
          {workspacesResource.isRefreshing ? "Refreshing..." : "Refresh"}
        </button>
      </div>

      {Boolean(workspacesResource.error) && workspaces.length > 0 && (
        <ErrorState
          title="Workspace refresh failed"
          error={workspacesResource.error}
          onRetry={() => void workspacesResource.refetch()}
        />
      )}

      {workspaces.length === 0 ? (
        <EmptyState
          title="No authorized workspaces"
          description="Authorize a local directory inside the ATLAS Desktop application to grant controlled agent access."
        />
      ) : (
        <div className="space-y-3">
          {workspaces.map((ws) => {
            const parentDevice = deviceById.get(ws.device_id);
            const isReadWrite = ws.access_mode === "read_write";
            return (
              <article
                key={ws.id}
                className="rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-4 space-y-3"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="truncate text-sm font-semibold text-[var(--atlas-text-primary)]">
                        {ws.label}
                      </h3>
                      <span
                        className={`rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold uppercase ${
                          isReadWrite
                            ? "border-[var(--atlas-status-warn)]/40 bg-[var(--atlas-status-warn-soft)] text-[var(--atlas-status-warn)]"
                            : "border-[var(--atlas-accent-primary)]/35 bg-[var(--atlas-accent-primary-soft)] text-[var(--atlas-accent-primary)]"
                        }`}
                      >
                        {ws.access_mode}
                      </span>
                      <span
                        className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                          ws.is_active
                            ? "border-[var(--atlas-status-ok)]/35 bg-[var(--atlas-status-ok-soft)] text-[var(--atlas-status-ok)]"
                            : "border-[var(--atlas-status-danger)]/40 bg-[var(--atlas-status-danger-soft)] text-[var(--atlas-status-danger)]"
                        }`}
                      >
                        {ws.is_active ? "Authorized" : "Inactive"}
                      </span>
                      {parentDevice?.status === "revoked" && (
                        <span className="rounded-full border border-[var(--atlas-status-danger)]/40 bg-[var(--atlas-status-danger-soft)] px-2 py-0.5 text-[10px] font-semibold uppercase text-[var(--atlas-status-danger)]">
                          Parent device revoked
                        </span>
                      )}
                      {parentDevice?.status === "offline" && (
                        <span className="rounded-full border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-elevated)] px-2 py-0.5 text-[10px] font-medium uppercase text-[var(--atlas-text-secondary)]">
                          Device offline
                        </span>
                      )}
                    </div>

                    <p className="truncate font-mono text-xs text-[var(--atlas-text-secondary)]">
                      {ws.display_path}
                    </p>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--atlas-text-muted)]">
                      <span>
                        Device:{" "}
                        <span className="font-medium text-[var(--atlas-text-secondary)]">
                          {parentDevice
                            ? `${parentDevice.name} (${parentDevice.platform})`
                            : "Unavailable"}
                        </span>
                      </span>
                      <span>
                        Authorized:{" "}
                        <span className="atlas-tabular font-mono">
                          {formatDateTime(ws.created_at)}
                        </span>
                      </span>
                    </div>
                  </div>

                  {ws.is_active && (
                    <button
                      type="button"
                      disabled={isRemoving}
                      onClick={() => setPendingRemove(ws)}
                      className="shrink-0 rounded-lg border border-[var(--atlas-status-danger)]/40 bg-[var(--atlas-status-danger-soft)] px-3 py-1.5 text-xs font-semibold text-[var(--atlas-status-danger)] transition hover:brightness-110 disabled:opacity-50"
                    >
                      Remove Access
                    </button>
                  )}
                </div>

                <details className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/60 px-3 py-2 text-xs">
                  <summary className="cursor-pointer font-mono text-[11px] font-medium text-[var(--atlas-text-secondary)] hover:text-[var(--atlas-text-primary)]">
                    Technical Details
                  </summary>
                  <div className="mt-2.5 space-y-2 border-t border-[var(--atlas-border-subtle)] pt-2.5">
                    <HashChip hash={ws.root_path_hash} label="Path hash" />
                    <p className="font-mono text-[11px] text-[var(--atlas-text-muted)] break-all">
                      Workspace ID: {ws.id}
                    </p>
                    <p className="font-mono text-[11px] text-[var(--atlas-text-muted)] break-all">
                      Device ID: {ws.device_id}
                    </p>
                  </div>
                </details>
              </article>
            );
          })}
        </div>
      )}

      <ConfirmDialog
        open={pendingRemove !== null}
        title={`Remove workspace '${pendingRemove?.label ?? ""}'?`}
        description="Agents will no longer be permitted to read or write files inside this local directory through the desktop bridge. You can re-authorize it from ATLAS Desktop at any time."
        confirmLabel="Remove Access"
        tone="danger"
        isSubmitting={isRemoving}
        onConfirm={() => void handleConfirmRemove()}
        onCancel={() => {
          if (!isRemoving) setPendingRemove(null);
        }}
      />
    </div>
  );
}
