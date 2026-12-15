"use client";

import { useState } from "react";
import { AppShell } from "@/components/AppShell";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import { useAuth } from "@/lib/auth-context";

function SessionsContent() {
  const { api, accessToken, sessions, refreshUserData, logout, isLoggingOut } = useAuth();
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleRevoke = async (sessionId: string) => {
    if (!accessToken) return;
    setError(null);
    setNotice(null);
    try {
      await api.revokeSession(accessToken, sessionId);
      await refreshUserData(accessToken);
      setNotice("Session revoked.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to revoke session.");
    }
  };

  const handleLogoutAll = async () => {
    setError(null);
    setNotice(null);
    const err = await logout(true);
    if (err) setError(err);
  };

  return (
    <div className="space-y-6">
      {notice && (
        <p className="rounded-lg border border-emerald-700 bg-emerald-950/60 px-4 py-3 text-sm text-emerald-200">
          {notice}
        </p>
      )}
      {error && (
        <p className="rounded-lg border border-rose-700 bg-rose-950/60 px-4 py-3 text-sm text-rose-200">
          {error}
        </p>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-slate-400">
          Showing {sessions.length} active and recent session(s).
        </p>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => void refreshUserData()}
            className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-800"
          >
            Refresh
          </button>
          <button
            type="button"
            disabled={isLoggingOut}
            onClick={() => void handleLogoutAll()}
            className="rounded-lg border border-rose-700 px-3 py-1.5 text-xs text-rose-300 hover:bg-rose-950 disabled:opacity-50"
          >
            Sign Out All Devices
          </button>
        </div>
      </div>

      <div className="space-y-3">
        {sessions.map((sess) => (
          <div
            key={sess.id}
            className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-800 bg-slate-900/70 px-5 py-4 text-xs"
          >
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <span className="text-sm font-semibold text-white">
                  {sess.device_name || "Unknown device"}
                </span>
                <span className="rounded border border-slate-700 bg-slate-950 px-2 py-0.5 text-slate-300">
                  {sess.auth_method}
                </span>
                {sess.is_current && (
                  <span className="rounded bg-cyan-950 px-2 py-0.5 text-cyan-300">
                    Current Session
                  </span>
                )}
              </div>
              <p className="text-slate-400">
                IP: {sess.ip_address || "n/a"} · Created:{" "}
                {new Date(sess.created_at).toLocaleString()} · Expires:{" "}
                {new Date(sess.expires_at).toLocaleString()}
              </p>
              {sess.user_agent && (
                <p className="text-slate-500 break-all">UA: {sess.user_agent}</p>
              )}
              <p className={sess.revoked_at ? "text-rose-400" : "text-emerald-400"}>
                {sess.revoked_at
                  ? `Revoked (${sess.revoke_reason ?? "revoked"}) at ${new Date(
                      sess.revoked_at,
                    ).toLocaleString()}`
                  : "Active"}
              </p>
            </div>

            {!sess.revoked_at && !sess.is_current && (
              <button
                type="button"
                onClick={() => void handleRevoke(sess.id)}
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-800"
              >
                Revoke Session
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

export default function SessionsPage() {
  return (
    <AppShell
      title="Session Management"
      subtitle="Review signed-in devices and immediately revoke active refresh & access tokens."
    >
      <ProtectedRoute>
        <SessionsContent />
      </ProtectedRoute>
    </AppShell>
  );
}
