"use client";

import { useMemo, useState } from "react";
import type { DeviceItem } from "@atlas/shared-types";
import { useShellStatus, useToast } from "@/components/shell";
import {
  ConfirmDialog,
  EmptyState,
  ErrorState,
  HashChip,
  LoadingState,
} from "@/components/ui";
import { useAuth } from "@/lib/auth-context";
import { formatDateTime, formatRelativeTime } from "@/lib/format";
import { useApiResource } from "@/lib/use-api-resource";

type DeviceFilter = "all" | "online" | "offline" | "revoked";

const DEVICE_STATUS_STYLES: Record<string, string> = {
  online:
    "border-[var(--atlas-status-ok)]/35 bg-[var(--atlas-status-ok-soft)] text-[var(--atlas-status-ok)]",
  offline:
    "border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-elevated)] text-[var(--atlas-text-secondary)]",
  revoked:
    "border-[var(--atlas-status-danger)]/40 bg-[var(--atlas-status-danger-soft)] text-[var(--atlas-status-danger)]",
};

const DEVICE_DOT_STYLES: Record<string, string> = {
  online: "bg-[var(--atlas-status-ok)] atlas-pulse",
  offline: "bg-[var(--atlas-text-muted)]",
  revoked: "bg-[var(--atlas-status-danger)]",
};

export function DevicesPanel({ onMutated }: { onMutated?: () => void }) {
  const { api, authedRequest } = useAuth();
  const { pushToast } = useToast();
  const { refreshHealth } = useShellStatus();

  const [statusFilter, setStatusFilter] = useState<DeviceFilter>("all");
  const [pendingRevoke, setPendingRevoke] = useState<DeviceItem | null>(null);
  const [isRevoking, setIsRevoking] = useState(false);

  const devicesResource = useApiResource((token) => api.listDevices(token), []);
  const devices = useMemo(
    () => devicesResource.data ?? [],
    [devicesResource.data],
  );

  const filtered = useMemo(() => {
    if (statusFilter === "all") return devices;
    return devices.filter((d) => d.status === statusFilter);
  }, [devices, statusFilter]);

  const handleConfirmRevoke = async () => {
    if (!pendingRevoke || isRevoking) return;
    const target = pendingRevoke;
    setIsRevoking(true);
    try {
      await authedRequest((token) => api.revokeDevice(token, target.id));
      pushToast({
        tone: "success",
        title: "Device revoked",
        description: `${target.name} has been revoked and disconnected.`,
      });
      setPendingRevoke(null);
      await devicesResource.refetch();
      await refreshHealth();
      onMutated?.();
    } catch (err) {
      pushToast({
        tone: "error",
        title: "Failed to revoke device",
        description:
          err instanceof Error ? err.message : "Could not revoke device.",
      });
    } finally {
      setIsRevoking(false);
    }
  };

  if (devicesResource.isLoading) {
    return <LoadingState label="Loading paired devices..." variant="table" rows={4} />;
  }

  if (devicesResource.error && devices.length === 0) {
    return (
      <ErrorState
        title="Unable to load paired devices"
        error={devicesResource.error}
        onRetry={() => void devicesResource.refetch()}
      />
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-3.5">
        <div
          role="group"
          aria-label="Filter devices by status"
          className="flex flex-wrap items-center gap-1.5"
        >
          {(["all", "online", "offline", "revoked"] as const).map((status) => {
            const active = statusFilter === status;
            return (
              <button
                key={status}
                type="button"
                aria-pressed={active}
                onClick={() => setStatusFilter(status)}
                className={`rounded-full border px-3 py-1 text-xs font-medium capitalize transition-colors ${
                  active
                    ? "border-[var(--atlas-accent-primary)]/40 bg-[var(--atlas-accent-primary-soft)] text-[var(--atlas-accent-primary)]"
                    : "border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] text-[var(--atlas-text-secondary)] hover:text-[var(--atlas-text-primary)]"
                }`}
              >
                {status}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          disabled={devicesResource.isRefreshing}
          onClick={() => void devicesResource.refetch()}
          className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--atlas-text-primary)] transition-colors hover:bg-[var(--atlas-bg-canvas)] disabled:opacity-50"
        >
          {devicesResource.isRefreshing ? "Refreshing..." : "Refresh"}
        </button>
      </div>

      {Boolean(devicesResource.error) && devices.length > 0 && (
        <ErrorState
          title="Device refresh failed"
          error={devicesResource.error}
          onRetry={() => void devicesResource.refetch()}
        />
      )}

      {filtered.length === 0 ? (
        <EmptyState
          title={
            statusFilter === "all"
              ? "No paired desktop devices"
              : `No ${statusFilter} devices`
          }
          description={
            statusFilter === "all"
              ? "Pair a workstation from the ATLAS Desktop application to enable local workspace execution."
              : "Switch the status filter to inspect other enrolled devices."
          }
          action={
            statusFilter !== "all" ? (
              <button
                type="button"
                onClick={() => setStatusFilter("all")}
                className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--atlas-text-primary)]"
              >
                Show All Devices
              </button>
            ) : undefined
          }
        />
      ) : (
        <div className="space-y-3">
          {filtered.map((device) => (
            <article
              key={device.id}
              className="rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-4 space-y-3"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="truncate text-sm font-semibold text-[var(--atlas-text-primary)]">
                      {device.name}
                    </h3>
                    <span className="rounded-md border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] px-2 py-0.5 font-mono text-[10px] uppercase text-[var(--atlas-text-secondary)]">
                      {device.platform}
                    </span>
                    <span
                      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${DEVICE_STATUS_STYLES[device.status] ?? DEVICE_STATUS_STYLES.offline}`}
                    >
                      <span
                        aria-hidden="true"
                        className={`h-1.5 w-1.5 rounded-full ${DEVICE_DOT_STYLES[device.status] ?? DEVICE_DOT_STYLES.offline}`}
                      />
                      {device.status}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--atlas-text-secondary)]">
                    <span>
                      Last activity:{" "}
                      <span className="atlas-tabular font-mono text-[var(--atlas-text-primary)]">
                        {device.last_seen_at
                          ? `${formatRelativeTime(device.last_seen_at)} (${formatDateTime(device.last_seen_at)})`
                          : "Never seen"}
                      </span>
                    </span>
                    <span>
                      Enrolled:{" "}
                      <span className="atlas-tabular font-mono">
                        {formatDateTime(device.created_at)}
                      </span>
                    </span>
                    {device.revoked_at && (
                      <span className="text-[var(--atlas-status-danger)]">
                        Revoked:{" "}
                        <span className="atlas-tabular font-mono">
                          {formatDateTime(device.revoked_at)}
                        </span>
                      </span>
                    )}
                  </div>
                </div>

                {device.status !== "revoked" && (
                  <button
                    type="button"
                    disabled={isRevoking}
                    onClick={() => setPendingRevoke(device)}
                    className="shrink-0 rounded-lg border border-[var(--atlas-status-danger)]/40 bg-[var(--atlas-status-danger-soft)] px-3 py-1.5 text-xs font-semibold text-[var(--atlas-status-danger)] transition hover:brightness-110 disabled:opacity-50"
                  >
                    Revoke Device
                  </button>
                )}
              </div>

              <details className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/60 px-3 py-2 text-xs">
                <summary className="cursor-pointer font-mono text-[11px] font-medium text-[var(--atlas-text-secondary)] hover:text-[var(--atlas-text-primary)]">
                  Technical Details
                </summary>
                <div className="mt-2.5 space-y-2 border-t border-[var(--atlas-border-subtle)] pt-2.5">
                  <HashChip
                    hash={device.key_fingerprint}
                    label="Key fingerprint"
                  />
                  <p className="font-mono text-[11px] text-[var(--atlas-text-muted)] break-all">
                    Device ID: {device.id}
                  </p>
                </div>
              </details>
            </article>
          ))}
        </div>
      )}

      <ConfirmDialog
        open={pendingRevoke !== null}
        title={`Revoke ${pendingRevoke?.name ?? "device"}?`}
        description="Revoking this device immediately terminates its execution bridge connection and blocks future bridge tickets using this identity key. You will need to re-enroll the device from ATLAS Desktop to reconnect."
        confirmLabel="Revoke Device"
        tone="danger"
        isSubmitting={isRevoking}
        onConfirm={() => void handleConfirmRevoke()}
        onCancel={() => {
          if (!isRevoking) setPendingRevoke(null);
        }}
      />
    </div>
  );
}
