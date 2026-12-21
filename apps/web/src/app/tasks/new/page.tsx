"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import type { AutonomyLevel } from "@atlas/shared-types";
import { AppShell } from "@/components/AppShell";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import { TaskBuilderForm } from "@/components/tasks";

function parseAutonomyParam(raw: string | null): AutonomyLevel | undefined {
  if (raw === "supervised" || raw === "assisted" || raw === "autonomous") {
    return raw;
  }
  return undefined;
}

function NewTaskInner() {
  const searchParams = useSearchParams();
  const initialObjective = searchParams.get("objective") ?? undefined;
  const initialAutonomy = parseAutonomyParam(searchParams.get("autonomy"));
  const initialAgentId = searchParams.get("agent") ?? undefined;

  return (
    <div className="space-y-4">
      <Link
        href="/tasks"
        className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--atlas-text-secondary)] transition hover:border-[var(--atlas-border-strong)] hover:text-[var(--atlas-text-primary)]"
      >
        &larr; Back to Missions
      </Link>
      <TaskBuilderForm
        initialObjective={initialObjective}
        initialAutonomy={initialAutonomy}
        initialAgentId={initialAgentId}
      />
    </div>
  );
}

export default function NewTaskPage() {
  return (
    <AppShell
      title="Mission Studio"
      subtitle="Define your objective, set autonomy and privacy guardrails, review the validated Mission DAG, and authorize execution."
    >
      <ProtectedRoute requiredPermission="tasks:create">
        <Suspense
          fallback={
            <div className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-6 text-xs text-[var(--atlas-text-muted)]">
              Loading Mission Studio...
            </div>
          }
        >
          <NewTaskInner />
        </Suspense>
      </ProtectedRoute>
    </AppShell>
  );
}
