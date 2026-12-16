import { FormEvent, useCallback, useEffect, useState } from "react";
import type {
  ApiErrorEnvelope,
  HealthResponse,
  ReadyResponse,
  TokenPairResponse,
  UserProfile,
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
import { performDesktopLogout } from "./desktop-logout";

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

function safeParseJson<T>(bodyText: string): T | null {
  if (!bodyText) return null;
  try {
    return JSON.parse(bodyText) as T;
  } catch {
    return null;
  }
}

export default function App() {
  const [apiBaseUrl, setApiBaseUrl] = useState("IPC Main Proxy");
  const [platform, setPlatform] = useState("desktop");
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [ready, setReady] = useState<ReadyResponse | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  // Desktop auth stores short-lived accessToken + explicit refreshToken in memory only
  // (no browser cookies, no localStorage).
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState<string | null>(null);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [isLoggingOut, setIsLoggingOut] = useState(false);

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

  useEffect(() => {
    if (!user || !accessToken) {
      setWorkspaces([]);
      return;
    }
    void refreshWorkspaces(accessToken);
  }, [user, accessToken, refreshWorkspaces]);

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
        setAccessToken(null);
        setRefreshToken(null);
        setUser(null);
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

  const isBridgeConnected = bridgeStatus.state === "connected";

  return (
    <main className="mx-auto max-w-2xl px-6 py-8 space-y-6">
      <header className="flex items-center justify-between border-b border-slate-800 pb-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-widest text-cyan-400">
            ATLAS Desktop · M3 Execution Bridge
          </p>
          <h1 className="text-xl font-semibold text-white">{platform}</h1>
        </div>
        <button
          type="button"
          onClick={() => void refreshBackendStatus()}
          className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs hover:bg-slate-800"
        >
          Check Backend
        </button>
      </header>

      <section className="grid gap-4 sm:grid-cols-2">
        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
          <p className="text-xs text-slate-400">Backend API ({apiBaseUrl})</p>
          <p className="mt-1 text-sm font-semibold">
            {health ? (
              <span className="text-emerald-400">
                {health.service} {health.version} ({health.status})
              </span>
            ) : (
              <span className="text-rose-400">{statusError ?? "Disconnected"}</span>
            )}
          </p>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
          <p className="text-xs text-slate-400">Readiness</p>
          <p className="mt-1 text-sm text-slate-200">
            {ready
              ? `${ready.status.toUpperCase()} · DB: ${ready.components.database.status} · Redis: ${ready.components.redis.status}`
              : "Unavailable"}
          </p>
        </div>
      </section>

      {authNotice && (
        <p className="rounded border border-emerald-700 bg-emerald-950/60 p-2.5 text-xs text-emerald-200">
          {authNotice}
        </p>
      )}
      {authError && (
        <p className="rounded border border-rose-700 bg-rose-950/60 p-2.5 text-xs text-rose-200">
          {authError}
        </p>
      )}
      {!user ? (
        <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 space-y-4">
          <h2 className="text-sm font-semibold text-slate-200">Sign In to ATLAS Backend</h2>
          <form onSubmit={handleLogin} className="space-y-3">
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm"
            />
            <input
              type="password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Password"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm"
            />
            <button
              type="submit"
              className="rounded-lg bg-cyan-500 px-4 py-2 text-sm font-semibold text-slate-950"
            >
              Sign In
            </button>
          </form>
        </section>
      ) : (
        <div className="space-y-4">
          <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 flex items-center justify-between">
            <div>
              <p className="text-sm font-semibold text-white">{user.full_name || user.email}</p>
              <p className="text-xs text-slate-400">
                {user.email} · {user.email_verified ? "Verified" : "Unverified"} ·{" "}
                {(user.roles && user.roles.length > 0 ? user.roles : ["USER"]).join(", ")}
              </p>
            </div>
            <div className="flex gap-2">
              {refreshToken && (
                <button
                  type="button"
                  onClick={() => void handleRefreshSession()}
                  className="rounded-lg border border-cyan-700 px-3 py-1.5 text-xs text-cyan-300 hover:bg-cyan-950"
                >
                  Rotate Token
                </button>
              )}
              <button
                type="button"
                disabled={isLoggingOut}
                onClick={() => void handleLogout()}
                className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs hover:bg-slate-800 disabled:opacity-50"
              >
                Sign Out
              </button>
            </div>
          </section>

          <section
            aria-label="Local Execution Bridge"
            className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 space-y-4"
          >
            <div className="flex items-center justify-between gap-4">
              <div>
                <h2 className="text-sm font-semibold text-slate-100">Local Execution Bridge</h2>
                <p className="text-xs text-slate-400">
                  Status:{" "}
                  <span
                    data-testid="bridge-status-state"
                    className={
                      isBridgeConnected
                        ? "font-semibold text-emerald-400"
                        : bridgeStatus.state === "error"
                          ? "font-semibold text-rose-400"
                          : "font-semibold text-amber-300"
                    }
                  >
                    {bridgeStatus.state}
                  </span>
                  {bridgeStatus.deviceId ? ` · Device ${bridgeStatus.deviceId.slice(0, 8)}…` : ""}
                </p>
              </div>
              <div className="flex gap-2">
                {!isBridgeConnected ? (
                  <button
                    type="button"
                    disabled={bridgeBusy || !accessToken}
                    onClick={() => void handleBridgeConnect()}
                    className="rounded-lg bg-cyan-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-cyan-400 disabled:opacity-50"
                  >
                    {bridgeBusy ? "Connecting..." : "Connect Bridge"}
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={bridgeBusy}
                    onClick={() => void handleBridgeDisconnect()}
                    className="rounded-lg border border-rose-700 px-3 py-1.5 text-xs text-rose-300 hover:bg-rose-950 disabled:opacity-50"
                  >
                    Disconnect Bridge
                  </button>
                )}
              </div>
            </div>

            <div className="grid gap-2 text-xs text-slate-400 sm:grid-cols-3">
              <div>
                <span className="text-slate-500">Connected:</span>{" "}
                {bridgeStatus.connectedAt ?? "—"}
              </div>
              <div>
                <span className="text-slate-500">Heartbeat:</span>{" "}
                {bridgeStatus.lastHeartbeatAt ?? "—"}
              </div>
              <div>
                <span className="text-slate-500">Active runs:</span>{" "}
                {bridgeStatus.activeExecutionsCount}
              </div>
            </div>

            {bridgeStatus.lastError && (
              <p className="rounded border border-amber-700 bg-amber-950/50 p-2 text-xs text-amber-200">
                Bridge error: {bridgeStatus.lastError}
              </p>
            )}
            {bridgeNotice && (
              <p className="rounded border border-emerald-700 bg-emerald-950/60 p-2 text-xs text-emerald-200">
                {bridgeNotice}
              </p>
            )}
            {bridgeError && (
              <p className="rounded border border-rose-700 bg-rose-950/60 p-2 text-xs text-rose-200">
                {bridgeError}
              </p>
            )}

            <div className="border-t border-slate-800 pt-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                    Authorized Workspaces
                  </h3>
                  <p className="text-xs text-slate-500">
                    Explicitly grant local directory access (`read_only` default).
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <select
                    aria-label="Workspace Access Mode"
                    value={selectedAccessMode}
                    onChange={(e) =>
                      setSelectedAccessMode(
                        e.target.value === "read_write" ? "read_write" : "read_only",
                      )
                    }
                    className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-200"
                  >
                    <option value="read_only">read_only</option>
                    <option value="read_write">read_write</option>
                  </select>
                  <button
                    type="button"
                    disabled={!isBridgeConnected || !bridgeStatus.deviceId || workspaceBusy}
                    onClick={() => void handleAuthorizeDirectory()}
                    className="rounded-lg border border-cyan-700 px-3 py-1.5 text-xs text-cyan-300 hover:bg-cyan-950 disabled:opacity-50"
                  >
                    Authorize Directory…
                  </button>
                </div>
              </div>

              {!isBridgeConnected && (
                <p className="text-xs text-slate-500">
                  Connect the desktop bridge to bind a local workspace directory to this device.
                </p>
              )}

              {workspaces.length === 0 ? (
                <p className="text-xs text-slate-400">No authorized workspaces registered.</p>
              ) : (
                <ul className="space-y-2">
                  {workspaces.map((ws) => (
                    <li
                      key={ws.id}
                      className="flex items-center justify-between gap-3 rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs"
                    >
                      <div className="min-w-0">
                        <p className="truncate font-medium text-slate-200">
                          {ws.label}{" "}
                          <span className="ml-1 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-cyan-300">
                            {ws.access_mode}
                          </span>
                        </p>
                        <p className="truncate text-slate-500">{ws.display_path}</p>
                      </div>
                      <button
                        type="button"
                        disabled={workspaceBusy}
                        onClick={() => void handleRevokeWorkspace(ws)}
                        className="shrink-0 rounded border border-slate-700 px-2.5 py-1 text-[11px] text-slate-300 hover:bg-slate-800 disabled:opacity-50"
                      >
                        Remove
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>
        </div>
      )}
    </main>
  );
}
