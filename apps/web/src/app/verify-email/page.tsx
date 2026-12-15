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
  const [status, setStatus] = useState<"idle" | "verifying" | "done" | "error">("idle");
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
          setMessage(err instanceof Error ? err.message : "Verification failed.");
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
      setResendStatus(err instanceof Error ? err.message : "Unable to resend verification.");
    }
  };

  return (
    <AppShell
      title="Verify Your Email"
      subtitle="Confirm your email address using a single-use verification token."
    >
      <div className="mx-auto max-w-md space-y-6">
        <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-6 space-y-4">
          {message && (
            <p
              className={`rounded-lg border p-3 text-sm ${
                status === "done"
                  ? "border-emerald-700 bg-emerald-950/60 text-emerald-200"
                  : "border-rose-700 bg-rose-950/60 text-rose-200"
              }`}
            >
              {message}
            </p>
          )}
          <form onSubmit={handleManualVerify} className="space-y-4">
            <div>
              <label htmlFor="verify-token" className="block text-xs font-medium text-slate-300">
                Verification Token
              </label>
              <input
                id="verify-token"
                type="text"
                required
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder="Verification token"
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
              />
            </div>
            <button
              type="submit"
              disabled={status === "verifying"}
              className="w-full rounded-lg bg-cyan-500 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-cyan-400 disabled:opacity-50"
            >
              {status === "verifying" ? "Verifying..." : "Verify Email"}
            </button>
          </form>
        </section>

        <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-6 space-y-3">
          <h2 className="text-sm font-semibold text-slate-200">Need a new verification link?</h2>
          {resendStatus && <p className="text-xs text-cyan-300">{resendStatus}</p>}
          <form onSubmit={handleResend} className="flex gap-2">
            <input
              type="email"
              required
              value={resendEmail}
              onChange={(e) => setResendEmail(e.target.value)}
              placeholder="you@example.com"
              className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
            />
            <button
              type="submit"
              className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-medium text-white hover:bg-slate-700"
            >
              Resend
            </button>
          </form>
        </section>

        <Link href="/" className="block text-xs text-cyan-400 hover:underline">
          Back to ATLAS
        </Link>
      </div>
    </AppShell>
  );
}

export default function VerifyEmailPage() {
  return (
    <Suspense fallback={<main className="p-10 text-sm text-slate-400">Loading...</main>}>
      <VerifyEmailInner />
    </Suspense>
  );
}
