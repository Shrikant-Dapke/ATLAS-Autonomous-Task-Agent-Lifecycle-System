import type {
  AgentItem,
  DashboardSummary,
  DeviceItem,
  HealthResponse,
  ReadyResponse,
  WorkspaceAccessMode,
  WorkspaceItem,
} from "@atlas/shared-types";
import type { DesktopBridgeStatus } from "../../../preload/index";
import { formatDesktopDate, truncateHash } from "../lib/desktop-api";

export interface BridgeWorkspacesViewProps {
  health: HealthResponse | null;
  ready: ReadyResponse | null;
  summary: DashboardSummary | null;
  agents: AgentItem[];
  devices: DeviceItem[];
  bridgeStatus: DesktopBridgeStatus;
  bridgeBusy: boolean;
  bridgeError: string | null;
  bridgeNotice: string | null;
  workspaces: WorkspaceItem[];
  selectedAccessMode: WorkspaceAccessMode;
  workspaceBusy: boolean;
  onAccessModeChange: (mode: WorkspaceAccessMode) => void;
  onBridgeConnect: () => void;
  onBridgeDisconnect: () => void;
  onAuthorizeDirectory: () => void;
  onRevokeWorkspace: (workspace: WorkspaceItem) => void;
  onRevokeDevice?: (device: DeviceItem) => void;
  onNavigateMissions?: () => void;
  onNavigateApprovals?: () => void;
}

export function BridgeWorkspacesView({
  health,
  ready,
  summary,
  agents,
  devices,
  bridgeStatus,
  bridgeBusy,
  bridgeError,
  bridgeNotice,
  workspaces,
  selectedAccessMode,
  workspaceBusy,
  onAccessModeChange,
  onBridgeConnect,
  onBridgeDisconnect,
  onAuthorizeDirectory,
  onRevokeWorkspace,
  onRevokeDevice,
  onNavigateMissions,
  onNavigateApprovals,
}: BridgeWorkspacesViewProps) {
  const isBridgeConnected = bridgeStatus.state === "connected";
  const activeAgents = agents.filter((a) => a.status === "active");
  const onlineDevices = devices.filter((d) => d.status === "online").length;

  return (
    <div className="space-y-5">
      {/* Telemetry Overview Strip */}
      <section
        aria-label="System overview"
        className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4"
      >
        <div className="atlas-surface rounded-2xl px-4 py-3.5">
          <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-[var(--atlas-text-muted)]">
            Runtime Health
          </p>
          <p
            className="mt-1 text-sm font-semibold"
            style={{
              color:
                health && ready?.status === "ready"
                  ? "var(--atlas-status-ok)"
                  : health
                    ? "var(--atlas-status-warn)"
                    : "var(--atlas-status-danger)",
            }}
          >
            {health && ready?.status === "ready"
              ? "Operational"
              : health
                ? "Degraded"
                : "Offline"}
          </p>
          <p className="mt-0.5 font-mono text-[11px] text-[var(--atlas-text-muted)]">
            {ready
              ? `DB: ${ready.components.database.status} · Redis: ${ready.components.redis.status}`
              : "Backend readiness unavailable"}
          </p>
        </div>

        <button
          type="button"
          onClick={onNavigateMissions}
          className="atlas-surface rounded-2xl px-4 py-3.5 text-left transition-colors hover:border-[var(--atlas-border-strong)]"
        >
          <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-[var(--atlas-text-muted)]">
            Active Missions
          </p>
          <p className="atlas-tabular mt-1 font-mono text-2xl font-semibold text-[var(--atlas-text-primary)]">
            {summary?.tasks.active_total ?? "—"}
          </p>
          <p className="mt-0.5 text-[11px] text-[var(--atlas-accent-primary)]">
            Open Missions →
          </p>
        </button>

        <button
          type="button"
          onClick={onNavigateApprovals}
          className="atlas-surface rounded-2xl px-4 py-3.5 text-left transition-colors hover:border-[var(--atlas-border-strong)]"
        >
          <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-[var(--atlas-text-muted)]">
            Pending Approvals
          </p>
          <p
            className="atlas-tabular mt-1 font-mono text-2xl font-semibold"
            style={{
              color:
                (summary?.approvals?.pending_total ?? 0) > 0
                  ? "var(--atlas-status-warn)"
                  : "var(--atlas-text-primary)",
            }}
          >
            {summary?.approvals?.pending_total ?? "—"}
          </p>
          <p className="mt-0.5 text-[11px] text-[var(--atlas-accent-primary)]">
            Open Approvals →
          </p>
        </button>

        <div className="atlas-surface rounded-2xl px-4 py-3.5">
          <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-[var(--atlas-text-muted)]">
            Agent Fleet
          </p>
          <p className="atlas-tabular mt-1 font-mono text-2xl font-semibold text-[var(--atlas-text-primary)]">
            {activeAgents.length}
          </p>
          <p className="mt-0.5 text-[11px] text-[var(--atlas-text-muted)]">
            {onlineDevices} online device{onlineDevices === 1 ? "" : "s"}
          </p>
        </div>
      </section>

      {/* Primary Local Execution Bridge & Authorized Workspaces */}
      <section
        aria-label="Local Execution Bridge"
        className="atlas-surface rounded-2xl p-5 space-y-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-[var(--atlas-text-primary)]">
              Local Execution Bridge
            </h2>
            <p className="text-xs text-[var(--atlas-text-secondary)]">
              Status:{" "}
              <span
                data-testid="bridge-status-state"
                className="font-mono font-semibold"
                style={{
                  color: isBridgeConnected
                    ? "var(--atlas-status-ok)"
                    : bridgeStatus.state === "error"
                      ? "var(--atlas-status-danger)"
                      : "var(--atlas-status-warn)",
                }}
              >
                {bridgeStatus.state}
              </span>
              {bridgeStatus.deviceId
                ? ` · Device ${bridgeStatus.deviceId.slice(0, 8)}…`
                : ""}
            </p>
          </div>
          <div className="flex gap-2">
            {!isBridgeConnected ? (
              <button
                type="button"
                disabled={bridgeBusy}
                onClick={onBridgeConnect}
                className="rounded-lg bg-[var(--atlas-accent-primary)] px-3.5 py-2 text-xs font-semibold text-slate-950 transition hover:brightness-110 disabled:opacity-50"
              >
                {bridgeBusy ? "Connecting..." : "Connect Bridge"}
              </button>
            ) : (
              <button
                type="button"
                disabled={bridgeBusy}
                onClick={onBridgeDisconnect}
                className="rounded-lg border px-3.5 py-2 text-xs font-semibold transition hover:brightness-110 disabled:opacity-50"
                style={{
                  borderColor: "rgba(248, 113, 113, 0.45)",
                  backgroundColor: "var(--atlas-status-danger-soft)",
                  color: "var(--atlas-status-danger)",
                }}
              >
                Disconnect Bridge
              </button>
            )}
          </div>
        </div>

        <div className="grid gap-3 text-xs sm:grid-cols-3">
          <div className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] px-3 py-2.5">
            <span className="text-[var(--atlas-text-muted)]">Connected</span>
            <p className="atlas-tabular mt-0.5 font-mono text-[var(--atlas-text-primary)]">
              {formatDesktopDate(bridgeStatus.connectedAt)}
            </p>
          </div>
          <div className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] px-3 py-2.5">
            <span className="text-[var(--atlas-text-muted)]">Heartbeat</span>
            <p className="atlas-tabular mt-0.5 font-mono text-[var(--atlas-text-primary)]">
              {formatDesktopDate(bridgeStatus.lastHeartbeatAt)}
            </p>
          </div>
          <div className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] px-3 py-2.5">
            <span className="text-[var(--atlas-text-muted)]">Active Runs</span>
            <p className="atlas-tabular mt-0.5 font-mono text-[var(--atlas-text-primary)]">
              {bridgeStatus.activeExecutionsCount}
            </p>
          </div>
        </div>

        {bridgeStatus.lastError && (
          <p
            role="alert"
            className="rounded-xl border px-3 py-2 text-xs"
            style={{
              borderColor: "rgba(251, 191, 36, 0.4)",
              backgroundColor: "var(--atlas-status-warn-soft)",
              color: "var(--atlas-status-warn)",
            }}
          >
            Bridge error: {bridgeStatus.lastError}
          </p>
        )}
        {bridgeNotice && (
          <p
            role="status"
            className="rounded-xl border px-3 py-2 text-xs"
            style={{
              borderColor: "rgba(52, 211, 153, 0.4)",
              backgroundColor: "var(--atlas-status-ok-soft)",
              color: "var(--atlas-status-ok)",
            }}
          >
            {bridgeNotice}
          </p>
        )}
        {bridgeError && (
          <p
            role="alert"
            className="rounded-xl border px-3 py-2 text-xs"
            style={{
              borderColor: "rgba(248, 113, 113, 0.4)",
              backgroundColor: "var(--atlas-status-danger-soft)",
              color: "var(--atlas-status-danger)",
            }}
          >
            {bridgeError}
          </p>
        )}

        <div className="border-t border-[var(--atlas-border-subtle)] pt-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="font-mono text-[11px] font-semibold uppercase tracking-wider text-[var(--atlas-text-secondary)]">
                Authorized Workspaces
              </h3>
              <p className="text-xs text-[var(--atlas-text-muted)]">
                Explicitly grant local directory access (
                <code className="font-mono text-[11px] text-[var(--atlas-text-secondary)]">
                  read_only
                </code>{" "}
                default).
              </p>
            </div>
            <div className="flex items-center gap-2">
              <select
                aria-label="Workspace Access Mode"
                value={selectedAccessMode}
                onChange={(e) =>
                  onAccessModeChange(
                    e.target.value === "read_write" ? "read_write" : "read_only",
                  )
                }
                className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-2.5 py-1.5 text-xs text-[var(--atlas-text-primary)]"
              >
                <option value="read_only">read_only</option>
                <option value="read_write">read_write</option>
              </select>
              <button
                type="button"
                disabled={!isBridgeConnected || !bridgeStatus.deviceId || workspaceBusy}
                onClick={onAuthorizeDirectory}
                className="rounded-lg border border-[var(--atlas-accent-primary)]/40 bg-[var(--atlas-accent-primary-soft)] px-3 py-1.5 text-xs font-medium text-[var(--atlas-accent-primary)] transition hover:brightness-110 disabled:opacity-50"
              >
                Authorize Directory…
              </button>
            </div>
          </div>

          {!isBridgeConnected && (
            <p className="text-xs text-[var(--atlas-text-muted)]">
              Connect the desktop bridge to bind a local workspace directory to this device.
            </p>
          )}

          {workspaces.length === 0 ? (
            <p className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] px-3.5 py-4 text-xs text-[var(--atlas-text-muted)]">
              No authorized workspaces registered.
            </p>
          ) : (
            <ul className="space-y-2">
              {workspaces.map((ws) => (
                <li
                  key={ws.id}
                  className="flex items-center justify-between gap-3 rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] px-3.5 py-2.5 text-xs"
                >
                  <div className="min-w-0">
                    <p className="truncate font-medium text-[var(--atlas-text-primary)]">
                      {ws.label}{" "}
                      <span className="ml-1 rounded-full border border-[var(--atlas-accent-primary)]/35 bg-[var(--atlas-accent-primary-soft)] px-2 py-0.5 font-mono text-[10px] text-[var(--atlas-accent-primary)]">
                        {ws.access_mode}
                      </span>
                    </p>
                    <p className="truncate font-mono text-[11px] text-[var(--atlas-text-muted)]">
                      {ws.display_path}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={workspaceBusy}
                    onClick={() => onRevokeWorkspace(ws)}
                    className="shrink-0 rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] px-2.5 py-1 text-[11px] text-[var(--atlas-text-secondary)] hover:text-[var(--atlas-text-primary)] disabled:opacity-50"
                  >
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      {/* Secondary Panels: Enrolled Devices & Agent Status */}
      <div className="grid gap-4 lg:grid-cols-2">
        <section
          aria-label="Enrolled devices"
          className="atlas-surface rounded-2xl p-4 space-y-3"
        >
          <h3 className="font-mono text-[11px] font-semibold uppercase tracking-wider text-[var(--atlas-text-secondary)]">
            Enrolled Devices ({devices.length})
          </h3>
          {devices.length === 0 ? (
            <p className="text-xs text-[var(--atlas-text-muted)]">
              No devices enrolled yet. Connect the bridge to enroll this workstation.
            </p>
          ) : (
            <ul className="space-y-2">
              {devices.slice(0, 5).map((dev) => (
                <li
                  key={dev.id}
                  className="flex items-center justify-between gap-2 rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] px-3 py-2 text-xs"
                >
                  <div className="min-w-0">
                    <p className="truncate font-medium text-[var(--atlas-text-primary)]">
                      {dev.name}{" "}
                      <span className="font-mono text-[10px] uppercase text-[var(--atlas-text-muted)]">
                        {dev.platform}
                      </span>
                    </p>
                    <p className="font-mono text-[10px] text-[var(--atlas-text-muted)]">
                      {dev.status} · key {truncateHash(dev.key_fingerprint)}
                    </p>
                  </div>
                  {onRevokeDevice && dev.status !== "revoked" && (
                    <button
                      type="button"
                      onClick={() => onRevokeDevice(dev)}
                      className="shrink-0 rounded-md border border-[var(--atlas-border-strong)] px-2 py-1 text-[10px] text-[var(--atlas-text-secondary)] hover:text-[var(--atlas-status-danger)]"
                    >
                      Revoke
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section
          aria-label="Agent status"
          className="atlas-surface rounded-2xl p-4 space-y-3"
        >
          <h3 className="font-mono text-[11px] font-semibold uppercase tracking-wider text-[var(--atlas-text-secondary)]">
            Available Agents ({activeAgents.length})
          </h3>
          {activeAgents.length === 0 ? (
            <p className="text-xs text-[var(--atlas-text-muted)]">
              No active agents loaded.
            </p>
          ) : (
            <ul className="space-y-2">
              {activeAgents.slice(0, 5).map((agent) => (
                <li
                  key={agent.id}
                  className="flex items-center justify-between gap-2 rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] px-3 py-2 text-xs"
                >
                  <div className="min-w-0">
                    <p className="truncate font-medium text-[var(--atlas-text-primary)]">
                      {agent.name}
                    </p>
                    <p className="truncate text-[11px] text-[var(--atlas-text-muted)]">
                      {agent.description}
                    </p>
                  </div>
                  <span className="shrink-0 rounded-full border border-[var(--atlas-accent-ai)]/35 bg-[var(--atlas-accent-ai-soft)] px-2 py-0.5 font-mono text-[10px] uppercase text-[var(--atlas-accent-ai)]">
                    {agent.agent_type}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
