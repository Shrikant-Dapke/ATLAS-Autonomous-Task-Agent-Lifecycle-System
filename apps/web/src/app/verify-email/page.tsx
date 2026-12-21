"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { FormEvent, Suspense, useEffect, useRef, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { useAuth } from "@/lib/auth-context";
import { dedupeOneShotAction } from "@/lib/auth-dedup";
import { validateEmailAddress } from "@/lib/validation";

function VerifyEmailInner() {
  const searchParams = useSearchParams();
  const { api, user, accessToken, refreshUserData } = useAuth();
  const tokenParam = searchParams.get("token") ?? "";

  const [token, setToken] = useState(tokenParam);
  const [status, setStatus] = useState<"idle" | "verifying" | "done" | "error">(
    "idle",
  );
  const [message, setMessage] = useState<string | null>(null);

  const [resendEmail, setResendEmail] = useState(user?.email ?? "");
  const [resendStatus, setResendStatus] = useState<string | null>(null);

  const accessTokenRef = useRef(accessToken);
  const refreshUserDataRef = useRef(refreshUserData);
  accessTokenRef.current = accessToken;
  refreshUserDataRef.current = refreshUserData;

  useEffect(() => {
    if (user?.email && !resendEmail) {
      setResendEmail(user.email);
    }
  }, [resendEmail, user?.email]);

  useEffect(() => {
    if (!tokenParam) return;
    let cancelled = false;
    setStatus("verifying");
    void dedupeOneShotAction(`verify-email:${tokenParam}`, () =>
      api.verifyEmail({ token: tokenParam }),
    )
      .then(async (verifiedUser) => {
        if (!cancelled) {
          setStatus("done");
          setMessage(`Email ${verifiedUser.email} verified successfully.`);
          if (accessTokenRef.current) {
            await refreshUserDataRef.current(accessTokenRef.current);
          }
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setStatus("error");
          setMessage(
            err instanceof Error ? err.message : "Verification failed.",
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [api, tokenParam]);

  const handleManualVerify = async (e: FormEvent) => {
    e.preventDefault();
    setStatus("verifying");
    try {
      const verifiedUser = await api.verifyEmail({ token: token.trim() });
      setStatus("done");
      setMessage(`Email ${verifiedUser.email} verified successfully.`);
      if (accessToken) {
        await refreshUserData(accessToken);
      }
    } catch (err) {
      setStatus("error");
      setMessage(err instanceof Error ? err.message : "Verification failed.");
    }
  };

  const handleResend = async (e: FormEvent) => {
    e.preventDefault();
    setResendStatus(null);
    if (!validateEmailAddress(resendEmail)) {
      setResendStatus("Enter a valid email address.");
      return;
    }
    try {
      const res = await api.resendVerification({ email: resendEmail.trim() });
      setResendStatus(res.message);
    } catch (err) {
      setResendStatus(
        err instanceof Error ? err.message : "Unable to resend verification.",
      );
    }
  };

  return (
    <AppShell
      title="Verify Your Email"
      subtitle="Confirm your email address using a single-use verification token."
    >
      <div className="mx-auto max-w-md space-y-6">
        <section className="relative space-y-4 overflow-hidden rounded-2xl border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] p-6 shadow-[var(--atlas-shadow-elevated)]">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-[var(--atlas-accent-primary)]/70 to-transparent"
          />
          {message && (
            <p
              role={status === "done" ? "status" : "alert"}
              className={`rounded-lg border p-3 text-sm ${
                status === "done"
                  ? "border-[var(--atlas-status-ok)]/40 bg-[var(--atlas-status-ok-soft)] text-[var(--atlas-status-ok)]"
                  : "border-[var(--atlas-status-danger)]/40 bg-[var(--atlas-status-danger-soft)] text-[var(--atlas-status-danger)]"
              }`}
            >
              {message}
            </p>
          )}
          <form onSubmit={handleManualVerify} className="space-y-4">
            <div>
              <label
                htmlFor="verify-token"
                className="block text-xs font-medium text-[var(--atlas-text-secondary)]"
              >
                Verification Token
              </label>
              <input
                id="verify-token"
                type="text"
                required
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder="Verification token"
                className="mt-1.5 w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-2 font-mono text-sm text-[var(--atlas-text-primary)] placeholder:text-[var(--atlas-text-muted)] focus:border-[var(--atlas-accent-primary)] focus:outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={status === "verifying"}
              className="w-full rounded-lg bg-[var(--atlas-accent-primary)] px-4 py-2.5 text-sm font-semibold text-slate-950 transition hover:brightness-110 disabled:opacity-50 atlas-on-accent"
            >
              {status === "verifying" ? "Verifying..." : "Verify Email"}
            </button>
          </form>
        </section>

        <section className="space-y-3 rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-6">
          <h2 className="text-sm font-semibold text-[var(--atlas-text-primary)]">
            Need a new verification link?
          </h2>
          {resendStatus && (
            <p className="text-xs text-[var(--atlas-accent-primary)]">
              {resendStatus}
            </p>
          )}
          <form onSubmit={handleResend} className="flex gap-2">
            <input
              type="email"
              required
              value={resendEmail}
              onChange={(e) => setResendEmail(e.target.value)}
              placeholder="you@example.com"
              className="flex-1 rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-2 text-sm text-[var(--atlas-text-primary)] placeholder:text-[var(--atlas-text-muted)] focus:border-[var(--atlas-accent-primary)] focus:outline-none"
            />
            <button
              type="submit"
              className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-elevated)] px-3 py-2 text-xs font-medium text-[var(--atlas-text-primary)] transition hover:border-[var(--atlas-accent-primary)]/40"
            >
              Resend
            </button>
          </form>
        </section>

        <Link
          href={user ? "/dashboard" : "/"}
          className="block text-xs font-medium text-[var(--atlas-accent-primary)] hover:underline"
        >
          {user ? "Back to Command Center" : "Back to ATLAS"}
        </Link>
      </div>
    </AppShell>
  );
}

export default function VerifyEmailPage() {
  return (
    <Suspense
      fallback={
        <main className="p-10 text-sm text-[var(--atlas-text-muted)]">
          Loading...
        </main>
      }
    >
      <VerifyEmailInner />
    </Suspense>
  );
}
