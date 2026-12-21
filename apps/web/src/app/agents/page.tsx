"use client";

import { useMemo, useState } from "react";
import type { AgentItem, ToolDefinitionItem } from "@atlas/shared-types";
import { AppShell } from "@/components/AppShell";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import {
  AgentCard,
  AgentCreateDrawer,
  canCreateAgent,
  canManageAgent,
} from "@/components/agents";
import { useToast } from "@/components/shell";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui";
import { AtlasApiError } from "@/lib/api-client";
import { useAuth } from "@/lib/auth-context";
import { formatDateTime } from "@/lib/format";
import { useApiResource } from "@/lib/use-api-resource";
import { hasPermission } from "@/lib/validation";

type TypeFilter = "all" | "builtin" | "custom";
type SortOption = "name_asc" | "updated_desc" | "versions_desc";

function AgentsHubContent() {
  const { api, user, profile, authedRequest } = useAuth();
  const { pushToast } = useToast();
  const permissions = profile?.permissions;

  const canCreate = canCreateAgent(permissions);
  const canReadTools =
    hasPermission(permissions, "tools:read") &&
    typeof api?.listTools === "function";
  const canCreateTasks = hasPermission(permissions, "tasks:create");

  const [includeInactive, setIncludeInactive] = useState(false);
  const [typeFilter, setTypeFilter] = useState<TypeFilter>("all");
  const [search, setSearch] = useState("");
  const [sortBy, setSortBy] = useState<SortOption>("name_asc");
  const [createOpen, setCreateOpen] = useState(false);

  const { data, error, isLoading, isRefreshing, lastUpdatedAt, refetch } =
    useApiResource<AgentItem[]>(
      (token) =>
        includeInactive
          ? api.listAgents(token, { includeInactive: true })
          : api.listAgents(token),
      [user?.id, includeInactive],
      { enabled: Boolean(user?.id) },
    );

  // Best-effort tool catalog for the Create Custom Agent drawer.
  const { data: toolsData } = useApiResource<ToolDefinitionItem[]>(
    async (token) => {
      try {
        const res = await api.listTools(token, { enabled_only: true });
        return res.items;
      } catch (err) {
        if (err instanceof AtlasApiError && err.status === 401) throw err;
        return [];
      }
    },
    [user?.id],
    { enabled: Boolean(user?.id && canCreate && canReadTools) },
  );

  const counts = useMemo(() => {
    const items = data ?? [];
    let active = 0;
    let builtin = 0;
    let custom = 0;
    for (const a of items) {
      if (a.status === "active") active += 1;
      if (a.agent_type === "builtin") builtin += 1;
      else custom += 1;
    }
    return { total: items.length, active, builtin, custom };
  }, [data]);

  const visibleAgents = useMemo(() => {
    const items = data ?? [];
    const q = search.trim().toLowerCase();
    const filtered = items.filter((agent) => {
      if (typeFilter === "builtin" && agent.agent_type !== "builtin") {
        return false;
      }
      if (typeFilter === "custom" && agent.agent_type === "builtin") {
        return false;
      }
      if (q) {
        const latest = agent.latest_version;
        const haystack = [
          agent.name,
          agent.slug,
          agent.description,
          ...(latest?.capabilities ?? []),
          ...(latest?.allowed_tools ?? []),
        ]
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });

    const sorted = [...filtered];
    if (sortBy === "updated_desc") {
      sorted.sort(
        (a, b) =>
          new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime(),
      );
    } else if (sortBy === "versions_desc") {
      sorted.sort((a, b) => b.versions.length - a.versions.length);
    } else {
      sorted.sort((a, b) => a.name.localeCompare(b.name));
    }
    return sorted;
  }, [data, search, typeFilter, sortBy]);

  return (
    <div className="space-y-6">
      {/* Fleet Overview KPIs */}
      <section
        aria-label="Agent fleet overview"
        className="grid grid-cols-2 gap-3 lg:grid-cols-4"
      >
        <div className="rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-4">
          <p className="text-[11px] font-medium uppercase tracking-wider text-[var(--atlas-text-muted)]">
            Accessible Agents
          </p>
          <p className="mt-1.5 text-2xl font-semibold tabular-nums text-[var(--atlas-text-primary)]">
            {data ? counts.total : "—"}
          </p>
          <p className="mt-1 text-[11px] text-[var(--atlas-text-muted)]">
            {includeInactive ? "Includes archived/expired" : "Active scope"}
          </p>
        </div>

        <div className="rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-4">
          <p className="text-[11px] font-medium uppercase tracking-wider text-[var(--atlas-text-muted)]">
            Active Ready
          </p>
          <p className="mt-1.5 text-2xl font-semibold tabular-nums text-[var(--atlas-status-ok)]">
            {data ? counts.active : "—"}
          </p>
          <p className="mt-1 text-[11px] text-[var(--atlas-text-muted)]">
            Available for planning
          </p>
        </div>

        <div className="rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-4">
          <p className="text-[11px] font-medium uppercase tracking-wider text-[var(--atlas-text-muted)]">
            System Built-in
          </p>
          <p className="mt-1.5 text-2xl font-semibold tabular-nums text-[var(--atlas-accent-secondary)]">
            {data ? counts.builtin : "—"}
          </p>
          <p className="mt-1 text-[11px] text-[var(--atlas-text-muted)]">
            Platform managed
          </p>
        </div>

        <div className="rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-4">
          <p className="text-[11px] font-medium uppercase tracking-wider text-[var(--atlas-text-muted)]">
            Custom / Owned
          </p>
          <p className="mt-1.5 text-2xl font-semibold tabular-nums text-[var(--atlas-accent-primary)]">
            {data ? counts.custom : "—"}
          </p>
          <p className="mt-1 text-[11px] text-[var(--atlas-text-muted)]">
            Immutable versioned
          </p>
        </div>
      </section>

      {/* Toolbar: Search, Filters, Sort, Include Inactive & New Agent */}
      <div className="flex flex-col gap-3 rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div
            role="group"
            aria-label="Filter agents by type"
            className="inline-flex rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] p-1"
          >
            {(
              [
                { value: "all", label: "All" },
                { value: "builtin", label: "Built-in" },
                { value: "custom", label: "Custom" },
              ] as const
            ).map((opt) => {
              const selected = typeFilter === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setTypeFilter(opt.value)}
                  className={`rounded-lg px-3 py-1 text-xs font-medium transition-colors ${
                    selected
                      ? "border border-[var(--atlas-accent-primary)]/40 bg-[var(--atlas-accent-primary-soft)] text-[var(--atlas-accent-primary)]"
                      : "text-[var(--atlas-text-secondary)] hover:text-[var(--atlas-text-primary)]"
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {lastUpdatedAt && (
              <span className="text-[11px] tabular-nums text-[var(--atlas-text-muted)]">
                Updated {formatDateTime(lastUpdatedAt)}
              </span>
            )}
            <button
              type="button"
              disabled={isRefreshing}
              onClick={() => void refetch()}
              className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-1.5 text-xs font-medium text-[var(--atlas-text-primary)] hover:bg-[var(--atlas-bg-elevated)] disabled:opacity-50"
            >
              {isRefreshing ? "Refreshing..." : "Refresh"}
            </button>
            {canCreate && (
              <button
                type="button"
                onClick={() => setCreateOpen(true)}
                className="rounded-lg border border-[var(--atlas-accent-primary)]/50 bg-[var(--atlas-accent-primary)] px-3.5 py-1.5 text-xs font-semibold text-slate-950 transition-colors hover:brightness-110"
              >
                + New Agent
              </button>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--atlas-border-subtle)] pt-3">
          <div className="flex flex-wrap items-center gap-3">
            <input
              type="search"
              aria-label="Search agents"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search name, slug, capability, or tool..."
              className="w-64 max-w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-1.5 text-xs text-[var(--atlas-text-primary)] placeholder:text-[var(--atlas-text-muted)] focus:border-[var(--atlas-accent-primary)] focus:outline-none"
            />
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-[var(--atlas-text-secondary)]">
              <input
                type="checkbox"
                checked={includeInactive}
                onChange={(e) => setIncludeInactive(e.target.checked)}
              />
              Show archived &amp; expired
            </label>
          </div>

          <label className="flex items-center gap-2 text-xs text-[var(--atlas-text-muted)]">
            Sort:
            <select
              aria-label="Sort agents"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortOption)}
              className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-2.5 py-1 text-xs text-[var(--atlas-text-primary)] focus:border-[var(--atlas-accent-primary)] focus:outline-none"
            >
              <option value="name_asc">Name (A&ndash;Z)</option>
              <option value="updated_desc">Recently updated</option>
              <option value="versions_desc">Most versions</option>
            </select>
          </label>
        </div>
      </div>

      {isLoading && <LoadingState label="Loading agent hub..." rows={3} />}

      {!isLoading && error !== null && (
        <ErrorState
          error={error}
          title="Unable to load agents"
          onRetry={() => void refetch()}
        />
      )}

      {!isLoading && error === null && data && (
        <>
          {visibleAgents.length === 0 ? (
            <EmptyState
              title={
                data.length === 0
                  ? "No agents available"
                  : "No agents match your filters"
              }
              description={
                data.length === 0
                  ? "Built-in and user-owned agents accessible to your account will appear here."
                  : "Try clearing your search query or switching the type filter."
              }
              action={
                data.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => {
                      setSearch("");
                      setTypeFilter("all");
                    }}
                    className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--atlas-text-primary)]"
                  >
                    Clear Filters
                  </button>
                ) : undefined
              }
            />
          ) : (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              {visibleAgents.map((agent) => (
                <AgentCard
                  key={agent.id}
                  agent={agent}
                  canManage={canManageAgent(agent, user?.id, permissions)}
                  showLaunchLink={canCreateTasks}
                />
              ))}
            </div>
          )}
        </>
      )}

      {canCreate && (
        <AgentCreateDrawer
          open={createOpen}
          tools={toolsData ?? []}
          onClose={() => setCreateOpen(false)}
          onCreate={async (payload) => {
            const created = await authedRequest((token) =>
              api.createAgent(token, payload),
            );
            setCreateOpen(false);
            pushToast({
              tone: "success",
              title: "Custom agent created",
              description: `${created.name} (v1) is now ready in Agent Studio.`,
            });
            await refetch();
            return created;
          }}
        />
      )}
    </div>
  );
}

export default function AgentsPage() {
  return (
    <AppShell
      title="Agent Hub"
      subtitle="Discover built-in platform agents, create custom agents, validate definitions, and manage immutable versions."
    >
      <ProtectedRoute requiredPermission="agents:read">
        <AgentsHubContent />
      </ProtectedRoute>
    </AppShell>
  );
}
