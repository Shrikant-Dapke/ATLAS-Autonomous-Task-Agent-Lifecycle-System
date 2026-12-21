"use client";

import Link from "next/link";
import { FormEvent, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { useAuth } from "@/lib/auth-context";
import { validateEmailAddress } from "@/lib/validation";

export default function ForgotPasswordPage() {
  const { api } = useAuth();
  const [email, setEmail] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    if (!validateEmailAddress(email)) {
      setError("Please enter a valid email address.");
      return;
    }

    setSubmitting(true);
    try {
      const res = await api.forgotPassword({ email: email.trim() });
      setMessage(res.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Request failed");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AppShell
      title="Reset Your Password"
      subtitle="Enter your email address to receive a single-use password reset link."
    >
      <section className="relative mx-auto max-w-md space-y-5 overflow-hidden rounded-2xl border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] p-6 shadow-[var(--atlas-shadow-elevated)]">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-[var(--atlas-accent-primary)]/70 to-transparent"
        />
        {message && (
          <p
            role="status"
            className="rounded-lg border border-[var(--atlas-status-ok)]/40 bg-[var(--atlas-status-ok-soft)] p-3 text-sm text-[var(--atlas-status-ok)]"
          >
            {message}
          </p>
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
              htmlFor="forgot-email"
              className="block text-xs font-medium text-[var(--atlas-text-secondary)]"
            >
              Email Address
            </label>
            <input
              id="forgot-email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              className="mt-1.5 w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-2 text-sm text-[var(--atlas-text-primary)] placeholder:text-[var(--atlas-text-muted)] focus:border-[var(--atlas-accent-primary)] focus:outline-none"
            />
          </div>
          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-lg bg-[var(--atlas-accent-primary)] px-4 py-2.5 text-sm font-semibold text-slate-950 transition hover:brightness-110 disabled:opacity-50 atlas-on-accent"
          >
            {submitting ? "Sending..." : "Send Reset Link"}
          </button>
        </form>
        <div className="flex justify-between text-xs">
          <Link
            href="/login"
            className="font-medium text-[var(--atlas-accent-primary)] hover:underline"
          >
            Back to Sign In
          </Link>
          <Link
            href="/"
            className="text-[var(--atlas-text-secondary)] hover:text-[var(--atlas-text-primary)] hover:underline"
          >
            Overview
          </Link>
        </div>
      </section>
    </AppShell>
  );
}
