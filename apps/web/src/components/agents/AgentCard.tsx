"use client";

import Link from "next/link";
import type { AgentItem } from "@atlas/shared-types";
import { formatRelativeTime } from "@/lib/format";
import { TONE_BADGE_CLASSES } from "@/lib/status-maps";

const TYPE_META: Record<
  string,
  { label: string; className: string }
> = {
  builtin: {
    label: "Built-in",
    className:
      "border-[var(--atlas-accent-secondary)]/35 bg-[var(--atlas-accent-secondary)]/10 text-[var(--atlas-accent-secondary)]",
  },
  custom: {
    label: "Custom",
    className:
      "border-[var(--atlas-accent-primary)]/35 bg-[var(--atlas-accent-primary-soft)] text-[var(--atlas-accent-primary)]",
  },
  dynamic: {
    label: "Dynamic",
    className: TONE_BADGE_CLASSES.warning,
  },
};

function getStatusClass(status: string): string {
  if (status === "active") return TONE_BADGE_CLASSES.success;
  if (status === "expired") return TONE_BADGE_CLASSES.danger;
  return TONE_BADGE_CLASSES.neutral;
}

function getInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return `${words[0][0]}${words[1][0]}`.toUpperCase();
  }
  return name.slice(0, 2).toUpperCase() || "AG";
}

export function AgentCard({
  agent,
  canManage,
  showLaunchLink = true,
}: {
  agent: AgentItem;
  canManage: boolean;
  showLaunchLink?: boolean;
}) {
  const latest = agent.latest_version;
  const typeMeta = TYPE_META[agent.agent_type] ?? {
    label: agent.agent_type,
    className: TONE_BADGE_CLASSES.neutral,
  };
  const statusClass = getStatusClass(agent.status);
  const visibleCaps = latest ? latest.capabilities.slice(0, 4) : [];
  const extraCaps = latest
    ? Math.max(0, latest.capabilities.length - visibleCaps.length)
    : 0;
  const visibleTools = latest ? latest.allowed_tools.slice(0, 4) : [];
  const extraTools = latest
    ? Math.max(0, latest.allowed_tools.length - visibleTools.length)
    : 0;

  return (
    <article
      className={`flex h-full flex-col justify-between gap-4 rounded-2xl border bg-[var(--atlas-bg-surface)] p-5 text-xs transition-colors hover:border-[var(--atlas-border-strong)] ${
        agent.status === "archived"
          ? "border-[var(--atlas-border-subtle)] opacity-80"
          : agent.status === "expired"
            ? "border-[var(--atlas-status-danger)]/35"
            : "border-[var(--atlas-border-subtle)]"
      }`}
    >
      <div className="space-y-4">
        {/* Header */}
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-start gap-3">
            <span
              aria-hidden="true"
              className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border font-mono text-xs font-bold ${
                agent.agent_type === "builtin"
                  ? "border-[var(--atlas-accent-secondary)]/35 bg-[var(--atlas-accent-secondary)]/10 text-[var(--atlas-accent-secondary)]"
                  : "border-[var(--atlas-accent-primary)]/35 bg-[var(--atlas-accent-primary-soft)] text-[var(--atlas-accent-primary)]"
              }`}
            >
              {getInitials(agent.name)}
            </span>
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="truncate text-base font-semibold text-[var(--atlas-text-primary)]">
                  {agent.name}
                </h2>
                {latest && (
                  <span className="rounded-md border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-1.5 py-0.5 font-mono text-[10px] font-medium tabular-nums text-[var(--atlas-text-secondary)]">
                    v{latest.version}
                  </span>
                )}
              </div>
              <p className="font-mono text-[11px] text-[var(--atlas-text-muted)]">
                {agent.slug}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
            <span
              className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-medium ${typeMeta.className}`}
            >
              {typeMeta.label}
            </span>
            <span
              className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-medium capitalize ${statusClass}`}
            >
              {agent.status}
            </span>
          </div>
        </div>

        {/* Description */}
        <p className="line-clamp-2 text-[var(--atlas-text-secondary)] leading-relaxed">
          {agent.description || "No description provided."}
        </p>

        {/* Capabilities & Allowed Tools */}
        {latest ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-[var(--atlas-text-muted)]">
                Capabilities
              </p>
              <div className="flex flex-wrap gap-1.5">
                {visibleCaps.map((cap) => (
                  <span
                    key={cap}
                    className="rounded-md border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] px-2 py-0.5 text-[11px] text-[var(--atlas-text-secondary)]"
                  >
                    {cap}
                  </span>
                ))}
                {extraCaps > 0 && (
                  <span className="rounded-md border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-elevated)] px-2 py-0.5 text-[10px] font-medium text-[var(--atlas-text-muted)]">
                    +{extraCaps}
                  </span>
                )}
              </div>
            </div>

            <div className="space-y-1.5">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-[var(--atlas-text-muted)]">
                Allowed Tools
              </p>
              <div className="flex flex-wrap gap-1.5">
                {visibleTools.map((tool) => (
                  <span
                    key={tool}
                    className="rounded-md border border-[var(--atlas-accent-primary)]/25 bg-[var(--atlas-accent-primary-soft)]/70 px-2 py-0.5 font-mono text-[10px] text-[var(--atlas-accent-primary)]"
                  >
                    {tool}
                  </span>
                ))}
                {extraTools > 0 && (
                  <span className="rounded-md border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-elevated)] px-2 py-0.5 text-[10px] font-medium text-[var(--atlas-text-muted)]">
                    +{extraTools}
                  </span>
                )}
              </div>
            </div>
          </div>
        ) : (
          <p className="rounded-lg border border-dashed border-[var(--atlas-border-strong)] px-3 py-2 text-[11px] text-[var(--atlas-text-muted)]">
            No active version published.
          </p>
        )}
      </div>

      {/* Footer Actions */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--atlas-border-subtle)] pt-3">
        <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--atlas-text-muted)]">
          <span className="tabular-nums">
            {agent.versions.length}{" "}
            {agent.versions.length === 1 ? "version" : "versions"}
          </span>
          <span aria-hidden="true">&middot;</span>
          <span>Updated {formatRelativeTime(agent.updated_at)}</span>
          {agent.agent_type === "builtin" && !canManage && (
            <>
              <span aria-hidden="true">&middot;</span>
              <span className="text-[var(--atlas-accent-secondary)]">
                Read-only
              </span>
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {showLaunchLink && agent.status === "active" && (
            <Link
              href="/tasks/new"
              className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-2.5 py-1.5 text-[11px] font-medium text-[var(--atlas-text-secondary)] transition-colors hover:text-[var(--atlas-text-primary)]"
            >
              Delegate
            </Link>
          )}
          <Link
            href={`/agents/${encodeURIComponent(agent.id)}`}
            className="rounded-lg border border-[var(--atlas-accent-primary)]/40 bg-[var(--atlas-accent-primary-soft)] px-3 py-1.5 text-[11px] font-semibold text-[var(--atlas-accent-primary)] transition-colors hover:bg-[var(--atlas-accent-primary)]/20"
          >
            {canManage ? "Manage in Studio" : "Inspect Agent"}
          </Link>
        </div>
      </div>
    </article>
  );
}
