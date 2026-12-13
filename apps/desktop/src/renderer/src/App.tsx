import { FormEvent, useCallback, useEffect, useState } from "react";
import type {
  ApiErrorEnvelope,
  HealthResponse,
  ReadyResponse,
  TokenPairResponse,
  UserProfile,
} from "@atlas/shared-types";

interface DesktopBridge {
  getAppInfo: () => Promise<{
    name: string;
    version: string;
    platform: string;
    apiBaseUrl: string;
  }>;
  openExternal: (url: string) => Promise<void>;
}

declare global {
  interface Window {
    atlasDesktop?: DesktopBridge;
  }
}

export default function App() {
  const [apiBaseUrl, setApiBaseUrl] = useState("http://localhost:8000/api/v1");
  const [platform, setPlatform] = useState("desktop");
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [ready, setReady] = useState<ReadyResponse | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);

  const refreshBackendStatus = useCallback(async (baseUrl: string) => {
    setStatusError(null);
    try {
      const hRes = await fetch(`${baseUrl}/health`);
      if (!hRes.ok) throw new Error(`HTTP ${hRes.status}`);
      setHealth((await hRes.json()) as HealthResponse);

      const rRes = await fetch(`${baseUrl}/ready`);
      setReady((await rRes.json()) as ReadyResponse);
    } catch (err) {
      setHealth(null);
      setReady(null);
      setStatusError(err instanceof Error ? err.message : "Backend offline");
    }
  }, []);

  useEffect(() => {
    if (window.atlasDesktop) {
      void window.atlasDesktop.getAppInfo().then((info) => {
        setApiBaseUrl(info.apiBaseUrl);
        setPlatform(`${info.name} v${info.version} (${info.platform})`);
        void refreshBackendStatus(info.apiBaseUrl);
      });
    } else {
      void refreshBackendStatus(apiBaseUrl);
    }
  }, [apiBaseUrl, refreshBackendStatus]);

  const handleLogin = async (e: FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    try {
      const res = await fetch(`${apiBaseUrl}/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password, device_name: `Desktop (${platform})` }),
      });
      const data = (await res.json()) as TokenPairResponse | ApiErrorEnvelope;
      if (!res.ok || "error" in data) {
        const msg = "error" in data ? data.error.message : "Sign in failed";
        throw new Error(msg);
      }
      setAccessToken(data.access_token);
      setUser(data.user);
      setPassword("");
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Sign in failed");
    }
  };

  const handleLogout = async () => {
    if (accessToken) {
      await fetch(`${apiBaseUrl}/auth/logout`, {
        method: "POST",
        headers: { Authorization: `Bearer ${accessToken}` },
      }).catch(() => undefined);
    }
    setAccessToken(null);
    setUser(null);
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
          onClick={() => void refreshBackendStatus(apiBaseUrl)}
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

      {!user ? (
        <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 space-y-4">
          <h2 className="text-sm font-semibold text-slate-200">Sign In to ATLAS Backend</h2>
          {authError && (
            <p className="rounded border border-rose-700 bg-rose-950/60 p-2.5 text-xs text-rose-200">
              {authError}
            </p>
          )}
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
              {user.email} · {user.email_verified ? "Verified" : "Unverified"}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void handleLogout()}
            className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs hover:bg-slate-800"
          >
            Sign Out
          </button>
        </section>
      )}
    </main>
  );
}
