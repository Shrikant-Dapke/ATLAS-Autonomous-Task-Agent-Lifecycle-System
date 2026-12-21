"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { useAuth } from "@/lib/auth-context";
import { dedupeOneShotAction } from "@/lib/auth-dedup";
import {
  clearOAuthNextPath,
  consumeOAuthNextPath,
  DEFAULT_POST_AUTH_PATH,
  resolvePostAuthPath,
} from "@/lib/post-auth-redirect";

function GoogleCallbackInner() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const { api, applyAuthResponse } = useAuth();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const oauthError = searchParams.get("error");
    if (oauthError) {
      clearOAuthNextPath();
      let cancelled = false;
      void dedupeOneShotAction(`oauth:google:error:${oauthError}`, () =>
        api.reportGoogleOAuthError(oauthError),
      )
        .then((msg) => {
          if (!cancelled) {
            setError(msg);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setError("Google OAuth sign-in was cancelled or denied.");
          }
        });
      return () => {
        cancelled = true;
      };
    }

    const code = searchParams.get("code");
    const state = searchParams.get("state");
    if (!code || !state) {
      clearOAuthNextPath();
      setError("Missing OAuth code or state parameter.");
      return;
    }

    let cancelled = false;
    void dedupeOneShotAction(`oauth:google:${code}:${state}`, () =>
      api.completeGoogleOAuth(code, state),
    )
      .then(async (pair) => {
        if (!cancelled) {
          await applyAuthResponse(pair);
          const queryNext = searchParams.get("next");
          const cookieNext = consumeOAuthNextPath();
          const target = resolvePostAuthPath(
            queryNext ?? cookieNext,
            DEFAULT_POST_AUTH_PATH,
          );
          router.replace(target);
        }
      })
      .catch((err: unknown) => {
        clearOAuthNextPath();
        if (!cancelled) {
          setError(
            err instanceof Error ? err.message : "Google sign-in failed.",
          );
        }
      });

    return () => {
      cancelled = true;
    };
  }, [api, applyAuthResponse, router, searchParams]);

  return (
    <main className="flex min-h-screen items-center justify-center bg-[var(--atlas-bg-canvas)] px-4 py-16">
      <section className="relative w-full max-w-md space-y-4 overflow-hidden rounded-2xl border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] p-6 shadow-[var(--atlas-shadow-elevated)]">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-[var(--atlas-accent-primary)]/70 to-transparent"
        />
        <h1 className="text-lg font-semibold text-[var(--atlas-text-primary)]">
          {error ? "Google Sign-In Failed" : "Completing Google Sign-In..."}
        </h1>
        {error ? (
          <div className="space-y-4">
            <p
              role="alert"
              className="rounded-lg border border-[var(--atlas-status-danger)]/40 bg-[var(--atlas-status-danger-soft)] p-3 text-sm text-[var(--atlas-status-danger)]"
            >
              {error}
            </p>
            <div className="flex items-center gap-3 text-xs">
              <Link
                href="/login"
                className="rounded-lg bg-[var(--atlas-accent-primary)] px-3 py-1.5 font-semibold text-slate-950 transition hover:brightness-110 atlas-on-accent"
              >
                Back to Sign In
              </Link>
              <Link
                href="/"
                className="text-[var(--atlas-text-secondary)] hover:text-[var(--atlas-text-primary)] hover:underline"
              >
                Return to ATLAS
              </Link>
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-3 text-sm text-[var(--atlas-text-secondary)]">
            <span
              aria-hidden="true"
              className="h-2.5 w-2.5 animate-pulse rounded-full bg-[var(--atlas-accent-primary)]"
            />
            <span>Exchanging authorization code securely...</span>
          </div>
        )}
      </section>
    </main>
  );
}

export default function GoogleCallbackPage() {
  return (
    <Suspense
      fallback={
        <main className="flex min-h-screen items-center justify-center bg-[var(--atlas-bg-canvas)] text-sm text-[var(--atlas-text-muted)]">
          Loading...
        </main>
      }
    >
      <GoogleCallbackInner />
    </Suspense>
  );
}
