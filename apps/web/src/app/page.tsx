"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { FormEvent, Suspense, useCallback, useEffect, useRef, useState } from "react";
import type { HealthResponse, ReadyResponse } from "@atlas/shared-types";
import { PasswordStrengthIndicator } from "@/components/PasswordStrengthIndicator";
import { useAuth } from "@/lib/auth-context";
import {
  DEFAULT_POST_AUTH_PATH,
  resolvePostAuthPath,
} from "@/lib/post-auth-redirect";
import { isValidReadyResponse } from "@/lib/ready-guard";
import { validateEmailAddress, validatePasswordPolicy } from "@/lib/validation";

const CAPABILITIES = [
  {
    title: "Goal-First Delegation",
    detail: "Describe an objective in plain language and let ATLAS structure the mission.",
    tone: "var(--atlas-accent-primary)",
  },
  {
    title: "Transparent Planning",
    detail: "Inspect agent-generated plans, recommended roles, and risk tiers before execution.",
    tone: "var(--atlas-accent-ai)",
  },
  {
    title: "Policy-Gated Approvals",
    detail: "High-risk and sensitive actions always pause for explicit human approval.",
    tone: "var(--atlas-status-warn)",
  },
  {
    title: "Cloud & Desktop Execution",
    detail: "Run tasks across isolated cloud sandboxes or paired local desktop nodes.",
    tone: "var(--atlas-status-ok)",
  },
] as const;

function AtlasMark() {
  return (
    <span
      aria-hidden="true"
      className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--atlas-accent-primary)]/40 bg-[var(--atlas-accent-primary-soft)] text-[var(--atlas-accent-primary)]"
    >
      <svg
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M12 2L2 19h20L12 2z" />
        <circle cx="12" cy="14" r="2.2" />
      </svg>
    </span>
  );
}

function HomePageInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const nextPath = resolvePostAuthPath(
    searchParams.get("next"),
    DEFAULT_POST_AUTH_PATH,
  );

  const {
    api,
    user,
    isBootstrapping,
    authNotice,
    setAuthNotice,
    login,
    register,
    startGoogleOAuth,
  } = useAuth();

  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [ready, setReady] = useState<ReadyResponse | null>(null);
  const [backendError, setBackendError] = useState<string | null>(null);
  const [isCheckingStatus, setIsCheckingStatus] = useState(false);

  const [mode, setMode] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [fullName, setFullName] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const hasRedirectedRef = useRef(false);

  const checkBackend = useCallback(async () => {
    setIsCheckingStatus(true);
    setBackendError(null);
    try {
      const h = await api.health();
      setHealth(h);
      try {
        const r = await api.ready();
        if (isValidReadyResponse(r)) {
          setReady(r);
        } else {
          setReady(null);
          setBackendError("Readiness response malformed or unavailable");
        }
      } catch {
        setReady(null);
        setBackendError("Readiness check unavailable");
      }
    } catch (err) {
      setHealth(null);
      setReady(null);
      setBackendError(
        err instanceof Error ? err.message : "Backend unreachable",
      );
    } finally {
      setIsCheckingStatus(false);
    }
  }, [api]);

  // Authenticated users go straight into the Command Center (or safe ?next= target).
  useEffect(() => {
    if (!isBootstrapping && user) {
      if (!hasRedirectedRef.current) {
        hasRedirectedRef.current = true;
        router.replace(nextPath);
      }
    } else if (!isBootstrapping && !user) {
      hasRedirectedRef.current = false;
    }
  }, [isBootstrapping, nextPath, router, user]);

  useEffect(() => {
    if (!isBootstrapping && !user) {
      void checkBackend();
    }
  }, [checkBackend, isBootstrapping, user]);

  const handleAuthSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setErrorMessage(null);
    setStatusMessage(null);
    setAuthNotice(null);

    if (!validateEmailAddress(email)) {
      setErrorMessage("Please enter a valid email address.");
      return;
    }

    if (mode === "register") {
      const policy = validatePasswordPolicy(password);
      if (!policy.valid) {
        setErrorMessage(policy.message ?? "Password does not meet security policy.");
        return;
      }
    } else if (!password) {
      setErrorMessage("Password is required.");
      return;
    }

    setSubmitting(true);
    try {
      if (mode === "register") {
        await register({
          email: email.trim(),
          password,
          full_name: fullName.trim() || undefined,
          device_name: "Web Dashboard",
        });
        setPassword("");
        if (!hasRedirectedRef.current) {
          hasRedirectedRef.current = true;
          router.replace(nextPath);
        }
      } else {
        await login({
          email: email.trim(),
          password,
          device_name: "Web Dashboard",
        });
        setPassword("");
        if (!hasRedirectedRef.current) {
          hasRedirectedRef.current = true;
          router.replace(nextPath);
        }
      }
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Authentication failed",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleGoogleLogin = async () => {
    setErrorMessage(null);
    try {
      await startGoogleOAuth(nextPath);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Unable to start Google OAuth",
      );
    }
  };

  // Redirecting state when an authenticated session is already active.
  if (!isBootstrapping && user) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[var(--atlas-bg-canvas)] px-4">
        <div className="flex items-center gap-3 rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] px-5 py-4 text-sm text-[var(--atlas-text-secondary)]">
          <span
            aria-hidden="true"
            className="h-2.5 w-2.5 animate-pulse rounded-full bg-[var(--atlas-accent-primary)]"
          />
          <span>Opening Command Center...</span>
        </div>
      </main>
    );
  }

  const displayNotice = statusMessage ?? authNotice;
  const isHealthy = health?.status === "ok";
  const isReady = ready?.status === "ready";

  return (
    <div className="min-h-screen bg-[var(--atlas-bg-canvas)] text-[var(--atlas-text-primary)]">
      <header className="border-b border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-rail)]/80 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-4 sm:px-6 lg:px-8">
          <div className="flex min-w-0 items-center gap-3">
            <AtlasMark />
            <div className="min-w-0 leading-tight">
              <p className="text-sm font-semibold tracking-wide text-[var(--atlas-text-primary)]">
                ATLAS
              </p>
              <p className="hidden font-mono text-[11px] uppercase tracking-wider text-[var(--atlas-text-muted)] sm:block">
                Autonomous Operating Environment
              </p>
            </div>
          </div>

          <nav aria-label="Entry navigation" className="flex shrink-0 items-center gap-2">
            <Link
              href={
                nextPath !== DEFAULT_POST_AUTH_PATH
                  ? `/login?next=${encodeURIComponent(nextPath)}`
                  : "/login"
              }
              className="whitespace-nowrap rounded-lg border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--atlas-text-secondary)] transition hover:border-[var(--atlas-border-strong)] hover:text-[var(--atlas-text-primary)]"
            >
              Sign In
            </Link>
            <Link
              href={
                nextPath !== DEFAULT_POST_AUTH_PATH
                  ? `/register?next=${encodeURIComponent(nextPath)}`
                  : "/register"
              }
              className="whitespace-nowrap rounded-lg bg-[var(--atlas-accent-primary)] px-3 py-1.5 text-xs font-semibold text-slate-950 transition hover:brightness-110 atlas-on-accent"
            >
              Get Started
            </Link>
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-10 sm:px-6 sm:py-14 lg:px-8">
        <div className="grid items-start gap-10 lg:grid-cols-12 lg:gap-12">
          {/* Left Column: Product Positioning & Live Platform Readiness */}
          <div className="space-y-8 lg:col-span-7">
            <div className="space-y-4">
              <div className="inline-flex items-center gap-2 rounded-full border border-[var(--atlas-accent-primary)]/30 bg-[var(--atlas-accent-primary-soft)] px-3 py-1 font-mono text-[11px] font-medium uppercase tracking-wider text-[var(--atlas-accent-primary)]">
                <span
                  aria-hidden="true"
                  className="h-1.5 w-1.5 rounded-full bg-[var(--atlas-accent-primary)]"
                />
                Autonomous Task Agent Lifecycle System
              </div>

              <h1 className="max-w-2xl text-3xl font-semibold tracking-tight text-[var(--atlas-text-primary)] sm:text-4xl lg:text-[2.75rem] lg:leading-[1.12]">
                Delegate goals. Review plans. Govern autonomous execution.
              </h1>

              <p className="max-w-xl text-sm leading-relaxed text-[var(--atlas-text-secondary)] sm:text-base">
                ATLAS turns natural-language objectives into policy-checked execution plans, routes work across cloud and local desktop nodes, and keeps human approvals strictly in control of high-risk actions.
              </p>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              {CAPABILITIES.map((cap) => (
                <div
                  key={cap.title}
                  className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)]/75 p-4"
                >
                  <div className="flex items-center gap-2">
                    <span
                      aria-hidden="true"
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: cap.tone }}
                    />
                    <h2 className="text-sm font-semibold text-[var(--atlas-text-primary)]">
                      {cap.title}
                    </h2>
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-[var(--atlas-text-secondary)]">
                    {cap.detail}
                  </p>
                </div>
              ))}
            </div>

            {/* Live Platform Readiness Telemetry Strip */}
            <section
              aria-label="Platform readiness"
              className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--atlas-border-subtle)] pb-3">
                <div className="flex items-center gap-2">
                  <span
                    aria-hidden="true"
                    className={`h-2 w-2 rounded-full ${
                      isHealthy && isReady
                        ? "bg-[var(--atlas-status-ok)]"
                        : isHealthy
                          ? "bg-[var(--atlas-status-warn)]"
                          : "bg-[var(--atlas-status-danger)]"
                    }`}
                  />
                  <h2 className="font-mono text-xs font-semibold uppercase tracking-wider text-[var(--atlas-text-secondary)]">
                    Platform Readiness
                  </h2>
                </div>
                <button
                  type="button"
                  disabled={isCheckingStatus}
                  onClick={() => void checkBackend()}
                  className="rounded-md border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-elevated)] px-2.5 py-1 text-xs font-medium text-[var(--atlas-text-primary)] transition hover:border-[var(--atlas-accent-primary)]/50 disabled:opacity-50"
                >
                  {isCheckingStatus ? "Checking..." : "Refresh Status"}
                </button>
              </div>

              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <p className="font-mono text-[11px] uppercase tracking-wider text-[var(--atlas-text-muted)]">
                    Backend Liveness
                  </p>
                  <p className="font-mono text-sm font-semibold">
                    {health ? (
                      <span className="text-[var(--atlas-status-ok)]">
                        {health.service} ({health.status})
                      </span>
                    ) : (
                      <span className="text-[var(--atlas-status-danger)]">
                        {backendError ?? "Checking..."}
                      </span>
                    )}
                  </p>
                  {health && (
                    <p className="font-mono text-[11px] text-[var(--atlas-text-muted)]">
                      Environment: {health.environment}
                    </p>
                  )}
                </div>

                <div className="space-y-1">
                  <p className="font-mono text-[11px] uppercase tracking-wider text-[var(--atlas-text-muted)]">
                    Infrastructure Readiness
                  </p>
                  {ready ? (
                    <>
                      <p className="font-mono text-sm font-semibold text-[var(--atlas-status-ok)]">
                        <strong className="uppercase">{ready.status}</strong>
                      </p>
                      <p className="font-mono text-[11px] text-[var(--atlas-text-muted)]">
                        DB: {ready.components.database.status} &middot; Redis:{" "}
                        {ready.components.redis.status}
                      </p>
                    </>
                  ) : (
                    <p className="font-mono text-sm font-semibold text-[var(--atlas-status-warn)]">
                      Unavailable
                    </p>
                  )}
                </div>
              </div>
            </section>
          </div>

          {/* Right Column: Authentication Card */}
          <section
            aria-label="Account access"
            className="relative overflow-hidden rounded-2xl border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] p-6 shadow-[var(--atlas-shadow-elevated)] lg:col-span-5"
          >
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-[var(--atlas-accent-primary)]/70 to-transparent"
            />

            <div className="mb-5">
              <h2 className="text-lg font-semibold text-[var(--atlas-text-primary)]">
                {mode === "login"
                  ? "Access your workspace"
                  : "Create your account"}
              </h2>
              <p className="mt-1 text-xs text-[var(--atlas-text-secondary)]">
                {mode === "login"
                  ? "Sign in with ATLAS credentials or your linked Google account."
                  : "Register to launch, plan, and supervise autonomous missions."}
              </p>
            </div>

            <div
              role="group"
              aria-label="Authentication mode"
              className="mb-5 grid grid-cols-2 gap-1 rounded-lg border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-elevated)] p-1"
            >
              <button
                type="button"
                aria-pressed={mode === "login"}
                onClick={() => {
                  setMode("login");
                  setErrorMessage(null);
                }}
                className={`rounded-md px-3 py-2 text-xs font-semibold transition ${
                  mode === "login"
                    ? "bg-[var(--atlas-accent-primary)] text-slate-950 atlas-on-accent"
                    : "text-[var(--atlas-text-secondary)] hover:text-[var(--atlas-text-primary)]"
                }`}
              >
                Sign In
              </button>
              <button
                type="button"
                aria-pressed={mode === "register"}
                onClick={() => {
                  setMode("register");
                  setErrorMessage(null);
                }}
                className={`rounded-md px-3 py-2 text-xs font-semibold transition ${
                  mode === "register"
                    ? "bg-[var(--atlas-accent-primary)] text-slate-950 atlas-on-accent"
                    : "text-[var(--atlas-text-secondary)] hover:text-[var(--atlas-text-primary)]"
                }`}
              >
                Create Account
              </button>
            </div>

            {displayNotice && (
              <div
                role="status"
                className="mb-4 rounded-lg border border-[var(--atlas-status-ok)]/40 bg-[var(--atlas-status-ok-soft)] px-3.5 py-2.5 text-xs text-[var(--atlas-status-ok)]"
              >
                {displayNotice}
              </div>
            )}

            {errorMessage && (
              <div
                role="alert"
                className="mb-4 rounded-lg border border-[var(--atlas-status-danger)]/40 bg-[var(--atlas-status-danger-soft)] px-3.5 py-2.5 text-xs text-[var(--atlas-status-danger)]"
              >
                {errorMessage}
              </div>
            )}

            <form onSubmit={handleAuthSubmit} className="space-y-4">
              {mode === "register" && (
                <div>
                  <label
                    htmlFor="entry-full-name"
                    className="block text-xs font-medium text-[var(--atlas-text-secondary)]"
                  >
                    Full Name
                  </label>
                  <input
                    id="entry-full-name"
                    type="text"
                    maxLength={120}
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Ada Lovelace"
                    className="mt-1.5 w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-2 text-sm text-[var(--atlas-text-primary)] placeholder:text-[var(--atlas-text-muted)] focus:border-[var(--atlas-accent-primary)] focus:outline-none"
                  />
                </div>
              )}

              <div>
                <label
                  htmlFor="entry-email"
                  className="block text-xs font-medium text-[var(--atlas-text-secondary)]"
                >
                  Email
                </label>
                <input
                  id="entry-email"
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
                    htmlFor="entry-password"
                    className="block text-xs font-medium text-[var(--atlas-text-secondary)]"
                  >
                    Password
                  </label>
                  {mode === "login" && (
                    <Link
                      href="/forgot-password"
                      className="text-xs text-[var(--atlas-accent-primary)] hover:underline"
                    >
                      Forgot password?
                    </Link>
                  )}
                </div>
                <input
                  id="entry-password"
                  type="password"
                  required
                  minLength={mode === "register" ? 10 : 1}
                  autoComplete={
                    mode === "register" ? "new-password" : "current-password"
                  }
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Minimum 10 characters with letters & numbers"
                  className="mt-1.5 w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-2 text-sm text-[var(--atlas-text-primary)] placeholder:text-[var(--atlas-text-muted)] focus:border-[var(--atlas-accent-primary)] focus:outline-none"
                />
                {mode === "register" && (
                  <PasswordStrengthIndicator password={password} />
                )}
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full rounded-lg bg-[var(--atlas-accent-primary)] px-4 py-2.5 text-sm font-semibold text-slate-950 transition hover:brightness-110 disabled:opacity-50 atlas-on-accent"
              >
                {submitting
                  ? mode === "register"
                    ? "Creating Account..."
                    : "Signing In..."
                  : mode === "register"
                    ? "Register"
                    : "Sign In"}
              </button>
            </form>

            <div className="relative my-5">
              <div className="absolute inset-0 flex items-center">
                <div className="w-full border-t border-[var(--atlas-border-subtle)]" />
              </div>
              <div className="relative flex justify-center">
                <span className="bg-[var(--atlas-bg-surface)] px-2.5 font-mono text-[10px] uppercase tracking-wider text-[var(--atlas-text-muted)]">
                  Or continue with
                </span>
              </div>
            </div>

            <button
              type="button"
              onClick={() => void handleGoogleLogin()}
              className="w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-elevated)] px-4 py-2 text-sm font-medium text-[var(--atlas-text-primary)] transition hover:border-[var(--atlas-accent-primary)]/40"
            >
              Continue with Google
            </button>

            <p className="mt-4 text-center text-[11px] leading-relaxed text-[var(--atlas-text-muted)]">
              Protected by HttpOnly refresh cookies, CSRF verification, and strict session isolation.
            </p>
          </section>
        </div>
      </main>
    </div>
  );
}

export default function HomePage() {
  return (
    <Suspense
      fallback={
        <main className="flex min-h-screen items-center justify-center bg-[var(--atlas-bg-canvas)] text-sm text-[var(--atlas-text-muted)]">
          Loading ATLAS...
        </main>
      }
    >
      <HomePageInner />
    </Suspense>
  );
}
