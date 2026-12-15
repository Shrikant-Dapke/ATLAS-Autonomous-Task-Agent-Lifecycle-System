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
      const res = await api.resetPassword({ token: token.trim(), new_password: newPassword });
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
      <section className="mx-auto max-w-md rounded-xl border border-slate-800 bg-slate-900/70 p-6 space-y-5">
        {message && (
          <div className="rounded-lg border border-emerald-700 bg-emerald-950/60 p-3 text-sm text-emerald-200 space-y-2">
            <p>{message}</p>
            <Link href="/login" className="inline-block text-xs font-semibold text-cyan-300 underline">
              Proceed to Sign In
            </Link>
          </div>
        )}
        {error && (
          <p className="rounded-lg border border-rose-700 bg-rose-950/60 p-3 text-sm text-rose-200">
            {error}
          </p>
        )}
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="reset-token" className="block text-xs font-medium text-slate-300">
              Reset Token
            </label>
            <input
              id="reset-token"
              type="text"
              required
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="Reset token"
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
            />
          </div>
          <div>
            <label htmlFor="reset-password" className="block text-xs font-medium text-slate-300">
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
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
            />
            <PasswordStrengthIndicator password={newPassword} />
          </div>
          <div>
            <label htmlFor="reset-confirm" className="block text-xs font-medium text-slate-300">
              Confirm New Password
            </label>
            <input
              id="reset-confirm"
              type="password"
              required
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="Confirm new password"
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
            />
          </div>
          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-lg bg-cyan-500 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-cyan-400 disabled:opacity-50"
          >
            {submitting ? "Resetting..." : "Reset Password"}
          </button>
        </form>
        <Link href="/login" className="block text-xs text-cyan-400 hover:underline">
          Back to Sign In
        </Link>
      </section>
    </AppShell>
  );
}

export default function ResetPasswordPage() {
  return (
    <Suspense fallback={<main className="p-10 text-sm text-slate-400">Loading...</main>}>
      <ResetPasswordInner />
    </Suspense>
  );
}
