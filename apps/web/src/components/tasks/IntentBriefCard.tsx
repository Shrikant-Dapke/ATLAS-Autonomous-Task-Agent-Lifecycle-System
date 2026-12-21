"use client";

function asText(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : null;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    .map((item) => item.trim());
}

function formatLabel(raw: string): string {
  return raw.replace(/[-_]+/g, " ");
}

export function IntentBriefCard({
  intent,
}: {
  intent: Record<string, unknown> | null | undefined;
}) {
  if (!intent || typeof intent !== "object" || Object.keys(intent).length === 0) {
    return null;
  }

  const goalSummary = asText(intent.goal_summary);
  const category = asText(intent.task_category);
  const complexity = asText(intent.complexity);
  const recommendedAgent = asText(intent.recommended_agent_slug);
  const preferredLocation = asText(intent.preferred_location);
  const requiresWorkspace = Boolean(intent.requires_workspace);
  const capabilities = asStringArray(intent.required_capabilities);
  const constraints = asStringArray(intent.constraints);
  const planningNotes = asText(intent.planning_notes);

  if (!goalSummary && !category && !recommendedAgent && capabilities.length === 0) {
    return null;
  }

  return (
    <section
      aria-label="Intelligence Brief"
      className="relative overflow-hidden rounded-2xl border border-[var(--atlas-accent-ai)]/30 bg-[var(--atlas-bg-surface)] p-5 space-y-4"
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-[var(--atlas-accent-ai)]/60 to-transparent"
      />

      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <p className="inline-flex items-center gap-2 font-mono text-[11px] font-semibold uppercase tracking-wider text-[var(--atlas-accent-ai)]">
            <span
              aria-hidden="true"
              className="h-1.5 w-1.5 rounded-full bg-[var(--atlas-accent-ai)]"
            />
            Intelligence Brief
          </p>
          {goalSummary && (
            <h3 className="text-sm font-semibold text-[var(--atlas-text-primary)]">
              {goalSummary}
            </h3>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {category && (
            <span className="rounded-md border border-[var(--atlas-accent-ai)]/35 bg-[var(--atlas-accent-ai-soft)] px-2 py-0.5 font-mono text-[10px] capitalize text-[var(--atlas-accent-ai)]">
              {formatLabel(category)}
            </span>
          )}
          {complexity && (
            <span className="rounded-md border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-elevated)] px-2 py-0.5 font-mono text-[10px] capitalize text-[var(--atlas-text-secondary)]">
              {complexity}
            </span>
          )}
        </div>
      </div>

      <dl className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-3">
        {recommendedAgent && (
          <div className="rounded-lg border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/60 px-3 py-2">
            <dt className="font-mono text-[10px] uppercase tracking-wider text-[var(--atlas-text-muted)]">
              Recommended Agent
            </dt>
            <dd className="mt-0.5 font-mono font-medium capitalize text-[var(--atlas-text-primary)]">
              {formatLabel(recommendedAgent)}
            </dd>
          </div>
        )}
        {preferredLocation && (
          <div className="rounded-lg border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/60 px-3 py-2">
            <dt className="font-mono text-[10px] uppercase tracking-wider text-[var(--atlas-text-muted)]">
              Preferred Target
            </dt>
            <dd className="mt-0.5 font-mono font-medium text-[var(--atlas-text-primary)]">
              {formatLabel(preferredLocation)}
            </dd>
          </div>
        )}
        <div className="rounded-lg border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/60 px-3 py-2">
          <dt className="font-mono text-[10px] uppercase tracking-wider text-[var(--atlas-text-muted)]">
            Workspace Requirement
          </dt>
          <dd className="mt-0.5 font-medium text-[var(--atlas-text-primary)]">
            {requiresWorkspace ? "Local workspace required" : "No workspace required"}
          </dd>
        </div>
      </dl>

      {capabilities.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="mr-1 font-mono text-[10px] uppercase tracking-wider text-[var(--atlas-text-muted)]">
            Capabilities:
          </span>
          {capabilities.map((cap) => (
            <span
              key={cap}
              className="rounded-full border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-elevated)] px-2.5 py-0.5 font-mono text-[10px] text-[var(--atlas-text-secondary)]"
            >
              {formatLabel(cap)}
            </span>
          ))}
        </div>
      )}

      {constraints.length > 0 && (
        <div className="space-y-1">
          <p className="font-mono text-[10px] uppercase tracking-wider text-[var(--atlas-text-muted)]">
            Extracted Constraints
          </p>
          <ul className="list-disc space-y-0.5 pl-4 text-xs text-[var(--atlas-text-secondary)]">
            {constraints.map((item, idx) => (
              <li key={`${idx}-${item.slice(0, 12)}`}>{item}</li>
            ))}
          </ul>
        </div>
      )}

      {planningNotes && (
        <p className="border-t border-[var(--atlas-border-subtle)] pt-3 text-xs leading-relaxed text-[var(--atlas-text-secondary)]">
          <span className="font-mono text-[10px] uppercase tracking-wider text-[var(--atlas-text-muted)]">
            Planning Notes:{" "}
          </span>
          {planningNotes}
        </p>
      )}
    </section>
  );
}
