import type { ReactNode } from "react";
import type { HealthResponse, ReadyResponse, UserProfile } from "@atlas/shared-types";
import type { DesktopWorkspaceTab } from "../lib/desktop-api";

export interface DesktopShellProps {
  platform: string;
  apiBaseUrl: string;
  health: HealthResponse | null;
  ready: ReadyResponse | null;
  statusError: string | null;
  user: UserProfile;
  activeTab: DesktopWorkspaceTab;
  pendingApprovalsCount: number | null;
  hasRefreshToken: boolean;
  isLoggingOut: boolean;
  theme: "dark" | "light";
  onSelectTab: (tab: DesktopWorkspaceTab) => void;
  onToggleTheme: () => void;
  onRefreshStatus: () => void;
  onRotateToken: () => void;
  onLogout: () => void;
  notice?: string | null;
  error?: string | null;
  children: ReactNode;
}

const NAV_ITEMS: ReadonlyArray<{ id: DesktopWorkspaceTab; label: string }> = [
  { id: "bridge", label: "Bridge" },
  { id: "missions", label: "Missions" },
  { id: "approvals", label: "Approvals" },
  { id: "health", label: "Health & Session" },
];

export function DesktopShell({
  platform,
  apiBaseUrl,
  health,
  ready,
  statusError,
  user,
  activeTab,
  pendingApprovalsCount,
  hasRefreshToken,
  isLoggingOut,
  theme,
  onSelectTab,
  onToggleTheme,
  onRefreshStatus,
  onRotateToken,
  onLogout,
  notice,
  error,
  children,
}: DesktopShellProps) {
  return (
    <div className="flex min-h-screen bg-[var(--atlas-bg-canvas)] text-[var(--atlas-text-primary)]">
      <aside
        aria-label="Desktop workspace navigation"
        className="flex w-52 shrink-0 flex-col border-r border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-rail)]"
      >
        <div className="flex h-14 items-center gap-2.5 border-b border-[var(--atlas-border-subtle)] px-4">
          <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-[var(--atlas-accent-primary)]/35 bg-[var(--atlas-accent-primary-soft)] font-mono text-xs font-bold text-[var(--atlas-accent-primary)]">
            A
          </span>
          <div className="min-w-0 leading-tight">
            <p className="truncate text-xs font-semibold tracking-wide text-[var(--atlas-text-primary)]">
              ATLAS Desktop
            </p>
            <p className="truncate text-[10px] text-[var(--atlas-text-muted)]">
              Obsidian Telemetry
            </p>
          </div>
        </div>

        <nav className="flex-1 space-y-1 p-2.5">
          {NAV_ITEMS.map((item) => {
            const active = activeTab === item.id;
            const showBadge =
              item.id === "approvals" &&
              typeof pendingApprovalsCount === "number" &&
              pendingApprovalsCount > 0;
            return (
              <button
                key={item.id}
                type="button"
                aria-current={active ? "page" : undefined}
                onClick={() => onSelectTab(item.id)}
                className={`flex w-full items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-xs font-medium transition-colors ${
                  active
                    ? "border-[var(--atlas-accent-primary)]/35 bg-[var(--atlas-accent-primary-soft)] text-[var(--atlas-accent-primary)]"
                    : "border-transparent text-[var(--atlas-text-secondary)] hover:bg-[var(--atlas-bg-elevated)] hover:text-[var(--atlas-text-primary)]"
                }`}
              >
                <span className="truncate">{item.label}</span>
                {showBadge && (
                  <span
                    aria-label={`${pendingApprovalsCount} pending`}
                    className="atlas-tabular rounded-full border border-[var(--atlas-status-warn)]/45 bg-[var(--atlas-status-warn-soft)] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[var(--atlas-status-warn)]"
                  >
                    {pendingApprovalsCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="border-t border-[var(--atlas-border-subtle)] p-3 space-y-2 text-[11px]">
          <p className="truncate font-medium text-[var(--atlas-text-primary)]">
            {user.full_name || user.email}
          </p>
          <p className="truncate text-[var(--atlas-text-muted)]">{user.email}</p>
          <button
            type="button"
            onClick={onToggleTheme}
            className="w-full rounded-lg border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] px-2.5 py-1.5 text-[11px] text-[var(--atlas-text-secondary)] hover:text-[var(--atlas-text-primary)]"
          >
            Switch to {theme === "dark" ? "Light" : "Dark"}
          </button>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-rail)] px-5 py-3">
          <div className="min-w-0 space-y-0.5">
            <h1 className="truncate text-sm font-semibold text-[var(--atlas-text-primary)]">
              {platform}
            </h1>
            <p className="truncate font-mono text-[11px] text-[var(--atlas-text-muted)]">
              {health ? (
                <span style={{ color: "var(--atlas-status-ok)" }}>
                  {health.service} {health.version} ({health.status})
                </span>
              ) : (
                <span style={{ color: "var(--atlas-status-danger)" }}>
                  {statusError ?? "Disconnected"}
                </span>
              )}
              {" · "}
              {ready
                ? `${ready.status.toUpperCase()} · DB: ${ready.components.database.status} · Redis: ${ready.components.redis.status}`
                : "Unavailable"}
              {" · "}
              {apiBaseUrl}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onRefreshStatus}
              className="rounded-lg border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] px-2.5 py-1.5 text-xs text-[var(--atlas-text-secondary)] hover:text-[var(--atlas-text-primary)]"
            >
              Check Backend
            </button>
            {hasRefreshToken && (
              <button
                type="button"
                onClick={onRotateToken}
                className="rounded-lg border border-[var(--atlas-accent-primary)]/40 bg-[var(--atlas-accent-primary-soft)] px-2.5 py-1.5 text-xs font-medium text-[var(--atlas-accent-primary)]"
              >
                Rotate Token
              </button>
            )}
            <button
              type="button"
              disabled={isLoggingOut}
              onClick={onLogout}
              className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] px-2.5 py-1.5 text-xs font-medium text-[var(--atlas-text-primary)] disabled:opacity-50"
            >
              Sign Out
            </button>
          </div>
        </header>

        <main className="flex-1 overflow-y-auto p-5 space-y-4">
          {notice && (
            <p
              role="status"
              className="rounded-xl border px-3 py-2 text-xs"
              style={{
                borderColor: "rgba(52, 211, 153, 0.4)",
                backgroundColor: "var(--atlas-status-ok-soft)",
                color: "var(--atlas-status-ok)",
              }}
            >
              {notice}
            </p>
          )}
          {error && (
            <p
              role="alert"
              className="rounded-xl border px-3 py-2 text-xs"
              style={{
                borderColor: "rgba(248, 113, 113, 0.4)",
                backgroundColor: "var(--atlas-status-danger-soft)",
                color: "var(--atlas-status-danger)",
              }}
            >
              {error}
            </p>
          )}
          {children}
        </main>
      </div>
    </div>
  );
}
