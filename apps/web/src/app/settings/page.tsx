"use client";

import { useRouter } from "next/navigation";
import { FormEvent, useCallback, useEffect, useState } from "react";
import type {
  AutonomyLevel,
  ExecutionLocation,
  ThemePreference,
} from "@atlas/shared-types";
import { AppShell } from "@/components/AppShell";
import { PasswordStrengthIndicator } from "@/components/PasswordStrengthIndicator";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import { AccountSubNav, useToast } from "@/components/shell";
import { ConfirmDialog } from "@/components/ui";
import { useAuth } from "@/lib/auth-context";
import { useTheme } from "@/lib/theme-context";
import { validatePasswordPolicy } from "@/lib/validation";

const THEME_OPTIONS: ReadonlyArray<{
  value: ThemePreference;
  label: string;
  desc: string;
}> = [
  { value: "system", label: "System", desc: "Matches your OS preference" },
  { value: "dark", label: "Dark", desc: "Obsidian Telemetry dark" },
  { value: "light", label: "Light", desc: "High-contrast light" },
];

const AUTONOMY_OPTIONS: ReadonlyArray<{
  value: AutonomyLevel;
  label: string;
  desc: string;
}> = [
  {
    value: "supervised",
    label: "Supervised",
    desc: "Pause for approval before every tool action.",
  },
  {
    value: "assisted",
    label: "Assisted",
    desc: "Auto-allow low-risk steps; confirm medium and high risk.",
  },
  {
    value: "autonomous",
    label: "Autonomous",
    desc: "Policy-bounded speed; high-risk approvals remain mandatory.",
  },
];

const LOCATION_OPTIONS: ReadonlyArray<{
  value: ExecutionLocation;
  label: string;
  desc: string;
}> = [
  {
    value: "hybrid",
    label: "Hybrid",
    desc: "Route between sandbox and local desktop as policy allows.",
  },
  {
    value: "local",
    label: "Local",
    desc: "Prefer your paired desktop device and local workspaces.",
  },
  {
    value: "remote",
    label: "Remote",
    desc: "Prefer isolated remote sandbox execution.",
  },
];

function SettingsContent() {
  const router = useRouter();
  const {
    api,
    accessToken,
    user,
    refreshUserData,
    clearAuthState,
    authedRequest,
  } = useAuth();
  const { preference: liveThemePreference, applyTheme } = useTheme();
  const { pushToast } = useToast();

  const [theme, setTheme] = useState<ThemePreference>(liveThemePreference);
  const [emailNotifications, setEmailNotifications] = useState(true);
  const [securityAlertsEmail, setSecurityAlertsEmail] = useState(true);
  const [productUpdatesEmail, setProductUpdatesEmail] = useState(false);
  const [defaultAutonomyLevel, setDefaultAutonomyLevel] =
    useState<AutonomyLevel>("assisted");
  const [defaultExecutionLocation, setDefaultExecutionLocation] =
    useState<ExecutionLocation>("hybrid");
  const [dataSharingOptIn, setDataSharingOptIn] = useState(false);
  const [savingPrefs, setSavingPrefs] = useState(false);

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [savingPassword, setSavingPassword] = useState(false);

  const [deactivatePassword, setDeactivatePassword] = useState("");
  const [deactivateReason, setDeactivateReason] = useState("");

  const [deletePassword, setDeletePassword] = useState("");
  const [deleteConfirmation, setDeleteConfirmation] = useState("");
  const [deleteImmediate, setDeleteImmediate] = useState(false);
  const [dangerBusy, setDangerBusy] = useState(false);
  const [dangerConfirm, setDangerConfirm] = useState<
    "deactivate" | "delete" | null
  >(null);

  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Keep local theme selector synchronized if user toggles theme from the header popover.
  useEffect(() => {
    setTheme(liveThemePreference);
  }, [liveThemePreference]);

  const loadPreferences = useCallback(async () => {
    if (!accessToken) return;
    try {
      const prefs = await authedRequest((token) => api.getPreferences(token));
      setTheme(prefs.theme);
      applyTheme(prefs.theme);
      setEmailNotifications(prefs.email_notifications);
      setSecurityAlertsEmail(prefs.security_alerts_email);
      setProductUpdatesEmail(prefs.product_updates_email);
      setDefaultAutonomyLevel(prefs.default_autonomy_level);
      setDefaultExecutionLocation(prefs.default_execution_location);
      setDataSharingOptIn(prefs.data_sharing_opt_in);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to load preferences.",
      );
    }
  }, [accessToken, api, applyTheme, authedRequest]);

  useEffect(() => {
    void loadPreferences();
  }, [loadPreferences]);

  const handleSavePreferences = async (e: FormEvent) => {
    e.preventDefault();
    if (!accessToken || savingPrefs) return;
    setError(null);
    setNotice(null);
    setSavingPrefs(true);
    try {
      const saved = await authedRequest((token) =>
        api.updatePreferences(token, {
          theme,
          email_notifications: emailNotifications,
          security_alerts_email: securityAlertsEmail,
          product_updates_email: productUpdatesEmail,
          default_autonomy_level: defaultAutonomyLevel,
          default_execution_location: defaultExecutionLocation,
          data_sharing_opt_in: dataSharingOptIn,
        }),
      );
      const effectiveTheme = saved?.theme ?? theme;
      setTheme(effectiveTheme);
      applyTheme(effectiveTheme);
      setNotice("Account preferences saved.");
      pushToast({
        tone: "success",
        title: "Preferences saved",
        description: `Theme synchronized to ${effectiveTheme}.`,
      });
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to update preferences.",
      );
    } finally {
      setSavingPrefs(false);
    }
  };

  const handleChangePassword = async (e: FormEvent) => {
    e.preventDefault();
    if (!accessToken || savingPassword) return;
    setError(null);
    setNotice(null);

    const policy = validatePasswordPolicy(newPassword);
    if (!policy.valid) {
      setError(policy.message ?? "Password does not meet security policy.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setError("New passwords do not match.");
      return;
    }

    setSavingPassword(true);
    try {
      const res = await authedRequest((token) =>
        api.changePassword(token, {
          current_password: user?.has_password ? currentPassword : undefined,
          new_password: newPassword,
        }),
      );
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setNotice(res.message);
      pushToast({ tone: "success", title: "Password updated" });
      await refreshUserData();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Password update failed.",
      );
    } finally {
      setSavingPassword(false);
    }
  };

  const requestDeactivate = (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (user?.has_password && !deactivatePassword) {
      setError("Enter your current password to deactivate your account.");
      return;
    }
    setDangerConfirm("deactivate");
  };

  const confirmDeactivate = async () => {
    if (!accessToken || dangerBusy) return;
    setDangerBusy(true);
    try {
      await authedRequest((token) =>
        api.deactivateAccount(token, {
          password: user?.has_password ? deactivatePassword : undefined,
          reason: deactivateReason.trim() || undefined,
        }),
      );
      setDangerConfirm(null);
      clearAuthState();
      router.replace("/login");
    } catch (err) {
      setDangerConfirm(null);
      setError(
        err instanceof Error ? err.message : "Account deactivation failed.",
      );
    } finally {
      setDangerBusy(false);
    }
  };

  const requestDelete = (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (deleteConfirmation !== "DELETE MY ACCOUNT") {
      setError('Type exactly "DELETE MY ACCOUNT" to confirm account deletion.');
      return;
    }
    if (user?.has_password && !deletePassword) {
      setError("Enter your current password to delete your account.");
      return;
    }
    setDangerConfirm("delete");
  };

  const confirmDelete = async () => {
    if (!accessToken || dangerBusy) return;
    setDangerBusy(true);
    try {
      await authedRequest((token) =>
        api.deleteAccount(token, {
          password: user?.has_password ? deletePassword : undefined,
          confirmation: "DELETE MY ACCOUNT",
          immediate: deleteImmediate,
        }),
      );
      setDangerConfirm(null);
      clearAuthState();
      router.replace("/login");
    } catch (err) {
      setDangerConfirm(null);
      setError(
        err instanceof Error ? err.message : "Account deletion failed.",
      );
    } finally {
      setDangerBusy(false);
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

      {/* Preferences & Agent Defaults */}
      <section className="rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-5 sm:p-6 space-y-5">
        <div>
          <h2 className="text-base font-semibold text-[var(--atlas-text-primary)]">
            Appearance &amp; Execution Defaults
          </h2>
          <p className="mt-0.5 text-xs text-[var(--atlas-text-muted)]">
            Synced with your ATLAS account preferences (never stored in browser
            localStorage).
          </p>
        </div>

        <form onSubmit={handleSavePreferences} className="space-y-6 text-xs">
          {/* Theme Segmented Control */}
          <div className="space-y-2">
            <span className="block font-medium text-[var(--atlas-text-secondary)]">
              Interface Theme
            </span>
            <div
              role="radiogroup"
              aria-label="Interface theme"
              className="grid grid-cols-1 gap-2 sm:grid-cols-3"
            >
              {THEME_OPTIONS.map((opt) => {
                const selected = theme === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    onClick={() => {
                      setTheme(opt.value);
                      applyTheme(opt.value);
                    }}
                    className={`rounded-xl border p-3 text-left transition-colors ${
                      selected
                        ? "border-[var(--atlas-accent-primary)]/50 bg-[var(--atlas-accent-primary-soft)] text-[var(--atlas-accent-primary)]"
                        : "border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/60 text-[var(--atlas-text-secondary)] hover:border-[var(--atlas-border-strong)]"
                    }`}
                  >
                    <p className="font-semibold">{opt.label}</p>
                    <p className="mt-0.5 text-[11px] opacity-80">{opt.desc}</p>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label className="block font-medium text-[var(--atlas-text-secondary)]">
                Default Autonomy Level
              </label>
              <select
                aria-label="Default Autonomy Level"
                value={defaultAutonomyLevel}
                onChange={(e) =>
                  setDefaultAutonomyLevel(e.target.value as AutonomyLevel)
                }
                className="w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-2 text-sm text-[var(--atlas-text-primary)] focus:border-[var(--atlas-accent-primary)] focus:outline-none"
              >
                {AUTONOMY_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <p className="text-[11px] text-[var(--atlas-text-muted)]">
                {
                  AUTONOMY_OPTIONS.find(
                    (o) => o.value === defaultAutonomyLevel,
                  )?.desc
                }
              </p>
            </div>

            <div className="space-y-1.5">
              <label className="block font-medium text-[var(--atlas-text-secondary)]">
                Default Execution Location
              </label>
              <select
                aria-label="Default Execution Location"
                value={defaultExecutionLocation}
                onChange={(e) =>
                  setDefaultExecutionLocation(
                    e.target.value as ExecutionLocation,
                  )
                }
                className="w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-2 text-sm text-[var(--atlas-text-primary)] focus:border-[var(--atlas-accent-primary)] focus:outline-none"
              >
                {LOCATION_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <p className="text-[11px] text-[var(--atlas-text-muted)]">
                {
                  LOCATION_OPTIONS.find(
                    (o) => o.value === defaultExecutionLocation,
                  )?.desc
                }
              </p>
            </div>
          </div>

          <div className="grid gap-2.5 sm:grid-cols-2">
            <label className="flex cursor-pointer items-center gap-2.5 rounded-lg border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/50 px-3 py-2 text-[var(--atlas-text-secondary)]">
              <input
                type="checkbox"
                checked={emailNotifications}
                onChange={(e) => setEmailNotifications(e.target.checked)}
              />
              General email notifications
            </label>
            <label className="flex cursor-pointer items-center gap-2.5 rounded-lg border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/50 px-3 py-2 text-[var(--atlas-text-secondary)]">
              <input
                type="checkbox"
                checked={securityAlertsEmail}
                onChange={(e) => setSecurityAlertsEmail(e.target.checked)}
              />
              Security alert emails
            </label>
            <label className="flex cursor-pointer items-center gap-2.5 rounded-lg border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/50 px-3 py-2 text-[var(--atlas-text-secondary)]">
              <input
                type="checkbox"
                checked={productUpdatesEmail}
                onChange={(e) => setProductUpdatesEmail(e.target.checked)}
              />
              Product updates
            </label>
            <label className="flex cursor-pointer items-center gap-2.5 rounded-lg border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/50 px-3 py-2 text-[var(--atlas-text-secondary)]">
              <input
                type="checkbox"
                checked={dataSharingOptIn}
                onChange={(e) => setDataSharingOptIn(e.target.checked)}
              />
              Allow cloud model context sharing by default
            </label>
          </div>

          <button
            type="submit"
            disabled={savingPrefs}
            className="rounded-lg bg-[var(--atlas-accent-primary)] px-4 py-2 text-xs font-semibold text-slate-950 transition-colors hover:brightness-110 disabled:opacity-50"
          >
            {savingPrefs ? "Saving..." : "Save Preferences"}
          </button>
        </form>
      </section>

      {/* Password Security */}
      <section className="rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-5 sm:p-6 space-y-4">
        <h2 className="text-base font-semibold text-[var(--atlas-text-primary)]">
          {user?.has_password ? "Change Password" : "Set Account Password"}
        </h2>
        <form onSubmit={handleChangePassword} className="grid gap-4 sm:grid-cols-3 text-xs">
          {user?.has_password && (
            <div className="space-y-1">
              <label className="block font-medium text-[var(--atlas-text-secondary)]">
                Current Password
              </label>
              <input
                type="password"
                required
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                className="w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-2 text-sm text-[var(--atlas-text-primary)] focus:border-[var(--atlas-accent-primary)] focus:outline-none"
              />
            </div>
          )}
          <div className="space-y-1">
            <label className="block font-medium text-[var(--atlas-text-secondary)]">
              New Password
            </label>
            <input
              type="password"
              required
              minLength={10}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className="w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-2 text-sm text-[var(--atlas-text-primary)] focus:border-[var(--atlas-accent-primary)] focus:outline-none"
            />
            <PasswordStrengthIndicator password={newPassword} />
          </div>
          <div className="space-y-1">
            <label className="block font-medium text-[var(--atlas-text-secondary)]">
              Confirm New Password
            </label>
            <input
              type="password"
              required
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              className="w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-2 text-sm text-[var(--atlas-text-primary)] focus:border-[var(--atlas-accent-primary)] focus:outline-none"
            />
          </div>
          <div className="sm:col-span-3">
            <button
              type="submit"
              disabled={savingPassword}
              className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-elevated)] px-4 py-2 text-xs font-medium text-[var(--atlas-text-primary)] hover:border-[var(--atlas-accent-primary)]/40 disabled:opacity-50"
            >
              {savingPassword ? "Updating..." : "Update Password"}
            </button>
          </div>
        </form>
      </section>

      {/* Danger Zone */}
      <section className="rounded-2xl border border-[var(--atlas-status-danger)]/40 bg-[var(--atlas-status-danger-soft)]/35 p-5 sm:p-6 space-y-6">
        <h2 className="text-base font-semibold text-[var(--atlas-status-danger)]">
          Danger Zone
        </h2>

        <form
          onSubmit={requestDeactivate}
          className="space-y-3 border-b border-[var(--atlas-status-danger)]/25 pb-6 text-xs"
        >
          <h3 className="text-sm font-semibold text-[var(--atlas-text-primary)]">
            Deactivate Account
          </h3>
          <p className="text-[var(--atlas-text-secondary)]">
            Temporarily disables sign-in and revokes all active sessions. An
            administrator can reactivate your account later.
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            {user?.has_password && (
              <input
                type="password"
                required
                aria-label="Password for account deactivation"
                value={deactivatePassword}
                onChange={(e) => setDeactivatePassword(e.target.value)}
                placeholder="Confirm password"
                className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-2 text-sm text-[var(--atlas-text-primary)]"
              />
            )}
            <input
              type="text"
              maxLength={300}
              value={deactivateReason}
              onChange={(e) => setDeactivateReason(e.target.value)}
              placeholder="Reason (optional)"
              className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-2 text-sm text-[var(--atlas-text-primary)]"
            />
          </div>
          <button
            type="submit"
            disabled={dangerBusy}
            className="rounded-lg border border-[var(--atlas-status-warn)]/50 bg-[var(--atlas-status-warn-soft)] px-4 py-2 text-xs font-semibold text-[var(--atlas-status-warn)] hover:brightness-110 disabled:opacity-50"
          >
            Deactivate Account
          </button>
        </form>

        <form onSubmit={requestDelete} className="space-y-3 text-xs">
          <h3 className="text-sm font-semibold text-[var(--atlas-text-primary)]">
            Delete Account
          </h3>
          <p className="text-[var(--atlas-text-secondary)]">
            Revokes all sessions and schedules account deletion (or immediately
            anonymizes PII). Type{" "}
            <code className="font-mono text-[var(--atlas-status-danger)]">
              DELETE MY ACCOUNT
            </code>{" "}
            to confirm.
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            {user?.has_password && (
              <input
                type="password"
                required
                aria-label="Password for account deletion"
                value={deletePassword}
                onChange={(e) => setDeletePassword(e.target.value)}
                placeholder="Confirm password"
                className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-2 text-sm text-[var(--atlas-text-primary)]"
              />
            )}
            <input
              type="text"
              required
              aria-label="Deletion confirmation phrase"
              value={deleteConfirmation}
              onChange={(e) => setDeleteConfirmation(e.target.value)}
              placeholder="DELETE MY ACCOUNT"
              className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-2 text-sm text-[var(--atlas-text-primary)]"
            />
          </div>
          <label className="flex cursor-pointer items-center gap-2 text-[var(--atlas-text-secondary)]">
            <input
              type="checkbox"
              checked={deleteImmediate}
              onChange={(e) => setDeleteImmediate(e.target.checked)}
            />
            Permanently anonymize immediately instead of 30-day scheduled
            deletion
          </label>
          <button
            type="submit"
            disabled={dangerBusy}
            className="rounded-lg bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
          >
            Delete Account
          </button>
        </form>
      </section>

      <ConfirmDialog
        open={dangerConfirm === "deactivate"}
        title="Confirm Account Deactivation"
        description="Your sign-in will be disabled and all active sessions will be revoked immediately."
        confirmLabel="Confirm Deactivation"
        tone="warning"
        isSubmitting={dangerBusy}
        onCancel={() => {
          if (!dangerBusy) setDangerConfirm(null);
        }}
        onConfirm={() => void confirmDeactivate()}
      />

      <ConfirmDialog
        open={dangerConfirm === "delete"}
        title="Confirm Account Deletion"
        description={
          deleteImmediate
            ? "This permanently anonymizes your profile and revokes all sessions immediately. This cannot be undone."
            : "This schedules your account for deletion after 30 days and revokes all active sessions immediately."
        }
        confirmLabel="Confirm Delete Account"
        tone="danger"
        isSubmitting={dangerBusy}
        onCancel={() => {
          if (!dangerBusy) setDangerConfirm(null);
        }}
        onConfirm={() => void confirmDelete()}
      />
    </div>
  );
}

export default function SettingsPage() {
  return (
    <AppShell
      title="Account Settings"
      subtitle="Manage appearance, execution defaults, password security, and account lifecycle."
    >
      <ProtectedRoute>
        <SettingsContent />
      </ProtectedRoute>
    </AppShell>
  );
}
