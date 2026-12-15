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
      <section className="mx-auto max-w-md rounded-xl border border-slate-800 bg-slate-900/70 p-6 space-y-5">
        {message && (
          <p className="rounded-lg border border-emerald-700 bg-emerald-950/60 p-3 text-sm text-emerald-200">
            {message}
          </p>
        )}
        {error && (
          <p className="rounded-lg border border-rose-700 bg-rose-950/60 p-3 text-sm text-rose-200">
            {error}
          </p>
        )}
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="forgot-email" className="block text-xs font-medium text-slate-300">
              Email Address
            </label>
            <input
              id="forgot-email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
            />
          </div>
          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-lg bg-cyan-500 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-cyan-400 disabled:opacity-50"
          >
            {submitting ? "Sending..." : "Send Reset Link"}
          </button>
        </form>
        <div className="flex justify-between text-xs">
          <Link href="/login" className="text-cyan-400 hover:underline">
            Back to Sign In
          </Link>
          <Link href="/" className="text-slate-400 hover:underline">
            Overview
          </Link>
        </div>
      </section>
    </AppShell>
  );
}
