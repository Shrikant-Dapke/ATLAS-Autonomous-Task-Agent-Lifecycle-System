"use client";

import Link from "next/link";
import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import type {
  HealthResponse,
  OAuthIdentityInfo,
  ReadyResponse,
  SessionInfo,
  UserProfile,
  WebAuthResponse,
} from "@atlas/shared-types";
import { AtlasApiClient, AtlasApiError } from "@/lib/api-client";
import { isValidReadyResponse } from "@/lib/ready-guard";
import {
  dedupeSilentRefresh,
  getSilentRefreshGeneration,
  resetSilentRefreshCache,
  SilentRefreshAbortedError,
} from "@/lib/auth-dedup";

export default function HomePage() {
  const api = useMemo(() => new AtlasApiClient(), []);

  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [ready, setReady] = useState<ReadyResponse | null>(null);
  const [backendError, setBackendError] = useState<string | null>(null);

  const [mode, setMode] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [fullName, setFullName] = useState("");

  // Web access token lives in memory only; refresh_token stays in backend HttpOnly cookie.
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [identities, setIdentities] = useState<OAuthIdentityInfo[]>([]);

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const checkBackend = useCallback(async () => {
    setBackendError(null);
    try {
      const h = await api.health();
      setHealth(h);
      const r = await api.ready();
      if (isValidReadyResponse(r)) {
        setReady(r);
      } else {
        setReady(null);
        setBackendError("Readiness response malformed or unavailable");
      }
    } catch (err) {
      setHealth(null);
      setReady(null);
      setBackendError(err instanceof Error ? err.message : "Backend unreachable");
    }
  }, [api]);

  const loadAuthenticatedState = useCallback(
    async (token: string) => {
      const [me, sess, oauth] = await Promise.all([
        api.me(token),
        api.listSessions(token),
        api.listOAuthIdentities(token),
      ]);
      setUser(me);
      setSessions(sess);
      setIdentities(oauth);
    },
    [api],
  );

  useEffect(() => {
    let cancelled = false;
    const mountGen = getSilentRefreshGeneration();

    void checkBackend();
    void dedupeSilentRefresh(() => api.refresh())
      .then((pair) => {
        if (cancelled || mountGen !== getSilentRefreshGeneration()) {
          return;
        }
        setAccessToken(pair.access_token);
        setUser(pair.user);
        return loadAuthenticatedState(pair.access_token);
      })
      .catch((err: unknown) => {
        if (cancelled || err instanceof SilentRefreshAbortedError) {
          return;
        }
        if (mountGen === getSilentRefreshGeneration()) {
          setAccessToken(null);
          setUser(null);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [api, checkBackend, loadAuthenticatedState]);

  const applySessionTokens = (pair: WebAuthResponse) => {
    setAccessToken(pair.access_token);
    setUser(pair.user);
  };

  const handleAuthSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setErrorMessage(null);
    setStatusMessage(null);
    resetSilentRefreshCache();
    try {
      const pair =
        mode === "register"
          ? await api.register({
              email,
              password,
              full_name: fullName || undefined,
              device_name: "Web Dashboard",
            })
          : await api.login({
              email,
              password,
              device_name: "Web Dashboard",
            });
      applySessionTokens(pair);
      await loadAuthenticatedState(pair.access_token);
      setStatusMessage(
        mode === "register"
          ? "Registered. Check your email for verification instructions."
          : "Signed in.",
      );
      setPassword("");
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Authentication failed");
    }
  };

  const handleGoogleLogin = async () => {
    setErrorMessage(null);
    try {
      const res = await api.startGoogleOAuth(accessToken);
      window.location.href = res.authorization_url;
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Unable to start Google OAuth");
    }
  };

  const handleLogout = async (allDevices = false) => {
    if (!accessToken || isLoggingOut) return;
    setIsLoggingOut(true);
    setErrorMessage(null);
    setStatusMessage(null);
    resetSilentRefreshCache();
    let signoutError: string | null = null;
    try {
      if (allDevices) {
        await api.logoutAll(accessToken);
      } else {
        await api.logout(accessToken);
      }
    } catch (err) {
      // Only retry refresh once when logout fails with HTTP 401 (e.g. expired access token).
      if (err instanceof AtlasApiError && err.status === 401) {
        try {
          const refreshed = await api.refresh();
          if (allDevices) {
            await api.logoutAll(refreshed.access_token);
          } else {
            await api.logout(refreshed.access_token);
          }
        } catch (retryErr) {
          signoutError =
            retryErr instanceof Error ? retryErr.message : "Sign out request failed";
        }
      } else {
        signoutError = err instanceof Error ? err.message : "Sign out request failed";
      }
    } finally {
      setIsLoggingOut(false);
      setAccessToken(null);
      setUser(null);
      setSessions([]);
      setIdentities([]);
      if (signoutError) {
        setErrorMessage(signoutError);
      } else {
        setStatusMessage(allDevices ? "Signed out of all devices." : "Signed out.");
      }
    }
  };

  const handleUnlinkOAuth = async (provider: string) => {
    if (!accessToken) return;
    setErrorMessage(null);
    try {
      const res = await api.unlinkOAuthIdentity(accessToken, provider);
      await loadAuthenticatedState(accessToken);
      setStatusMessage(res.message);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to unlink OAuth identity");
    }
  };

  const handleRevokeSession = async (sessionId: string) => {
    if (!accessToken) return;
    setErrorMessage(null);
    try {
      await api.revokeSession(accessToken, sessionId);
      await loadAuthenticatedState(accessToken);
      setStatusMessage("Session revoked.");
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to revoke session");
    }
  };

  const handleResendVerification = async () => {
    if (!user) return;
    setErrorMessage(null);
    try {
      const res = await api.resendVerification({ email: user.email });
      setStatusMessage(res.message);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to resend verification");
    }
  };

  const handleChangePassword = async (event: FormEvent) => {
    event.preventDefault();
    if (!accessToken) return;
    setErrorMessage(null);
    try {
      const res = await api.changePassword(accessToken, {
        current_password: user?.has_password ? currentPassword : undefined,
        new_password: newPassword,
      });
      setCurrentPassword("");
      setNewPassword("");
      setStatusMessage(res.message);
      await loadAuthenticatedState(accessToken);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Password change failed");
    }
  };

  return (
    <main className="mx-auto max-w-4xl px-6 py-10 space-y-8">
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-6">
        <div>
          <p className="text-xs font-semibold uppercase tracking-widest text-cyan-400">
            ATLAS v0.1.0 · M1 Foundation
          </p>
          <h1 className="text-2xl font-semibold text-white">
            Autonomous Task &amp; Learning Agent System
          </h1>
        </div>
        <button
          type="button"
          onClick={() => void checkBackend()}
          className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm text-slate-200 hover:bg-slate-800"
        >
          Refresh Status
        </button>
      </header>

      <section className="grid gap-4 sm:grid-cols-2">
        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
          <h2 className="text-sm font-medium text-slate-300">Backend Liveness</h2>
          <p className="mt-2 text-lg font-semibold">
            {health ? (
              <span className="text-emerald-400">
                {health.service} ({health.status}) · {health.environment}
              </span>
            ) : (
              <span className="text-rose-400">{backendError ?? "Disconnected"}</span>
            )}
          </p>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
          <h2 className="text-sm font-medium text-slate-300">Infrastructure Readiness</h2>
          <p className="mt-2 text-sm text-slate-200">
            {ready ? (
              <>
                Status: <strong className="uppercase">{ready.status}</strong> · DB:{" "}
                {ready.components.database.status} · Redis: {ready.components.redis.status}
              </>
            ) : (
              "Unavailable"
            )}
          </p>
        </div>
      </section>

      {statusMessage && (
        <div className="rounded-lg border border-emerald-700 bg-emerald-950/60 px-4 py-3 text-sm text-emerald-200">
          {statusMessage}
        </div>
      )}
      {errorMessage && (
        <div className="rounded-lg border border-rose-700 bg-rose-950/60 px-4 py-3 text-sm text-rose-200">
          {errorMessage}
        </div>
      )}

      {!user ? (
        <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-6 space-y-5">
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setMode("login")}
              className={`rounded-lg px-4 py-2 text-sm font-medium ${
                mode === "login"
                  ? "bg-cyan-500 text-slate-950"
                  : "bg-slate-800 text-slate-300 hover:bg-slate-700"
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => setMode("register")}
              className={`rounded-lg px-4 py-2 text-sm font-medium ${
                mode === "register"
                  ? "bg-cyan-500 text-slate-950"
                  : "bg-slate-800 text-slate-300 hover:bg-slate-700"
              }`}
            >
              Create Account
            </button>
          </div>

          <form onSubmit={handleAuthSubmit} className="space-y-4">
            {mode === "register" && (
              <div>
                <label className="block text-xs text-slate-400">Full Name</label>
                <input
                  type="text"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm"
                  placeholder="Ada Lovelace"
                />
              </div>
            )}
            <div>
              <label className="block text-xs text-slate-400">Email</label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm"
                placeholder="you@example.com"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-400">Password</label>
              <input
                type="password"
                required
                minLength={10}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm"
                placeholder="Minimum 10 characters with letters & numbers"
              />
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="submit"
                className="rounded-lg bg-cyan-500 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-cyan-400"
              >
                {mode === "register" ? "Register" : "Sign In"}
              </button>
              <button
                type="button"
                onClick={() => void handleGoogleLogin()}
                className="rounded-lg border border-slate-700 bg-slate-800 px-4 py-2 text-sm font-medium text-white hover:bg-slate-700"
              >
                Continue with Google
              </button>
              <Link
                href="/forgot-password"
                className="text-sm text-cyan-400 hover:underline ml-auto"
              >
                Forgot password?
              </Link>
            </div>
          </form>
        </section>
      ) : (
        <div className="space-y-6">
          <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-6 flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-lg font-semibold text-white">
                {user.full_name || user.email}
              </h2>
              <p className="text-sm text-slate-400">
                {user.email} ·{" "}
                {user.email_verified ? (
                  <span className="text-emerald-400">Email verified</span>
                ) : (
                  <span className="text-amber-400">Email unverified</span>
                )}
              </p>
              <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-400">
                <span>Linked OAuth:</span>
                {identities.length > 0 ? (
                  identities.map((item) => (
                    <span
                      key={item.id}
                      className="inline-flex items-center gap-1.5 rounded border border-slate-700 bg-slate-950 px-2 py-0.5 text-slate-200"
                    >
                      {item.provider}
                      <button
                        type="button"
                        onClick={() => void handleUnlinkOAuth(item.provider)}
                        className="text-rose-400 hover:text-rose-300"
                      >
                        Unlink
                      </button>
                    </span>
                  ))
                ) : (
                  <span>None</span>
                )}
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              {!user.email_verified && (
                <button
                  type="button"
                  onClick={() => void handleResendVerification()}
                  className="rounded-lg border border-amber-600 px-3 py-1.5 text-xs font-medium text-amber-300 hover:bg-amber-950"
                >
                  Resend Verification
                </button>
              )}
              <button
                type="button"
                onClick={() => void handleGoogleLogin()}
                className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-800"
              >
                Link Google
              </button>
              <button
                type="button"
                disabled={isLoggingOut}
                onClick={() => void handleLogout(false)}
                className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-800 disabled:opacity-50"
              >
                Sign Out
              </button>
              <button
                type="button"
                disabled={isLoggingOut}
                onClick={() => void handleLogout(true)}
                className="rounded-lg border border-rose-700 px-3 py-1.5 text-xs text-rose-300 hover:bg-rose-950 disabled:opacity-50"
              >
                Sign Out All Devices
              </button>
            </div>
          </section>

          <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-6 space-y-3">
            <h3 className="text-sm font-semibold text-slate-200">Active &amp; Recent Sessions</h3>
            <div className="space-y-2">
              {sessions.map((sess) => (
                <div
                  key={sess.id}
                  className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-950/60 px-4 py-2 text-xs"
                >
                  <div>
                    <span className="font-medium text-slate-100">
                      {sess.device_name || "Unknown device"} ({sess.auth_method})
                    </span>
                    {sess.is_current && (
                      <span className="ml-2 rounded bg-cyan-950 px-1.5 py-0.5 text-cyan-300">
                        current
                      </span>
                    )}
                    <p className="text-slate-400">
                      IP: {sess.ip_address || "n/a"} ·{" "}
                      {sess.revoked_at ? `Revoked (${sess.revoke_reason})` : "Active"}
                    </p>
                  </div>
                  {!sess.revoked_at && !sess.is_current && (
                    <button
                      type="button"
                      onClick={() => void handleRevokeSession(sess.id)}
                      className="rounded border border-slate-700 px-2.5 py-1 text-slate-300 hover:bg-slate-800"
                    >
                      Revoke
                    </button>
                  )}
                </div>
              ))}
            </div>
          </section>

          <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-6">
            <h3 className="text-sm font-semibold text-slate-200">
              {user.has_password ? "Change Password" : "Set Account Password"}
            </h3>
            <form onSubmit={handleChangePassword} className="mt-3 grid gap-3 sm:grid-cols-3">
              {user.has_password && (
                <input
                  type="password"
                  required
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  placeholder="Current password"
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm"
                />
              )}
              <input
                type="password"
                required
                minLength={10}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="New password"
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm"
              />
              <button
                type="submit"
                className="rounded-lg bg-slate-800 px-4 py-2 text-sm font-medium text-white hover:bg-slate-700"
              >
                Update Password
              </button>
            </form>
          </section>
        </div>
      )}
    </main>
  );
}
