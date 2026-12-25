import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  AgentItem,
  ApiErrorEnvelope,
  DashboardSummary,
  DeviceItem,
  HealthResponse,
  ReadyResponse,
  TokenPairResponse,
  UserPreferences,
  UserProfile,
  UserProfileDetail,
  WorkspaceAccessMode,
  WorkspaceItem,
} from "@atlas/shared-types";
import type {
  DesktopApiRequest,
  DesktopApiResponse,
  DesktopBridge,
  DesktopBridgeStatus,
} from "../../preload/index";
import {
  authorizeLocalWorkspace,
  DISCONNECTED_BRIDGE_STATUS,
  fetchAuthorizedWorkspaces,
  revokeAuthorizedWorkspace,
} from "./bridge-controller";
import { ApprovalsView } from "./components/ApprovalsView";
import { BridgeWorkspacesView } from "./components/BridgeWorkspacesView";
import { DesktopShell } from "./components/DesktopShell";
import { HealthSessionView } from "./components/HealthSessionView";
import { MissionsView } from "./components/MissionsView";
import { performDesktopLogout } from "./desktop-logout";
import {
  createDesktopApiClient,
  resolveThemeFromPreference,
  safeParseJson,
  type DesktopAuthSession,
  type DesktopWorkspaceTab,
} from "./lib/desktop-api";

declare global {
  interface Window {
    atlasDesktop?: DesktopBridge;
  }
}

async function performDesktopRequest(req: DesktopApiRequest): Promise<DesktopApiResponse> {
  if (typeof window === "undefined" || !window.atlasDesktop) {
    throw new Error("Desktop IPC bridge unavailable.");
  }
  return window.atlasDesktop.apiRequest(req);
}

const POLL_INTERVAL_MS = 30_000;

export default function App() {
  const [apiBaseUrl, setApiBaseUrl] = useState("IPC Main Proxy");
  const [platform, setPlatform] = useState("ATLAS Desktop");
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [ready, setReady] = useState<ReadyResponse | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [theme, setTheme] = useState<"dark" | "light">("dark");

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  // Desktop auth stores short-lived accessToken + explicit refreshToken in memory only
  // (no browser cookies, no localStorage, no sessionStorage).
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState<string | null>(null);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [profileDetail, setProfileDetail] = useState<UserProfileDetail | null>(null);
  const [preferences, setPreferences] = useState<UserPreferences | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [isLoggingOut, setIsLoggingOut] = useState(false);

  const [activeTab, setActiveTab] = useState<DesktopWorkspaceTab>("bridge");
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [agents, setAgents] = useState<AgentItem[]>([]);
  const [devices, setDevices] = useState<DeviceItem[]>([]);

  const [bridgeStatus, setBridgeStatus] = useState<DesktopBridgeStatus>(
    DISCONNECTED_BRIDGE_STATUS,
  );
  const [bridgeBusy, setBridgeBusy] = useState(false);
  const [bridgeError, setBridgeError] = useState<string | null>(null);
  const [bridgeNotice, setBridgeNotice] = useState<string | null>(null);
  const [workspaces, setWorkspaces] = useState<WorkspaceItem[]>([]);
  const [selectedAccessMode, setSelectedAccessMode] =
    useState<WorkspaceAccessMode>("read_only");
  const [workspaceBusy, setWorkspaceBusy] = useState(false);

  const sessionRef = useRef<DesktopAuthSession | null>(null);
  sessionRef.current = accessToken
    ? {
        accessToken,
        refreshToken,
        onTokensRotated: (next) => {
          setAccessToken(next.accessToken);
          setRefreshToken(next.refreshToken);
          setUser(next.user);
        },
        onSessionExpired: (reason) => {
          setAccessToken(null);
          setRefreshToken(null);
          setUser(null);
          setProfileDetail(null);
          setPreferences(null);
          setSummary(null);
          setAgents([]);
          setDevices([]);
          setWorkspaces([]);
          setAuthError(reason);
        },
      }
    : null;

  const desktopApi = useMemo(
    () => createDesktopApiClient(performDesktopRequest, () => sessionRef.current),
    [],
  );

  // Sync Obsidian Telemetry data-theme attribute on <html>.
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  const refreshBackendStatus = useCallback(async () => {
    setStatusError(null);
    try {
      const hRes = await performDesktopRequest({ method: "GET", path: "/health" });
      const parsedHealth = safeParseJson<HealthResponse | ApiErrorEnvelope>(hRes.bodyText);
      if (!hRes.ok || !parsedHealth || "error" in parsedHealth) {
        throw new Error(
          parsedHealth && "error" in parsedHealth
            ? parsedHealth.error.message
            : `HTTP ${hRes.status}`,
        );
      }
      setHealth(parsedHealth);

      const rRes = await performDesktopRequest({ method: "GET", path: "/ready" });
      const parsedReady = safeParseJson<ReadyResponse | ApiErrorEnvelope>(rRes.bodyText);
      if (
        parsedReady &&
        !("error" in parsedReady) &&
        typeof parsedReady.status === "string" &&
        typeof parsedReady.components?.database?.status === "string" &&
        typeof parsedReady.components?.redis?.status === "string"
      ) {
        setReady(parsedReady);
      } else {
        setReady(null);
      }
    } catch (err) {
      setHealth(null);
      setReady(null);
      setStatusError(err instanceof Error ? err.message : "Backend offline");
    }
  }, []);

  const refreshWorkspaces = useCallback(async (token: string) => {
    const res = await fetchAuthorizedWorkspaces({
      accessToken: token,
      requestFn: performDesktopRequest,
    });
    if (res.ok) {
      setWorkspaces(res.workspaces);
    } else {
      setBridgeError(res.errorMessage);
    }
  }, []);

  const refreshWorkspaceTelemetry = useCallback(async () => {
    if (!sessionRef.current) return;
    const [sumRes, agentRes, devRes, profRes, prefRes] = await Promise.allSettled([
      desktopApi.fetchDashboardSummary(),
      desktopApi.fetchAgents(),
      desktopApi.fetchDevices(),
      desktopApi.fetchUserProfile(),
      desktopApi.fetchUserPreferences(),
    ]);
    if (sumRes.status === "fulfilled") setSummary(sumRes.value);
    if (agentRes.status === "fulfilled") setAgents(agentRes.value);
    if (devRes.status === "fulfilled") setDevices(devRes.value);
    if (profRes.status === "fulfilled") setProfileDetail(profRes.value);
    if (prefRes.status === "fulfilled") {
      setPreferences(prefRes.value);
      setTheme(resolveThemeFromPreference(prefRes.value.theme));
    }
  }, [desktopApi]);

  const refreshSummaryOnly = useCallback(async () => {
    if (!sessionRef.current) return;
    try {
      const next = await desktopApi.fetchDashboardSummary();
      setSummary(next);
    } catch {
      // Non-fatal badge/overview refresh failure.
    }
  }, [desktopApi]);

  useEffect(() => {
    let cancelled = false;
    let unsubscribeBridge: (() => void) | undefined;
    if (window.atlasDesktop) {
      void window.atlasDesktop
        .getAppInfo()
        .then((info) => {
          if (cancelled) return;
          setApiBaseUrl(info.apiBaseUrl);
          setPlatform(`${info.name} v${info.version} (${info.platform})`);
          void refreshBackendStatus();
        })
        .catch((err: unknown) => {
          if (cancelled) return;
          setStatusError(err instanceof Error ? err.message : "Desktop IPC error");
        });
      void window.atlasDesktop.bridge
        .getStatus()
        .then((status) => {
          if (!cancelled) {
            setBridgeStatus(status);
          }
        })
        .catch(() => {
          // Keep default disconnected status if bridge status query fails before ready.
        });
      unsubscribeBridge = window.atlasDesktop.bridge.onStatusChange((status) => {
        if (!cancelled) {
          setBridgeStatus(status);
        }
      });
    } else {
      setStatusError("Desktop IPC bridge unavailable.");
    }
    return () => {
      cancelled = true;
      unsubscribeBridge?.();
    };
  }, [refreshBackendStatus]);

  useEffect(() => {
    if (!user || !accessToken) {
      setWorkspaces([]);
      setSummary(null);
      setAgents([]);
      setDevices([]);
      setProfileDetail(null);
      setPreferences(null);
      return;
    }
    void refreshWorkspaces(accessToken);
    void refreshWorkspaceTelemetry();
  }, [user, accessToken, refreshWorkspaces, refreshWorkspaceTelemetry]);

  // Visibility-aware periodic polling for backend health and dashboard summary.
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") {
        void refreshBackendStatus();
        if (sessionRef.current) {
          void refreshSummaryOnly();
        }
      }
    }, POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [refreshBackendStatus, refreshSummaryOnly]);

  const handleLogin = async (e: FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setAuthNotice(null);
    try {
      const res = await performDesktopRequest({
        method: "POST",
        path: "/auth/desktop/login",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, password, device_name: `Desktop (${platform})` }),
      });
      const data = safeParseJson<TokenPairResponse | ApiErrorEnvelope>(res.bodyText);
      if (!res.ok || !data || "error" in data) {
        const msg =
          data && "error" in data ? data.error.message : `Sign in failed (HTTP ${res.status})`;
        throw new Error(msg);
      }
      setAccessToken(data.access_token);
      setRefreshToken(data.refresh_token);
      setUser(data.user);
      setPassword("");
      setActiveTab("bridge");
      setAuthNotice("Signed in via Desktop IPC proxy (token pair held in memory).");
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Sign in failed");
    }
  };

  const handleRefreshSession = async () => {
    if (!refreshToken) return;
    setAuthError(null);
    setAuthNotice(null);
    try {
      const res = await performDesktopRequest({
        method: "POST",
        path: "/auth/desktop/refresh",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ refresh_token: refreshToken }),
      });
      const data = safeParseJson<TokenPairResponse | ApiErrorEnvelope>(res.bodyText);
      if (!res.ok || !data || "error" in data) {
        const msg =
          data && "error" in data
            ? data.error.message
            : `Session refresh failed (HTTP ${res.status})`;
        throw new Error(msg);
      }
      setAccessToken(data.access_token);
      setRefreshToken(data.refresh_token);
      setUser(data.user);
      setAuthNotice("Desktop session token rotated.");
    } catch (err) {
      setAccessToken(null);
      setRefreshToken(null);
      setUser(null);
      setAuthError(err instanceof Error ? err.message : "Session refresh failed");
    }
  };

  const handleLogout = async () => {
    if (isLoggingOut) return;
    setIsLoggingOut(true);
    setAuthError(null);
    setAuthNotice(null);
    try {
      const result = await performDesktopLogout({
        accessToken,
        refreshToken,
        requestFn: performDesktopRequest,
      });
      if (result.revoked) {
        try {
          await window.atlasDesktop?.bridge.disconnect();
        } catch {
          // Best-effort bridge teardown during sign-out.
        }
        try {
          await window.atlasDesktop?.bridge.clearLocalWorkspaces();
        } catch {
          // Best-effort local WorkspaceRegistry cleanup during sign-out.
        }
        setBridgeStatus(DISCONNECTED_BRIDGE_STATUS);
        setBridgeError(null);
        setBridgeNotice(null);
        setWorkspaces([]);
        setSummary(null);
        setAgents([]);
        setDevices([]);
        setProfileDetail(null);
        setPreferences(null);
        setAccessToken(null);
        setRefreshToken(null);
        setUser(null);
        setActiveTab("bridge");
        setAuthNotice("Signed out.");
      } else {
        if (result.refreshedTokens) {
          setAccessToken(result.refreshedTokens.accessToken);
          setRefreshToken(result.refreshedTokens.refreshToken);
        }
        setAuthError(result.errorMessage ?? "Sign out failed; server session may still be active.");
      }
    } finally {
      setIsLoggingOut(false);
    }
  };

  const handleBridgeConnect = async () => {
    if (!accessToken || !window.atlasDesktop || bridgeBusy) return;
    setBridgeBusy(true);
    setBridgeError(null);
    setBridgeNotice(null);
    try {
      const next = await window.atlasDesktop.bridge.connect(accessToken);
      setBridgeStatus(next);
      setBridgeNotice("Desktop execution bridge connected and authenticated.");
      await refreshWorkspaces(accessToken);
      await refreshWorkspaceTelemetry();
    } catch (err) {
      setBridgeError(err instanceof Error ? err.message : "Failed to connect desktop bridge");
    } finally {
      setBridgeBusy(false);
    }
  };

  const handleBridgeDisconnect = async () => {
    if (!window.atlasDesktop || bridgeBusy) return;
    setBridgeBusy(true);
    setBridgeError(null);
    setBridgeNotice(null);
    try {
      await window.atlasDesktop.bridge.disconnect();
      setBridgeStatus(DISCONNECTED_BRIDGE_STATUS);
      setBridgeNotice("Desktop execution bridge disconnected.");
      await refreshWorkspaceTelemetry();
    } catch (err) {
      setBridgeError(err instanceof Error ? err.message : "Failed to disconnect desktop bridge");
    } finally {
      setBridgeBusy(false);
    }
  };

  const handleAuthorizeDirectory = async () => {
    if (!accessToken || !window.atlasDesktop || !bridgeStatus.deviceId || workspaceBusy) return;
    setWorkspaceBusy(true);
    setBridgeError(null);
    setBridgeNotice(null);
    try {
      const res = await authorizeLocalWorkspace({
        accessToken,
        deviceId: bridgeStatus.deviceId,
        accessMode: selectedAccessMode,
        bridgeApi: window.atlasDesktop.bridge,
        requestFn: performDesktopRequest,
      });
      if (res.status === "cancelled") {
        return;
      }
      if (res.status === "error") {
        setBridgeError(res.errorMessage);
        return;
      }
      setBridgeNotice(
        `Authorized workspace '${res.workspace.label}' (${res.workspace.access_mode}).`,
      );
      await refreshWorkspaces(accessToken);
    } finally {
      setWorkspaceBusy(false);
    }
  };

  const handleRevokeWorkspace = async (workspace: WorkspaceItem) => {
    if (!accessToken || !window.atlasDesktop || workspaceBusy) return;
    setWorkspaceBusy(true);
    setBridgeError(null);
    setBridgeNotice(null);
    try {
      const res = await revokeAuthorizedWorkspace({
        accessToken,
        workspace,
        bridgeApi: window.atlasDesktop.bridge,
        requestFn: performDesktopRequest,
      });
      if (!res.ok) {
        setBridgeError(res.errorMessage);
        return;
      }
      setBridgeNotice(`Removed workspace authorization '${workspace.label}'.`);
      await refreshWorkspaces(accessToken);
    } finally {
      setWorkspaceBusy(false);
    }
  };

  const handleRevokeDevice = async (device: DeviceItem) => {
    setBridgeError(null);
    setBridgeNotice(null);
    try {
      await desktopApi.revokeDevice(device.id);
      setBridgeNotice(`Revoked device '${device.name}'.`);
      await refreshWorkspaceTelemetry();
    } catch (err) {
      setBridgeError(err instanceof Error ? err.message : "Failed to revoke device.");
    }
  };

  const toggleTheme = () => {
    setTheme((prev) => (prev === "dark" ? "light" : "dark"));
  };

  if (!user) {
    return (
      <main className="min-h-screen bg-[var(--atlas-bg-canvas)] text-[var(--atlas-text-primary)] px-6 py-10">
        <div className="mx-auto max-w-2xl space-y-6">
          <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--atlas-border-subtle)] pb-4">
            <div className="flex items-center gap-3">
              <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-[var(--atlas-accent-primary)]/35 bg-[var(--atlas-accent-primary-soft)] font-mono text-sm font-bold text-[var(--atlas-accent-primary)]">
                A
              </span>
              <div>
                <p className="font-mono text-[10px] font-semibold uppercase tracking-widest text-[var(--atlas-accent-primary)]">
                  ATLAS Desktop · Obsidian Telemetry
                </p>
                <h1 className="text-lg font-semibold text-[var(--atlas-text-primary)]">
                  {platform}
                </h1>
              </div>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={toggleTheme}
                className="rounded-lg border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] px-3 py-1.5 text-xs text-[var(--atlas-text-secondary)] hover:text-[var(--atlas-text-primary)]"
              >
                {theme === "dark" ? "Light" : "Dark"}
              </button>
              <button
                type="button"
                onClick={() => void refreshBackendStatus()}
                className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] px-3 py-1.5 text-xs text-[var(--atlas-text-primary)]"
              >
                Check Backend
              </button>
            </div>
          </header>

          <section className="grid gap-3 sm:grid-cols-2">
            <div className="atlas-surface rounded-2xl p-4">
              <p className="font-mono text-[10px] uppercase tracking-wider text-[var(--atlas-text-muted)]">
                Backend API ({apiBaseUrl})
              </p>
              <p className="mt-1 font-mono text-sm font-semibold">
                {health ? (
                  <span style={{ color: "var(--atlas-status-ok)" }}>
                    {health.service} {health.version} ({health.status})
                  </span>
                ) : (
                  <span style={{ color: "var(--atlas-status-danger)" }}>
                    {statusError ?? "Disconnected"}
                  </span>
                )}
              </p>
            </div>
            <div className="atlas-surface rounded-2xl p-4">
              <p className="font-mono text-[10px] uppercase tracking-wider text-[var(--atlas-text-muted)]">
                Readiness
              </p>
              <p className="mt-1 font-mono text-sm text-[var(--atlas-text-secondary)]">
                {ready
                  ? `${ready.status.toUpperCase()} · DB: ${ready.components.database.status} · Redis: ${ready.components.redis.status}`
                  : "Unavailable"}
              </p>
            </div>
          </section>

          {authNotice && (
            <p
              role="status"
              className="rounded-xl border px-3 py-2.5 text-xs"
              style={{
                borderColor: "rgba(52, 211, 153, 0.4)",
                backgroundColor: "var(--atlas-status-ok-soft)",
                color: "var(--atlas-status-ok)",
              }}
            >
              {authNotice}
            </p>
          )}
          {authError && (
            <p
              role="alert"
              className="rounded-xl border px-3 py-2.5 text-xs"
              style={{
                borderColor: "rgba(248, 113, 113, 0.4)",
                backgroundColor: "var(--atlas-status-danger-soft)",
                color: "var(--atlas-status-danger)",
              }}
            >
              {authError}
            </p>
          )}

          <section className="atlas-surface rounded-2xl p-6 space-y-4">
            <div className="space-y-1">
              <h2 className="text-sm font-semibold text-[var(--atlas-text-primary)]">
                Sign In to ATLAS Backend
              </h2>
              <p className="text-xs text-[var(--atlas-text-muted)]">
                Authenticates via hardened Electron IPC proxy with zero browser cookies or localStorage tokens.
              </p>
            </div>
            <form onSubmit={handleLogin} className="space-y-3">
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className="w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-2 text-sm text-[var(--atlas-text-primary)] placeholder:text-[var(--atlas-text-muted)] focus:border-[var(--atlas-accent-primary)] focus:outline-none"
              />
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Password"
                className="w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-2 text-sm text-[var(--atlas-text-primary)] placeholder:text-[var(--atlas-text-muted)] focus:border-[var(--atlas-accent-primary)] focus:outline-none"
              />
              <button
                type="submit"
                className="rounded-lg bg-[var(--atlas-accent-primary)] px-4 py-2 text-sm font-semibold text-slate-950 transition hover:brightness-110"
              >
                Sign In
              </button>
            </form>
          </section>
        </div>
      </main>
    );
  }

  return (
    <DesktopShell
      platform={platform}
      apiBaseUrl={apiBaseUrl}
      health={health}
      ready={ready}
      statusError={statusError}
      user={user}
      activeTab={activeTab}
      pendingApprovalsCount={summary?.approvals?.pending_total ?? null}
      hasRefreshToken={Boolean(refreshToken)}
      isLoggingOut={isLoggingOut}
      theme={theme}
      notice={authNotice}
      error={authError}
      onSelectTab={setActiveTab}
      onToggleTheme={toggleTheme}
      onRefreshStatus={() => void refreshBackendStatus()}
      onRotateToken={() => void handleRefreshSession()}
      onLogout={() => void handleLogout()}
    >
      {activeTab === "bridge" && (
        <BridgeWorkspacesView
          health={health}
          ready={ready}
          summary={summary}
          agents={agents}
          devices={devices}
          bridgeStatus={bridgeStatus}
          bridgeBusy={bridgeBusy}
          bridgeError={bridgeError}
          bridgeNotice={bridgeNotice}
          workspaces={workspaces}
          selectedAccessMode={selectedAccessMode}
          workspaceBusy={workspaceBusy}
          onAccessModeChange={setSelectedAccessMode}
          onBridgeConnect={() => void handleBridgeConnect()}
          onBridgeDisconnect={() => void handleBridgeDisconnect()}
          onAuthorizeDirectory={() => void handleAuthorizeDirectory()}
          onRevokeWorkspace={(ws) => void handleRevokeWorkspace(ws)}
          onRevokeDevice={(dev) => void handleRevokeDevice(dev)}
          onNavigateMissions={() => setActiveTab("missions")}
          onNavigateApprovals={() => setActiveTab("approvals")}
        />
      )}
      {activeTab === "missions" && (
        <MissionsView
          api={desktopApi}
          userId={user.id}
          agents={agents}
          onSummaryDirty={() => void refreshSummaryOnly()}
        />
      )}
      {activeTab === "approvals" && (
        <ApprovalsView
          api={desktopApi}
          userId={user.id}
          onSummaryDirty={() => void refreshSummaryOnly()}
        />
      )}
      {activeTab === "health" && (
        <HealthSessionView
          apiBaseUrl={apiBaseUrl}
          platform={platform}
          health={health}
          ready={ready}
          statusError={statusError}
          user={user}
          profileDetail={profileDetail}
          preferences={preferences}
          hasRefreshToken={Boolean(refreshToken)}
          isLoggingOut={isLoggingOut}
          theme={theme}
          onToggleTheme={toggleTheme}
          onRefreshStatus={() => void refreshBackendStatus()}
          onRotateToken={() => void handleRefreshSession()}
          onLogout={() => void handleLogout()}
        />
      )}
    </DesktopShell>
  );
}
