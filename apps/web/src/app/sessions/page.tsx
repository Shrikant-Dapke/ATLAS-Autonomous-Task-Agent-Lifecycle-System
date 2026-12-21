"use client";

import { useState } from "react";
import { AppShell } from "@/components/AppShell";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import { AccountSubNav, useToast } from "@/components/shell";
import { ConfirmDialog } from "@/components/ui";
import { useAuth } from "@/lib/auth-context";
import { formatDateTime } from "@/lib/format";
import { TONE_BADGE_CLASSES } from "@/lib/status-maps";

function SessionsContent() {
  const {
    api,
    accessToken,
    sessions,
    refreshUserData,
    logout,
    isLoggingOut,
    authedRequest,
  } = useAuth();
  const { pushToast } = useToast();
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [revokeTargetId, setRevokeTargetId] = useState<string | null>(null);
  const [revokeAllOpen, setRevokeAllOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const activeCount = sessions.filter((s) => !s.revoked_at).length;

  const confirmRevokeSingle = async () => {
    if (!accessToken || !revokeTargetId || busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await authedRequest((token) => api.revokeSession(token, revokeTargetId));
      await refreshUserData();
      setRevokeTargetId(null);
      setNotice("Session revoked.");
      pushToast({ tone: "success", title: "Session revoked" });
    } catch (err) {
      setRevokeTargetId(null);
      setError(
        err instanceof Error ? err.message : "Failed to revoke session.",
      );
    } finally {
      setBusy(false);
    }
  };

  const confirmLogoutAll = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const err = await logout(true);
      setRevokeAllOpen(false);
      if (err) setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <AccountSubNav />

      {notice && (
        <p
          role="status"
          className="rounded-xl border border-[var(--atlas-status-ok)]/40 bg-[var(--atlas-status-ok-soft)] px-4 py-3 text-xs text-[var(--atlas-status-ok)]"
        >
          {notice}
        </p>
      )}
      {error && (
        <p
          role="alert"
          className="rounded-xl border border-[var(--atlas-status-danger)]/45 bg-[var(--atlas-status-danger-soft)] px-4 py-3 text-xs text-[var(--atlas-status-danger)]"
        >
          {error}
        </p>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] px-5 py-4">
        <div className="space-y-0.5">
          <p className="text-sm font-semibold text-[var(--atlas-text-primary)] tabular-nums">
            {activeCount} active{" "}
            {activeCount === 1 ? "session" : "sessions"}
          </p>
          <p className="text-xs text-[var(--atlas-text-muted)]">
            Tokens are stored exclusively as HttpOnly cookies and are never
            exposed here.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => void refreshUserData()}
            className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-1.5 text-xs font-medium text-[var(--atlas-text-primary)] hover:bg-[var(--atlas-bg-elevated)]"
          >
            Refresh
          </button>
          <button
            type="button"
            disabled={isLoggingOut || busy}
            onClick={() => setRevokeAllOpen(true)}
            className="rounded-lg border border-[var(--atlas-status-danger)]/45 bg-[var(--atlas-status-danger-soft)] px-3 py-1.5 text-xs font-medium text-[var(--atlas-status-danger)] hover:brightness-110 disabled:opacity-50"
          >
            Sign Out All Devices
          </button>
        </div>
      </div>

      <ul className="space-y-3" aria-label="Device sessions">
        {sessions.map((sess) => (
          <li
            key={sess.id}
            className={`flex flex-wrap items-start justify-between gap-4 rounded-2xl border bg-[var(--atlas-bg-surface)] p-5 text-xs ${
              sess.is_current
                ? "border-[var(--atlas-accent-primary)]/40"
                : "border-[var(--atlas-border-subtle)]"
            }`}
          >
            <div className="space-y-2 min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-semibold text-[var(--atlas-text-primary)]">
                  {sess.device_name || "Browser session"}
                </span>
                <span className="rounded-md border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-2 py-0.5 font-mono text-[10px] text-[var(--atlas-text-secondary)]">
                  {sess.auth_method}
                </span>
                {sess.is_current && (
                  <span className="rounded-full border border-[var(--atlas-accent-primary)]/35 bg-[var(--atlas-accent-primary-soft)] px-2 py-0.5 text-[10px] font-medium text-[var(--atlas-accent-primary)]">
                    Current Session
                  </span>
                )}
                <span
                  className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                    sess.revoked_at
                      ? TONE_BADGE_CLASSES.danger
                      : TONE_BADGE_CLASSES.success
                  }`}
                >
                  {sess.revoked_at ? "Revoked" : "Active"}
                </span>
              </div>
              <p className="tabular-nums text-[var(--atlas-text-secondary)]">
                Signed in {formatDateTime(sess.created_at)} &middot; Expires{" "}
                {formatDateTime(sess.expires_at)}
              </p>
              {sess.revoked_at && (
                <p className="text-[11px] text-[var(--atlas-status-danger)]">
                  Revoked ({sess.revoke_reason ?? "revoked"}) at{" "}
                  {formatDateTime(sess.revoked_at)}
                </p>
              )}

              <details className="text-[11px] text-[var(--atlas-text-muted)]">
                <summary className="cursor-pointer select-none hover:text-[var(--atlas-text-secondary)]">
                  Technical Details
                </summary>
                <div className="mt-1.5 space-y-0.5 font-mono break-all">
                  <p>IP: {sess.ip_address || "n/a"}</p>
                  {sess.user_agent && <p>User-Agent: {sess.user_agent}</p>}
                </div>
              </details>
            </div>

            {!sess.revoked_at && !sess.is_current && (
              <button
                type="button"
                onClick={() => setRevokeTargetId(sess.id)}
                className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-1.5 text-xs font-medium text-[var(--atlas-text-primary)] hover:border-[var(--atlas-status-danger)]/45 hover:text-[var(--atlas-status-danger)]"
              >
                Revoke Session
              </button>
            )}
          </li>
        ))}
      </ul>

      <ConfirmDialog
        open={revokeTargetId !== null}
        title="Revoke Device Session"
        description="This immediately invalidates the selected session's refresh and access credentials."
        confirmLabel="Confirm Revoke"
        tone="warning"
        isSubmitting={busy}
        onCancel={() => {
          if (!busy) setRevokeTargetId(null);
        }}
        onConfirm={() => void confirmRevokeSingle()}
      />

      <ConfirmDialog
        open={revokeAllOpen}
        title="Sign Out All Devices"
        description="This revokes every active session including your current device and signs you out."
        confirmLabel="Confirm Sign Out All"
        tone="danger"
        isSubmitting={busy || isLoggingOut}
        onCancel={() => {
          if (!busy) setRevokeAllOpen(false);
        }}
        onConfirm={() => void confirmLogoutAll()}
      />
    </div>
  );
}

export default function SessionsPage() {
  return (
    <AppShell
      title="Session Management"
      subtitle="Review signed-in devices and revoke active sessions securely."
    >
      <ProtectedRoute>
        <SessionsContent />
      </ProtectedRoute>
    </AppShell>
  );
}
