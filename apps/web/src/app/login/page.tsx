"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { FormEvent, Suspense, useEffect, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { useAuth } from "@/lib/auth-context";
import {
  buildAuthRouteWithNext,
  DEFAULT_POST_AUTH_PATH,
  resolvePostAuthPath,
} from "@/lib/post-auth-redirect";
import { validateEmailAddress } from "@/lib/validation";

function LoginInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const rawNext = searchParams.get("next");
  const nextPath = resolvePostAuthPath(rawNext, DEFAULT_POST_AUTH_PATH);
  const { user, isBootstrapping, authNotice, setAuthNotice, login, startGoogleOAuth } =
    useAuth();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isBootstrapping && user) {
      router.replace(nextPath);
    }
  }, [isBootstrapping, nextPath, router, user]);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setAuthNotice(null);
    if (!validateEmailAddress(email)) {
      setError("Please enter a valid email address.");
      return;
    }
    if (!password) {
      setError("Password is required.");
      return;
    }

    setSubmitting(true);
    try {
      await login({
        email: email.trim(),
        password,
        device_name: "Web Dashboard",
      });
      setPassword("");
      router.replace(nextPath);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign in failed.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleGoogle = async () => {
    setError(null);
    try {
      await startGoogleOAuth(nextPath);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Unable to start Google OAuth.",
      );
    }
  };

  return (
    <AppShell
      title="Sign In to ATLAS"
      subtitle="Authenticate with your ATLAS credentials or linked Google account."
    >
      <section className="relative mx-auto max-w-md space-y-5 overflow-hidden rounded-2xl border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] p-6 shadow-[var(--atlas-shadow-elevated)]">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-[var(--atlas-accent-primary)]/70 to-transparent"
        />

        {authNotice && (
          <div
            role="status"
            className="rounded-lg border border-[var(--atlas-status-ok)]/40 bg-[var(--atlas-status-ok-soft)] px-4 py-3 text-xs text-[var(--atlas-status-ok)]"
          >
            {authNotice}
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="rounded-lg border border-[var(--atlas-status-danger)]/40 bg-[var(--atlas-status-danger-soft)] px-4 py-3 text-sm text-[var(--atlas-status-danger)]"
          >
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label
              htmlFor="login-email"
              className="block text-xs font-medium text-[var(--atlas-text-secondary)]"
            >
              Email Address
            </label>
            <input
              id="login-email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              className="mt-1.5 w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-2 text-sm text-[var(--atlas-text-primary)] placeholder:text-[var(--atlas-text-muted)] focus:border-[var(--atlas-accent-primary)] focus:outline-none"
            />
          </div>

          <div>
            <div className="flex items-center justify-between">
              <label
                htmlFor="login-password"
                className="block text-xs font-medium text-[var(--atlas-text-secondary)]"
              >
                Password
              </label>
              <Link
                href="/forgot-password"
                className="text-xs text-[var(--atlas-accent-primary)] hover:underline"
              >
                Forgot password?
              </Link>
            </div>
            <input
              id="login-password"
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Enter your password"
              className="mt-1.5 w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-2 text-sm text-[var(--atlas-text-primary)] placeholder:text-[var(--atlas-text-muted)] focus:border-[var(--atlas-accent-primary)] focus:outline-none"
            />
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-lg bg-[var(--atlas-accent-primary)] px-4 py-2.5 text-sm font-semibold text-slate-950 transition hover:brightness-110 disabled:opacity-50 atlas-on-accent"
          >
            {submitting ? "Signing In..." : "Sign In"}
          </button>
        </form>

        <div className="relative py-1">
          <div className="absolute inset-0 flex items-center">
            <div className="w-full border-t border-[var(--atlas-border-subtle)]" />
          </div>
          <div className="relative flex justify-center text-xs uppercase">
            <span className="bg-[var(--atlas-bg-surface)] px-2.5 font-mono text-[10px] tracking-wider text-[var(--atlas-text-muted)]">
              Or
            </span>
          </div>
        </div>

        <button
          type="button"
          onClick={() => void handleGoogle()}
          className="w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-elevated)] px-4 py-2 text-sm font-medium text-[var(--atlas-text-primary)] transition hover:border-[var(--atlas-accent-primary)]/40"
        >
          Continue with Google
        </button>

        <p className="text-center text-xs text-[var(--atlas-text-secondary)]">
          Need an account?{" "}
          <Link
            href={buildAuthRouteWithNext("/register", rawNext)}
            className="font-medium text-[var(--atlas-accent-primary)] hover:underline"
          >
            Create one
          </Link>
        </p>
      </section>
    </AppShell>
  );
}

export default function LoginPage() {
  return (
    <Suspense
      fallback={
        <main className="p-10 text-sm text-[var(--atlas-text-muted)]">
          Loading...
        </main>
      }
    >
      <LoginInner />
    </Suspense>
  );
}
