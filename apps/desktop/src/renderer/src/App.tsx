import { FormEvent, useCallback, useEffect, useState } from "react";
import type {
  ApiErrorEnvelope,
  HealthResponse,
  ReadyResponse,
  TokenPairResponse,
  UserProfile,
} from "@atlas/shared-types";
import type { DesktopApiRequest, DesktopApiResponse, DesktopBridge } from "../../preload/index";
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
    } else {
      setStatusError("Desktop IPC bridge unavailable.");
    }
    return () => {
      cancelled = true;
    };
  }, [refreshBackendStatus]);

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

  return (
    <main className="mx-auto max-w-2xl px-6 py-8 space-y-6">
      <header className="flex items-center justify-between border-b border-slate-800 pb-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-widest text-cyan-400">
            ATLAS Desktop · M1 Foundation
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
      )}
    </main>
  );
}
