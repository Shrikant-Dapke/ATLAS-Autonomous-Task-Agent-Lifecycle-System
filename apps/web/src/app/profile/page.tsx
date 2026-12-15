"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import type { SecurityEvent } from "@atlas/shared-types";
import { AppShell } from "@/components/AppShell";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import { useAuth } from "@/lib/auth-context";

function ProfileContent() {
  const { api, accessToken, profile, identities, refreshUserData, startGoogleOAuth } = useAuth();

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
      const res = await api.listSecurityEvents(accessToken, { limit: 15, offset: 0 });
      setEvents(res.items);
      setEventsTotal(res.total);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load security events.");
    } finally {
      setEventsLoading(false);
    }
  }, [accessToken, api]);

  useEffect(() => {
    void loadEvents();
  }, [loadEvents]);

  const handleSaveProfile = async (e: FormEvent) => {
    e.preventDefault();
    if (!accessToken) return;
    setError(null);
    setNotice(null);
    setSaving(true);
    try {
      await api.updateProfile(accessToken, {
        full_name: fullName.trim() || null,
        bio: bio.trim() || null,
        avatar_url: avatarUrl.trim() || null,
        timezone: timezone.trim() || "UTC",
        locale: locale.trim() || "en-US",
      });
      await refreshUserData(accessToken);
      await loadEvents();
      setNotice("Profile updated.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update profile.");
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
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to resend verification email.");
    }
  };

  const handleUnlinkOAuth = async (provider: string) => {
    if (!accessToken) return;
    setError(null);
    setNotice(null);
    try {
      const res = await api.unlinkOAuthIdentity(accessToken, provider);
      await refreshUserData(accessToken);
      await loadEvents();
      setNotice(res.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to unlink OAuth identity.");
    }
  };

  if (!profile) return null;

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

      <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-white">{profile.email}</h2>
            <p className="text-xs text-slate-400">
              Account status: <span className="text-slate-200">{profile.account_status}</span> ·{" "}
              {profile.email_verified ? (
                <span className="text-emerald-400">Verified</span>
              ) : (
                <span className="text-amber-400">Unverified</span>
              )}
            </p>
          </div>
          {!profile.email_verified && (
            <button
              type="button"
              onClick={() => void handleResendVerification()}
              className="rounded-lg border border-amber-600 px-3 py-1.5 text-xs font-medium text-amber-300 hover:bg-amber-950"
            >
              Resend Verification Email
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-slate-400">Assigned Roles:</span>
          {profile.roles.map((r) => (
            <span
              key={r}
              className="rounded-full border border-cyan-500/30 bg-cyan-500/10 px-2.5 py-0.5 font-medium text-cyan-300"
            >
              {r}
            </span>
          ))}
        </div>

        <div className="space-y-1.5">
          <p className="text-xs text-slate-400">Effective Permissions ({profile.permissions.length}):</p>
          <div className="flex flex-wrap gap-1.5">
            {profile.permissions.map((perm) => (
              <code
                key={perm}
                className="rounded border border-slate-800 bg-slate-950 px-2 py-0.5 text-[11px] text-slate-300"
              >
                {perm}
              </code>
            ))}
          </div>
        </div>
      </section>

      <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-6 space-y-4">
        <h2 className="text-base font-semibold text-white">Profile Details</h2>
        <form onSubmit={handleSaveProfile} className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="block text-xs text-slate-400">Full Name</label>
            <input
              type="text"
              maxLength={120}
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="Ada Lovelace"
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-400">Avatar URL (https://)</label>
            <input
              type="url"
              maxLength={512}
              value={avatarUrl}
              onChange={(e) => setAvatarUrl(e.target.value)}
              placeholder="https://example.com/avatar.png"
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-400">Timezone (IANA)</label>
            <input
              type="text"
              maxLength={64}
              value={timezone}
              onChange={(e) => setTimezone(e.target.value)}
              placeholder="UTC"
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-400">Locale (BCP-47)</label>
            <input
              type="text"
              maxLength={32}
              value={locale}
              onChange={(e) => setLocale(e.target.value)}
              placeholder="en-US"
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="block text-xs text-slate-400">Bio</label>
            <textarea
              rows={3}
              maxLength={500}
              value={bio}
              onChange={(e) => setBio(e.target.value)}
              placeholder="Short bio about your workspace or role"
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
            />
          </div>
          <div className="sm:col-span-2">
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-cyan-500 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-cyan-400 disabled:opacity-50"
            >
              {saving ? "Saving..." : "Save Profile"}
            </button>
          </div>
        </form>
      </section>

      <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-6 space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold text-white">Linked OAuth Accounts</h2>
          <button
            type="button"
            onClick={() => void startGoogleOAuth()}
            className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs text-white hover:bg-slate-700"
          >
            Link Google Account
          </button>
        </div>
        {identities.length === 0 ? (
          <p className="text-xs text-slate-400">No external OAuth identities linked.</p>
        ) : (
          <div className="space-y-2">
            {identities.map((item) => (
              <div
                key={item.id}
                className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-950/60 px-4 py-2.5 text-xs"
              >
                <div>
                  <span className="font-semibold uppercase text-slate-100">{item.provider}</span>{" "}
                  <span className="text-slate-400">· {item.email}</span>
                </div>
                <button
                  type="button"
                  onClick={() => void handleUnlinkOAuth(item.provider)}
                  className="rounded border border-rose-800 px-2.5 py-1 text-rose-300 hover:bg-rose-950"
                >
                  Unlink
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-6 space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold text-white">
            Account Security Events ({eventsTotal})
          </h2>
          <button
            type="button"
            onClick={() => void loadEvents()}
            className="text-xs text-cyan-400 hover:underline"
          >
            Refresh
          </button>
        </div>
        {eventsLoading ? (
          <p className="text-xs text-slate-400">Loading security events...</p>
        ) : events.length === 0 ? (
          <p className="text-xs text-slate-400">No security events recorded yet.</p>
        ) : (
          <div className="space-y-2">
            {events.map((ev) => (
              <div
                key={ev.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950/60 px-4 py-2 text-xs"
              >
                <div>
                  <span className="font-medium text-slate-100">{ev.event_type}</span>
                  <span
                    className={`ml-2 rounded px-1.5 py-0.5 text-[10px] uppercase ${
                      ev.severity === "critical"
                        ? "bg-rose-950 text-rose-300"
                        : ev.severity === "warning"
                          ? "bg-amber-950 text-amber-300"
                          : "bg-slate-800 text-slate-300"
                    }`}
                  >
                    {ev.severity}
                  </span>
                  <p className="text-slate-400">IP: {ev.ip_address || "n/a"}</p>
                </div>
                <span className="text-slate-500">
                  {new Date(ev.created_at).toLocaleString()}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

export default function ProfilePage() {
  return (
    <AppShell title="User Profile" subtitle="Inspect and manage your ATLAS identity and security activity.">
      <ProtectedRoute>
        <ProfileContent />
      </ProtectedRoute>
    </AppShell>
  );
}
