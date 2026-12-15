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
import { useAuth } from "@/lib/auth-context";
import { validatePasswordPolicy } from "@/lib/validation";

function SettingsContent() {
  const router = useRouter();
  const { api, accessToken, user, refreshUserData, clearAuthState } = useAuth();

  const [theme, setTheme] = useState<ThemePreference>("system");
  const [emailNotifications, setEmailNotifications] = useState(true);
  const [securityAlertsEmail, setSecurityAlertsEmail] = useState(true);
  const [productUpdatesEmail, setProductUpdatesEmail] = useState(false);
  const [defaultAutonomyLevel, setDefaultAutonomyLevel] = useState<AutonomyLevel>("assisted");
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

  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadPreferences = useCallback(async () => {
    if (!accessToken) return;
    try {
      const prefs = await api.getPreferences(accessToken);
      setTheme(prefs.theme);
      setEmailNotifications(prefs.email_notifications);
      setSecurityAlertsEmail(prefs.security_alerts_email);
      setProductUpdatesEmail(prefs.product_updates_email);
      setDefaultAutonomyLevel(prefs.default_autonomy_level);
      setDefaultExecutionLocation(prefs.default_execution_location);
      setDataSharingOptIn(prefs.data_sharing_opt_in);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load preferences.");
    }
  }, [accessToken, api]);

  useEffect(() => {
    void loadPreferences();
  }, [loadPreferences]);

  const handleSavePreferences = async (e: FormEvent) => {
    e.preventDefault();
    if (!accessToken) return;
    setError(null);
    setNotice(null);
    setSavingPrefs(true);
    try {
      await api.updatePreferences(accessToken, {
        theme,
        email_notifications: emailNotifications,
        security_alerts_email: securityAlertsEmail,
        product_updates_email: productUpdatesEmail,
        default_autonomy_level: defaultAutonomyLevel,
        default_execution_location: defaultExecutionLocation,
        data_sharing_opt_in: dataSharingOptIn,
      });
      setNotice("Account preferences saved.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update preferences.");
    } finally {
      setSavingPrefs(false);
    }
  };

  const handleChangePassword = async (e: FormEvent) => {
    e.preventDefault();
    if (!accessToken) return;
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
      const res = await api.changePassword(accessToken, {
        current_password: user?.has_password ? currentPassword : undefined,
        new_password: newPassword,
      });
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setNotice(res.message);
      await refreshUserData(accessToken);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Password update failed.");
    } finally {
      setSavingPassword(false);
    }
  };

  const handleDeactivate = async (e: FormEvent) => {
    e.preventDefault();
    if (!accessToken) return;
    setError(null);
    setNotice(null);
    setDangerBusy(true);
    try {
      await api.deactivateAccount(accessToken, {
        password: user?.has_password ? deactivatePassword : undefined,
        reason: deactivateReason.trim() || undefined,
      });
      clearAuthState();
      router.replace("/login");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Account deactivation failed.");
    } finally {
      setDangerBusy(false);
    }
  };

  const handleDelete = async (e: FormEvent) => {
    e.preventDefault();
    if (!accessToken) return;
    setError(null);
    setNotice(null);
    if (deleteConfirmation !== "DELETE MY ACCOUNT") {
      setError('Type exactly "DELETE MY ACCOUNT" to confirm account deletion.');
      return;
    }

    setDangerBusy(true);
    try {
      await api.deleteAccount(accessToken, {
        password: user?.has_password ? deletePassword : undefined,
        confirmation: "DELETE MY ACCOUNT",
        immediate: deleteImmediate,
      });
      clearAuthState();
      router.replace("/login");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Account deletion failed.");
    } finally {
      setDangerBusy(false);
    }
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

      <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-6 space-y-4">
        <h2 className="text-base font-semibold text-white">Preferences &amp; Agent Defaults</h2>
        <form onSubmit={handleSavePreferences} className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-3">
            <div>
              <label className="block text-xs text-slate-400">Theme</label>
              <select
                value={theme}
                onChange={(e) => setTheme(e.target.value as ThemePreference)}
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
              >
                <option value="system">System</option>
                <option value="dark">Dark</option>
                <option value="light">Light</option>
              </select>
            </div>
            <div>
              <label className="block text-xs text-slate-400">Default Autonomy Level</label>
              <select
                value={defaultAutonomyLevel}
                onChange={(e) => setDefaultAutonomyLevel(e.target.value as AutonomyLevel)}
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
              >
                <option value="supervised">Supervised</option>
                <option value="assisted">Assisted</option>
                <option value="autonomous">Autonomous</option>
              </select>
            </div>
            <div>
              <label className="block text-xs text-slate-400">Default Execution Location</label>
              <select
                value={defaultExecutionLocation}
                onChange={(e) =>
                  setDefaultExecutionLocation(e.target.value as ExecutionLocation)
                }
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
              >
                <option value="hybrid">Hybrid</option>
                <option value="local">Local</option>
                <option value="remote">Remote</option>
              </select>
            </div>
          </div>

          <div className="grid gap-2 sm:grid-cols-2 text-sm">
            <label className="flex items-center gap-2 text-slate-300">
              <input
                type="checkbox"
                checked={emailNotifications}
                onChange={(e) => setEmailNotifications(e.target.checked)}
              />
              General email notifications
            </label>
            <label className="flex items-center gap-2 text-slate-300">
              <input
                type="checkbox"
                checked={securityAlertsEmail}
                onChange={(e) => setSecurityAlertsEmail(e.target.checked)}
              />
              Security alert emails
            </label>
            <label className="flex items-center gap-2 text-slate-300">
              <input
                type="checkbox"
                checked={productUpdatesEmail}
                onChange={(e) => setProductUpdatesEmail(e.target.checked)}
              />
              Product updates
            </label>
            <label className="flex items-center gap-2 text-slate-300">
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
            className="rounded-lg bg-cyan-500 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-cyan-400 disabled:opacity-50"
          >
            {savingPrefs ? "Saving..." : "Save Preferences"}
          </button>
        </form>
      </section>

      <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-6 space-y-4">
        <h2 className="text-base font-semibold text-white">
          {user?.has_password ? "Change Password" : "Set Account Password"}
        </h2>
        <form onSubmit={handleChangePassword} className="grid gap-4 sm:grid-cols-3">
          {user?.has_password && (
            <div>
              <label className="block text-xs text-slate-400">Current Password</label>
              <input
                type="password"
                required
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
              />
            </div>
          )}
          <div>
            <label className="block text-xs text-slate-400">New Password</label>
            <input
              type="password"
              required
              minLength={10}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
            />
            <PasswordStrengthIndicator password={newPassword} />
          </div>
          <div>
            <label className="block text-xs text-slate-400">Confirm New Password</label>
            <input
              type="password"
              required
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
            />
          </div>
          <div className="sm:col-span-3">
            <button
              type="submit"
              disabled={savingPassword}
              className="rounded-lg bg-slate-800 px-4 py-2 text-sm font-medium text-white hover:bg-slate-700 disabled:opacity-50"
            >
              {savingPassword ? "Updating..." : "Update Password"}
            </button>
          </div>
        </form>
      </section>

      <section className="rounded-xl border border-rose-900/70 bg-rose-950/20 p-6 space-y-6">
        <h2 className="text-base font-semibold text-rose-200">Danger Zone</h2>

        <form onSubmit={handleDeactivate} className="space-y-3 border-b border-rose-900/40 pb-6">
          <h3 className="text-sm font-semibold text-white">Deactivate Account</h3>
          <p className="text-xs text-slate-400">
            Temporarily disables sign-in and revokes all active sessions. An administrator can
            reactivate your account later.
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            {user?.has_password && (
              <input
                type="password"
                required
                value={deactivatePassword}
                onChange={(e) => setDeactivatePassword(e.target.value)}
                placeholder="Confirm password"
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
              />
            )}
            <input
              type="text"
              maxLength={300}
              value={deactivateReason}
              onChange={(e) => setDeactivateReason(e.target.value)}
              placeholder="Reason (optional)"
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
            />
          </div>
          <button
            type="submit"
            disabled={dangerBusy}
            className="rounded-lg border border-amber-700 bg-amber-950/50 px-4 py-2 text-xs font-semibold text-amber-200 hover:bg-amber-900/50 disabled:opacity-50"
          >
            Deactivate Account
          </button>
        </form>

        <form onSubmit={handleDelete} className="space-y-3">
          <h3 className="text-sm font-semibold text-white">Delete Account</h3>
          <p className="text-xs text-slate-400">
            Revokes all sessions and schedules account deletion (or immediately anonymizes PII).
            Type <code className="text-rose-300">DELETE MY ACCOUNT</code> to confirm.
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            {user?.has_password && (
              <input
                type="password"
                required
                value={deletePassword}
                onChange={(e) => setDeletePassword(e.target.value)}
                placeholder="Confirm password"
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
              />
            )}
            <input
              type="text"
              required
              value={deleteConfirmation}
              onChange={(e) => setDeleteConfirmation(e.target.value)}
              placeholder="DELETE MY ACCOUNT"
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
            />
          </div>
          <label className="flex items-center gap-2 text-xs text-slate-300">
            <input
              type="checkbox"
              checked={deleteImmediate}
              onChange={(e) => setDeleteImmediate(e.target.checked)}
            />
            Permanently anonymize immediately instead of 30-day scheduled deletion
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
    </div>
  );
}

export default function SettingsPage() {
  return (
    <AppShell
      title="Account Settings"
      subtitle="Manage execution preferences, notification settings, password security, and account lifecycle."
    >
      <ProtectedRoute>
        <SettingsContent />
      </ProtectedRoute>
    </AppShell>
  );
}
