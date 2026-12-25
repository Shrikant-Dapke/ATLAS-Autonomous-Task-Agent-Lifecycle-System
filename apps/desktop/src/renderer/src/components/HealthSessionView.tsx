import type {
  HealthResponse,
  ReadyResponse,
  UserPreferences,
  UserProfile,
  UserProfileDetail,
} from "@atlas/shared-types";

export interface HealthSessionViewProps {
  apiBaseUrl: string;
  platform: string;
  health: HealthResponse | null;
  ready: ReadyResponse | null;
  statusError: string | null;
  user: UserProfile;
  profileDetail: UserProfileDetail | null;
  preferences: UserPreferences | null;
  hasRefreshToken: boolean;
  isLoggingOut: boolean;
  theme: "dark" | "light";
  onToggleTheme: () => void;
  onRefreshStatus: () => void;
  onRotateToken: () => void;
  onLogout: () => void;
}

export function HealthSessionView({
  apiBaseUrl,
  platform,
  health,
  ready,
  statusError,
  user,
  profileDetail,
  preferences,
  hasRefreshToken,
  isLoggingOut,
  theme,
  onToggleTheme,
  onRefreshStatus,
  onRotateToken,
  onLogout,
}: HealthSessionViewProps) {
  return (
    <div className="space-y-5">
      <section
        aria-label="Backend connectivity and runtime health"
        className="atlas-surface rounded-2xl p-5 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-[var(--atlas-text-primary)]">
              Backend Connectivity &amp; Runtime Health
            </h2>
            <p className="font-mono text-[11px] text-[var(--atlas-text-muted)]">
              {apiBaseUrl} · {platform}
            </p>
          </div>
          <button
            type="button"
            onClick={onRefreshStatus}
            className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--atlas-text-primary)]"
          >
            Check Backend
          </button>
        </div>

        <div className="grid gap-3 sm:grid-cols-3 text-xs">
          <div className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] p-3.5">
            <p className="text-[var(--atlas-text-muted)]">API Liveness</p>
            <p
              className="mt-1 font-mono font-semibold"
              style={{
                color: health ? "var(--atlas-status-ok)" : "var(--atlas-status-danger)",
              }}
            >
              {health ? `${health.service} ${health.version} (${health.status})` : statusError ?? "Disconnected"}
            </p>
          </div>
          <div className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] p-3.5">
            <p className="text-[var(--atlas-text-muted)]">Database</p>
            <p className="mt-1 font-mono font-semibold text-[var(--atlas-text-primary)]">
              {ready ? ready.components.database.status.toUpperCase() : "UNAVAILABLE"}
            </p>
          </div>
          <div className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] p-3.5">
            <p className="text-[var(--atlas-text-muted)]">Redis Queue</p>
            <p className="mt-1 font-mono font-semibold text-[var(--atlas-text-primary)]">
              {ready ? ready.components.redis.status.toUpperCase() : "UNAVAILABLE"}
            </p>
          </div>
        </div>
      </section>

      <section
        aria-label="Session status"
        className="atlas-surface rounded-2xl p-5 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-[var(--atlas-text-primary)]">
              {user.full_name || user.email}
            </h2>
            <p className="text-xs text-[var(--atlas-text-secondary)]">
              {user.email} · {user.email_verified ? "Verified" : "Unverified"} ·{" "}
              {(user.roles && user.roles.length > 0 ? user.roles : ["USER"]).join(", ")}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={onToggleTheme}
              className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-1.5 text-xs text-[var(--atlas-text-primary)]"
            >
              Theme: {theme === "dark" ? "Obsidian Dark" : "Light"}
            </button>
            {hasRefreshToken && (
              <button
                type="button"
                onClick={onRotateToken}
                className="rounded-lg border border-[var(--atlas-accent-primary)]/40 bg-[var(--atlas-accent-primary-soft)] px-3 py-1.5 text-xs font-medium text-[var(--atlas-accent-primary)]"
              >
                Rotate Token
              </button>
            )}
            <button
              type="button"
              disabled={isLoggingOut}
              onClick={onLogout}
              className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--atlas-text-primary)] disabled:opacity-50"
            >
              Sign Out
            </button>
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-3 text-xs">
          <div className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] p-3">
            <p className="text-[var(--atlas-text-muted)]">Permissions</p>
            <p className="atlas-tabular mt-0.5 font-mono text-[var(--atlas-text-primary)]">
              {profileDetail?.permissions.length ?? "—"} assigned
            </p>
          </div>
          <div className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] p-3">
            <p className="text-[var(--atlas-text-muted)]">Default Autonomy</p>
            <p className="mt-0.5 font-mono capitalize text-[var(--atlas-text-primary)]">
              {preferences?.default_autonomy_level ?? "—"}
            </p>
          </div>
          <div className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] p-3">
            <p className="text-[var(--atlas-text-muted)]">Preference Theme</p>
            <p className="mt-0.5 font-mono capitalize text-[var(--atlas-text-primary)]">
              {preferences?.theme ?? theme}
            </p>
          </div>
        </div>
      </section>

      <section
        aria-label="Desktop security diagnostics"
        className="atlas-surface rounded-2xl p-5 space-y-2.5"
      >
        <h3 className="font-mono text-[11px] font-semibold uppercase tracking-wider text-[var(--atlas-text-secondary)]">
          Security Posture &amp; Diagnostics
        </h3>
        <ul className="grid gap-2 text-xs sm:grid-cols-2">
          <li className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] px-3 py-2 text-[var(--atlas-text-secondary)]">
            <span className="font-mono font-semibold text-[var(--atlas-status-ok)]">ON</span>{" "}
            contextIsolation + sandbox + nodeIntegration: false
          </li>
          <li className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] px-3 py-2 text-[var(--atlas-text-secondary)]">
            <span className="font-mono font-semibold text-[var(--atlas-status-ok)]">ON</span>{" "}
            CSP connect-src &apos;none&apos; (zero direct renderer fetches)
          </li>
          <li className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] px-3 py-2 text-[var(--atlas-text-secondary)]">
            <span className="font-mono font-semibold text-[var(--atlas-status-ok)]">ON</span>{" "}
            Memory-only token pair (zero cookies, zero localStorage)
          </li>
          <li className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] px-3 py-2 text-[var(--atlas-text-secondary)]">
            <span className="font-mono font-semibold text-[var(--atlas-status-ok)]">ON</span>{" "}
            Strict method + exact regex IPC proxy allowlist
          </li>
        </ul>
      </section>
    </div>
  );
}
