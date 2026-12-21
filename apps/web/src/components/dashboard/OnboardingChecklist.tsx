"use client";

import Link from "next/link";
import { useState } from "react";

const STARTER_GOAL =
  "Analyze my workspace goals and draft a prioritized 3-step autonomous execution plan";

export function OnboardingChecklist({
  emailVerified,
  onUseStarterGoal,
}: {
  emailVerified: boolean;
  onUseStarterGoal: (goal: string) => void;
}) {
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) return null;

  return (
    <section
      aria-label="Mission readiness checklist"
      className="rounded-xl border border-[var(--atlas-accent-primary)]/25 bg-[var(--atlas-bg-surface)] p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="font-mono text-[11px] font-semibold uppercase tracking-wider text-[var(--atlas-accent-primary)]">
            Mission Readiness
          </p>
          <p className="mt-0.5 text-xs text-[var(--atlas-text-secondary)]">
            Complete these quick steps to get the most out of your ATLAS workspace.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setDismissed(true)}
          className="text-xs text-[var(--atlas-text-muted)] transition hover:text-[var(--atlas-text-primary)]"
        >
          Dismiss
        </button>
      </div>

      <div className="mt-4 grid gap-3 md:grid-cols-3">
        <div className="flex items-start justify-between gap-3 rounded-lg border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/70 p-3">
          <div className="space-y-1">
            <p className="text-xs font-semibold text-[var(--atlas-text-primary)]">
              Email verification
            </p>
            <p className="text-[11px] text-[var(--atlas-text-secondary)]">
              {emailVerified
                ? "Verified for security alerts and approvals."
                : "Verify your email to enable full account protection."}
            </p>
          </div>
          {emailVerified ? (
            <span className="shrink-0 rounded-full border border-[var(--atlas-status-ok)]/35 bg-[var(--atlas-status-ok-soft)] px-2 py-0.5 font-mono text-[10px] font-medium text-[var(--atlas-status-ok)]">
              Done
            </span>
          ) : (
            <Link
              href="/profile"
              className="shrink-0 text-[11px] font-medium text-[var(--atlas-accent-primary)] hover:underline"
            >
              Verify &rarr;
            </Link>
          )}
        </div>

        <div className="flex items-start justify-between gap-3 rounded-lg border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/70 p-3">
          <div className="space-y-1">
            <p className="text-xs font-semibold text-[var(--atlas-text-primary)]">
              Default autonomy &amp; theme
            </p>
            <p className="text-[11px] text-[var(--atlas-text-secondary)]">
              Set how ATLAS handles approvals and workspace appearance.
            </p>
          </div>
          <Link
            href="/settings"
            className="shrink-0 text-[11px] font-medium text-[var(--atlas-accent-primary)] hover:underline"
          >
            Settings &rarr;
          </Link>
        </div>

        <div className="flex items-start justify-between gap-3 rounded-lg border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/70 p-3">
          <div className="space-y-1">
            <p className="text-xs font-semibold text-[var(--atlas-text-primary)]">
              Launch first mission
            </p>
            <p className="text-[11px] text-[var(--atlas-text-secondary)]">
              Load a starter prompt into the Goal Launcher above.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onUseStarterGoal(STARTER_GOAL)}
            className="shrink-0 rounded-md border border-[var(--atlas-accent-primary)]/40 bg-[var(--atlas-accent-primary-soft)] px-2 py-1 text-[11px] font-medium text-[var(--atlas-accent-primary)] transition hover:brightness-110"
          >
            Load goal
          </button>
        </div>
      </div>
    </section>
  );
}
