"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { FormEvent, Suspense, useEffect, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { PasswordStrengthIndicator } from "@/components/PasswordStrengthIndicator";
import { useAuth } from "@/lib/auth-context";
import {
  buildAuthRouteWithNext,
  DEFAULT_POST_AUTH_PATH,
  resolvePostAuthPath,
} from "@/lib/post-auth-redirect";
import { validateEmailAddress, validatePasswordPolicy } from "@/lib/validation";

function RegisterInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const rawNext = searchParams.get("next");
  const nextPath = resolvePostAuthPath(rawNext, DEFAULT_POST_AUTH_PATH);
  const { user, isBootstrapping, register, startGoogleOAuth } = useAuth();

  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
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

    if (!validateEmailAddress(email)) {
      setError("Please enter a valid email address.");
      return;
    }
    const policy = validatePasswordPolicy(password);
    if (!policy.valid) {
      setError(policy.message ?? "Password does not meet security policy.");
      return;
    }
    if (password !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }

    setSubmitting(true);
    try {
      await register({
        email: email.trim(),
        password,
        full_name: fullName.trim() || undefined,
        device_name: "Web Dashboard",
      });
      setPassword("");
      setConfirmPassword("");
      router.replace(nextPath);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Registration failed.");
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
      title="Create an ATLAS Account"
      subtitle="Register with email and password or sign in with Google."
    >
      <section className="relative mx-auto max-w-md space-y-5 overflow-hidden rounded-2xl border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] p-6 shadow-[var(--atlas-shadow-elevated)]">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-[var(--atlas-accent-primary)]/70 to-transparent"
        />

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
              htmlFor="reg-name"
              className="block text-xs font-medium text-[var(--atlas-text-secondary)]"
            >
              Full Name (optional)
            </label>
            <input
              id="reg-name"
              type="text"
              maxLength={120}
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="Ada Lovelace"
              className="mt-1.5 w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-2 text-sm text-[var(--atlas-text-primary)] placeholder:text-[var(--atlas-text-muted)] focus:border-[var(--atlas-accent-primary)] focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor="reg-email"
              className="block text-xs font-medium text-[var(--atlas-text-secondary)]"
            >
              Email Address
            </label>
            <input
              id="reg-email"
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
            <label
              htmlFor="reg-password"
              className="block text-xs font-medium text-[var(--atlas-text-secondary)]"
            >
              Password
            </label>
            <input
              id="reg-password"
              type="password"
              required
              minLength={10}
              maxLength={128}
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Minimum 10 characters with letters & numbers"
              className="mt-1.5 w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-2 text-sm text-[var(--atlas-text-primary)] placeholder:text-[var(--atlas-text-muted)] focus:border-[var(--atlas-accent-primary)] focus:outline-none"
            />
            <PasswordStrengthIndicator password={password} />
          </div>

          <div>
            <label
              htmlFor="reg-confirm"
              className="block text-xs font-medium text-[var(--atlas-text-secondary)]"
            >
              Confirm Password
            </label>
            <input
              id="reg-confirm"
              type="password"
              required
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="Repeat password"
              className="mt-1.5 w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-2 text-sm text-[var(--atlas-text-primary)] placeholder:text-[var(--atlas-text-muted)] focus:border-[var(--atlas-accent-primary)] focus:outline-none"
            />
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-lg bg-[var(--atlas-accent-primary)] px-4 py-2.5 text-sm font-semibold text-slate-950 transition hover:brightness-110 disabled:opacity-50 atlas-on-accent"
          >
            {submitting ? "Creating Account..." : "Register"}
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
          Already have an account?{" "}
          <Link
            href={buildAuthRouteWithNext("/login", rawNext)}
            className="font-medium text-[var(--atlas-accent-primary)] hover:underline"
          >
            Sign in
          </Link>
        </p>
      </section>
    </AppShell>
  );
}

export default function RegisterPage() {
  return (
    <Suspense
      fallback={
        <main className="p-10 text-sm text-[var(--atlas-text-muted)]">
          Loading...
        </main>
      }
    >
      <RegisterInner />
    </Suspense>
  );
}
