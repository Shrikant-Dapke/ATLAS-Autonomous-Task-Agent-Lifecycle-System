"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import type { SecurityEvent } from "@atlas/shared-types";
import { AppShell } from "@/components/AppShell";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import { AccountSubNav, useToast } from "@/components/shell";
import { useAuth } from "@/lib/auth-context";
import { formatDateTime } from "@/lib/format";
import { TONE_BADGE_CLASSES } from "@/lib/status-maps";

function formatSecurityEventLabel(eventType: string): string {
  const words = eventType
    .replace(/[._-]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!words.length) return eventType;
  return words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
}

function getInitials(name: string | null | undefined, email: string): string {
  if (name && name.trim()) {
    const parts = name.trim().split(/\s+/);
    if (parts.length >= 2) {
      return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
    }
    return name.trim().slice(0, 2).toUpperCase();
  }
  return email.slice(0, 2).toUpperCase() || "U";
}

function summarizeAccess(roles: readonly string[]): string {
  if (roles.includes("SUPER_ADMIN")) {
    return "Full platform governance, system agent management, and workspace control.";
  }
  if (roles.includes("ADMIN")) {
    return "User administration, audit oversight, and full personal workspace access.";
  }
  return "Standard workspace access for missions, approvals, executions, and custom agents.";
}

function ProfileContent() {
  const {
    api,
    accessToken,
    profile,
    identities,
    refreshUserData,
    startGoogleOAuth,
    authedRequest,
  } = useAuth();
  const { pushToast } = useToast();

  const [fullName, setFullName] = useState("");
  const [bio, setBio] = useState("");
  const [avatarUrl, setAvatarUrl] = useState("");
  const [timezone, setTimezone] = useState("UTC");
  const [locale, setLocale] = useState("en-US");
  const [saving, setSaving] = useState(false);

  const [events, setEvents] = useState<SecurityEvent[]>([]);
  const [eventsTotal, setEventsTotal] = useState(0);
  const [eventsLoading, setEventsLoading] = useState(false);

  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (profile) {
      setFullName(profile.full_name ?? "");
      setBio(profile.bio ?? "");
      setAvatarUrl(profile.avatar_url ?? "");
      setTimezone(profile.timezone || "UTC");
      setLocale(profile.locale || "en-US");
    }
  }, [profile]);

  const loadEvents = useCallback(async () => {
    if (!accessToken) return;
    setEventsLoading(true);
    try {
      const res = await authedRequest((token) =>
        api.listSecurityEvents(token, { limit: 15, offset: 0 }),
      );
      setEvents(res.items);
      setEventsTotal(res.total);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to load security events.",
      );
    } finally {
      setEventsLoading(false);
    }
  }, [accessToken, api, authedRequest]);

  useEffect(() => {
    void loadEvents();
  }, [loadEvents]);

  const handleSaveProfile = async (e: FormEvent) => {
    e.preventDefault();
    if (!accessToken || saving) return;
    setError(null);
    setNotice(null);
    setSaving(true);
    try {
      await authedRequest((token) =>
        api.updateProfile(token, {
          full_name: fullName.trim() || null,
          bio: bio.trim() || null,
          avatar_url: avatarUrl.trim() || null,
          timezone: timezone.trim() || "UTC",
          locale: locale.trim() || "en-US",
        }),
      );
      await refreshUserData();
      await loadEvents();
      setNotice("Profile updated.");
      pushToast({ tone: "success", title: "Profile updated" });
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to update profile.",
      );
    } finally {
      setSaving(false);
    }
  };

  const handleResendVerification = async () => {
    if (!profile) return;
    setError(null);
    setNotice(null);
    try {
      const res = await api.resendVerification({ email: profile.email });
      setNotice(res.message);
      pushToast({ tone: "info", title: "Verification email requested" });
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Unable to resend verification email.",
      );
    }
  };

  const handleUnlinkOAuth = async (provider: string) => {
    if (!accessToken) return;
    setError(null);
    setNotice(null);
    try {
      const res = await authedRequest((token) =>
        api.unlinkOAuthIdentity(token, provider),
      );
      await refreshUserData();
      await loadEvents();
      setNotice(res.message);
      pushToast({ tone: "success", title: "Account unlinked" });
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Unable to unlink OAuth identity.",
      );
    }
  };

  if (!profile) return null;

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

      {/* Identity Overview */}
      <section className="rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-5 sm:p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-4 min-w-0">
            <span
              aria-hidden="true"
              className="inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border border-[var(--atlas-accent-primary)]/40 bg-[var(--atlas-accent-primary-soft)] font-mono text-sm font-bold text-[var(--atlas-accent-primary)]"
            >
              {getInitials(profile.full_name, profile.email)}
            </span>
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="truncate text-lg font-semibold text-[var(--atlas-text-primary)]">
                  {profile.full_name || profile.email}
                </h2>
                <span
                  className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                    profile.email_verified
                      ? TONE_BADGE_CLASSES.success
                      : TONE_BADGE_CLASSES.warning
                  }`}
                >
                  {profile.email_verified ? "Verified" : "Unverified"}
                </span>
                {profile.roles.map((r) => (
                  <span
                    key={r}
                    className="rounded-full border border-[var(--atlas-accent-secondary)]/35 bg-[var(--atlas-accent-secondary)]/10 px-2 py-0.5 text-[10px] font-medium text-[var(--atlas-accent-secondary)]"
                  >
                    {r}
                  </span>
                ))}
              </div>
              <p className="truncate text-xs text-[var(--atlas-text-secondary)]">
                {profile.email} &middot; Account {profile.account_status}
              </p>
              <p className="text-xs text-[var(--atlas-text-muted)]">
                {summarizeAccess(profile.roles)}
              </p>
            </div>
          </div>

          {!profile.email_verified && (
            <button
              type="button"
              onClick={() => void handleResendVerification()}
              className="rounded-lg border border-[var(--atlas-status-warn)]/45 bg-[var(--atlas-status-warn-soft)] px-3 py-1.5 text-xs font-medium text-[var(--atlas-status-warn)] hover:brightness-110"
            >
              Resend Verification Email
            </button>
          )}
        </div>

        {/* Raw RBAC codes collapsed by default — never dumped on main profile view */}
        <details className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/50 px-4 py-3 text-xs">
          <summary className="cursor-pointer select-none font-medium text-[var(--atlas-text-secondary)] hover:text-[var(--atlas-text-primary)]">
            Technical Access &amp; Permissions ({profile.permissions.length})
          </summary>
          <div className="mt-3 flex flex-wrap gap-1.5 border-t border-[var(--atlas-border-subtle)] pt-3">
            {profile.permissions.map((perm) => (
              <code
                key={perm}
                className="rounded-md border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] px-2 py-0.5 font-mono text-[11px] text-[var(--atlas-text-secondary)]"
              >
                {perm}
              </code>
            ))}
          </div>
        </details>
      </section>

      {/* Profile Details */}
      <section className="rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-5 sm:p-6 space-y-4">
        <div>
          <h2 className="text-base font-semibold text-[var(--atlas-text-primary)]">
            Profile Details
          </h2>
          <p className="mt-0.5 text-xs text-[var(--atlas-text-muted)]">
            Keep your operator identity, timezone, and locale current.
          </p>
        </div>
        <form onSubmit={handleSaveProfile} className="grid gap-4 sm:grid-cols-2 text-xs">
          <div className="space-y-1">
            <label className="block font-medium text-[var(--atlas-text-secondary)]">
              Full Name
            </label>
            <input
              type="text"
              maxLength={120}
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="Ada Lovelace"
              className="w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-2 text-sm text-[var(--atlas-text-primary)] focus:border-[var(--atlas-accent-primary)] focus:outline-none"
            />
          </div>
          <div className="space-y-1">
            <label className="block font-medium text-[var(--atlas-text-secondary)]">
              Avatar URL (https://)
            </label>
            <input
              type="url"
              maxLength={512}
              value={avatarUrl}
              onChange={(e) => setAvatarUrl(e.target.value)}
              placeholder="https://example.com/avatar.png"
              className="w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-2 text-sm text-[var(--atlas-text-primary)] focus:border-[var(--atlas-accent-primary)] focus:outline-none"
            />
          </div>
          <div className="space-y-1">
            <label className="block font-medium text-[var(--atlas-text-secondary)]">
              Timezone (IANA)
            </label>
            <input
              type="text"
              maxLength={64}
              value={timezone}
              onChange={(e) => setTimezone(e.target.value)}
              placeholder="UTC"
              className="w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-2 font-mono text-xs text-[var(--atlas-text-primary)] focus:border-[var(--atlas-accent-primary)] focus:outline-none"
            />
          </div>
          <div className="space-y-1">
            <label className="block font-medium text-[var(--atlas-text-secondary)]">
              Locale (BCP-47)
            </label>
            <input
              type="text"
              maxLength={32}
              value={locale}
              onChange={(e) => setLocale(e.target.value)}
              placeholder="en-US"
              className="w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-2 font-mono text-xs text-[var(--atlas-text-primary)] focus:border-[var(--atlas-accent-primary)] focus:outline-none"
            />
          </div>
          <div className="space-y-1 sm:col-span-2">
            <label className="block font-medium text-[var(--atlas-text-secondary)]">
              Bio
            </label>
            <textarea
              rows={3}
              maxLength={500}
              value={bio}
              onChange={(e) => setBio(e.target.value)}
              placeholder="Short bio about your workspace or role"
              className="w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-2 text-sm text-[var(--atlas-text-primary)] focus:border-[var(--atlas-accent-primary)] focus:outline-none"
            />
          </div>
          <div className="sm:col-span-2">
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-[var(--atlas-accent-primary)] px-4 py-2 text-xs font-semibold text-slate-950 transition-colors hover:brightness-110 disabled:opacity-50"
            >
              {saving ? "Saving..." : "Save Profile"}
            </button>
          </div>
        </form>
      </section>

      {/* Linked OAuth Accounts */}
      <section className="rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-[var(--atlas-text-primary)]">
              Connected Sign-In Accounts
            </h2>
            <p className="mt-0.5 text-xs text-[var(--atlas-text-muted)]">
              External OAuth identities linked to your ATLAS account.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void startGoogleOAuth()}
            className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-1.5 text-xs font-medium text-[var(--atlas-text-primary)] hover:bg-[var(--atlas-bg-elevated)]"
          >
            Link Google Account
          </button>
        </div>

        <p className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/60 px-3.5 py-2.5 text-[11px] text-[var(--atlas-text-muted)]">
          Google Sign-In and account linking require server-configured Google
          OAuth credentials and have not been verified against live Google
          servers in this environment.
        </p>

        {identities.length === 0 ? (
          <p className="text-xs text-[var(--atlas-text-muted)]">
            No external OAuth identities linked.
          </p>
        ) : (
          <div className="space-y-2">
            {identities.map((item) => (
              <div
                key={item.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/60 px-4 py-3 text-xs"
              >
                <div>
                  <span className="font-semibold uppercase text-[var(--atlas-text-primary)]">
                    {item.provider}
                  </span>{" "}
                  <span className="text-[var(--atlas-text-secondary)]">
                    &middot; {item.email}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => void handleUnlinkOAuth(item.provider)}
                  className="rounded-lg border border-[var(--atlas-status-danger)]/45 bg-[var(--atlas-status-danger-soft)] px-2.5 py-1 text-xs font-medium text-[var(--atlas-status-danger)] hover:brightness-110"
                >
                  Unlink
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Account Security Events */}
      <section className="rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-5 sm:p-6 space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-[var(--atlas-text-primary)]">
              Recent Security Activity ({eventsTotal})
            </h2>
            <p className="mt-0.5 text-xs text-[var(--atlas-text-muted)]">
              Sign-in, profile, and account security events for your identity.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadEvents()}
            className="text-xs font-medium text-[var(--atlas-accent-primary)] hover:underline"
          >
            Refresh
          </button>
        </div>
        {eventsLoading ? (
          <p className="text-xs text-[var(--atlas-text-muted)]">
            Loading security activity...
          </p>
        ) : events.length === 0 ? (
          <p className="text-xs text-[var(--atlas-text-muted)]">
            No security events recorded yet.
          </p>
        ) : (
          <ul className="space-y-2">
            {events.map((ev) => (
              <li
                key={ev.id}
                className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/60 px-4 py-3 text-xs"
              >
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-[var(--atlas-text-primary)]">
                      {formatSecurityEventLabel(ev.event_type)}
                    </span>
                    <span
                      className={`rounded-full border px-2 py-0.5 text-[10px] font-medium uppercase ${
                        ev.severity === "critical"
                          ? TONE_BADGE_CLASSES.danger
                          : ev.severity === "warning"
                            ? TONE_BADGE_CLASSES.warning
                            : TONE_BADGE_CLASSES.neutral
                      }`}
                    >
                      {ev.severity}
                    </span>
                  </div>
                  <details className="text-[11px] text-[var(--atlas-text-muted)]">
                    <summary className="cursor-pointer select-none hover:text-[var(--atlas-text-secondary)]">
                      Technical details
                    </summary>
                    <p className="mt-1 font-mono">
                      Event: {ev.event_type} &middot; IP: {ev.ip_address || "n/a"}
                    </p>
                  </details>
                </div>
                <time
                  dateTime={ev.created_at}
                  className="tabular-nums text-[11px] text-[var(--atlas-text-muted)] shrink-0"
                >
                  {formatDateTime(ev.created_at)}
                </time>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

export default function ProfilePage() {
  return (
    <AppShell
      title="User Profile"
      subtitle="Manage your ATLAS identity, connected accounts, and security activity."
    >
      <ProtectedRoute>
        <ProfileContent />
      </ProtectedRoute>
    </AppShell>
  );
}
