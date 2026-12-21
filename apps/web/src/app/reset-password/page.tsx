"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { FormEvent, Suspense, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { PasswordStrengthIndicator } from "@/components/PasswordStrengthIndicator";
import { useAuth } from "@/lib/auth-context";
import { validatePasswordPolicy } from "@/lib/validation";

function ResetPasswordInner() {
  const searchParams = useSearchParams();
  const { api } = useAuth();
  const [token, setToken] = useState(searchParams.get("token") ?? "");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);

    if (token.trim().length < 10) {
      setError("A valid reset token is required.");
      return;
    }
    const policy = validatePasswordPolicy(newPassword);
    if (!policy.valid) {
      setError(policy.message ?? "Password does not meet security policy.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }

    setSubmitting(true);
    try {
      const res = await api.resetPassword({
        token: token.trim(),
        new_password: newPassword,
      });
      setMessage(res.message);
      setNewPassword("");
      setConfirmPassword("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Password reset failed");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AppShell
      title="Choose a New Password"
      subtitle="Completing a password reset revokes all existing sessions across devices."
    >
      <section className="relative mx-auto max-w-md space-y-5 overflow-hidden rounded-2xl border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] p-6 shadow-[var(--atlas-shadow-elevated)]">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-[var(--atlas-accent-primary)]/70 to-transparent"
        />
        {message && (
          <div
            role="status"
            className="space-y-2 rounded-lg border border-[var(--atlas-status-ok)]/40 bg-[var(--atlas-status-ok-soft)] p-3 text-sm text-[var(--atlas-status-ok)]"
          >
            <p>{message}</p>
            <Link
              href="/login"
              className="inline-block text-xs font-semibold text-[var(--atlas-accent-primary)] underline"
            >
              Proceed to Sign In
            </Link>
          </div>
        )}
        {error && (
          <p
            role="alert"
            className="rounded-lg border border-[var(--atlas-status-danger)]/40 bg-[var(--atlas-status-danger-soft)] p-3 text-sm text-[var(--atlas-status-danger)]"
          >
            {error}
          </p>
        )}
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label
              htmlFor="reset-token"
              className="block text-xs font-medium text-[var(--atlas-text-secondary)]"
            >
              Reset Token
            </label>
            <input
              id="reset-token"
              type="text"
              required
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="Reset token"
              className="mt-1.5 w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-2 font-mono text-sm text-[var(--atlas-text-primary)] placeholder:text-[var(--atlas-text-muted)] focus:border-[var(--atlas-accent-primary)] focus:outline-none"
            />
          </div>
          <div>
            <label
              htmlFor="reset-password"
              className="block text-xs font-medium text-[var(--atlas-text-secondary)]"
            >
              New Password
            </label>
            <input
              id="reset-password"
              type="password"
              required
              minLength={10}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder="New password"
              className="mt-1.5 w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-2 text-sm text-[var(--atlas-text-primary)] placeholder:text-[var(--atlas-text-muted)] focus:border-[var(--atlas-accent-primary)] focus:outline-none"
            />
            <PasswordStrengthIndicator password={newPassword} />
          </div>
          <div>
            <label
              htmlFor="reset-confirm"
              className="block text-xs font-medium text-[var(--atlas-text-secondary)]"
            >
              Confirm New Password
            </label>
            <input
              id="reset-confirm"
              type="password"
              required
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="Confirm new password"
              className="mt-1.5 w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-2 text-sm text-[var(--atlas-text-primary)] placeholder:text-[var(--atlas-text-muted)] focus:border-[var(--atlas-accent-primary)] focus:outline-none"
            />
          </div>
          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-lg bg-[var(--atlas-accent-primary)] px-4 py-2.5 text-sm font-semibold text-slate-950 transition hover:brightness-110 disabled:opacity-50 atlas-on-accent"
          >
            {submitting ? "Resetting..." : "Reset Password"}
          </button>
        </form>
        <Link
          href="/login"
          className="block text-xs font-medium text-[var(--atlas-accent-primary)] hover:underline"
        >
          Back to Sign In
        </Link>
      </section>
    </AppShell>
  );
}

export default function ResetPasswordPage() {
  return (
    <Suspense
      fallback={
        <main className="p-10 text-sm text-[var(--atlas-text-muted)]">
          Loading...
        </main>
      }
    >
      <ResetPasswordInner />
    </Suspense>
  );
}
