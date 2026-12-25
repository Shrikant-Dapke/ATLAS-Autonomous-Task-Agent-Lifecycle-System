"use client";

import { useMemo, useState } from "react";
import type { ToolDefinitionItem } from "@atlas/shared-types";
import { useToast } from "@/components/shell";
import {
  ConfirmDialog,
  EmptyState,
  ErrorState,
  LoadingState,
  RiskBadge,
} from "@/components/ui";
import { useAuth } from "@/lib/auth-context";
import { useApiResource } from "@/lib/use-api-resource";
import { ToolDetailDrawer } from "./ToolDetailDrawer";

type AvailabilityFilter = "all" | "enabled" | "disabled";

export function ToolCatalogPanel({
  canManageTools,
  onMutated,
}: {
  canManageTools: boolean;
  onMutated?: () => void;
}) {
  const { api, authedRequest } = useAuth();
  const { pushToast } = useToast();

  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [targetFilter, setTargetFilter] = useState("all");
  const [riskFilter, setRiskFilter] = useState("all");
  const [availabilityFilter, setAvailabilityFilter] =
    useState<AvailabilityFilter>("all");

  const [selectedTool, setSelectedTool] = useState<ToolDefinitionItem | null>(
    null,
  );
  const [pendingToggle, setPendingToggle] =
    useState<ToolDefinitionItem | null>(null);
  const [isToggling, setIsToggling] = useState(false);

  const toolsResource = useApiResource(
    (token) => api.listTools(token, { enabled_only: false }),
    [],
  );

  const allTools = useMemo(
    () => toolsResource.data?.items ?? [],
    [toolsResource.data],
  );

  const categories = useMemo(
    () => Array.from(new Set(allTools.map((t) => t.category))).sort(),
    [allTools],
  );

  const targets = useMemo(
    () => Array.from(new Set(allTools.map((t) => t.default_target))).sort(),
    [allTools],
  );

  const filteredTools = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allTools.filter((tool) => {
      if (categoryFilter !== "all" && tool.category !== categoryFilter) {
        return false;
      }
      if (targetFilter !== "all" && tool.default_target !== targetFilter) {
        return false;
      }
      if (riskFilter !== "all" && tool.default_risk_class !== riskFilter) {
        return false;
      }
      if (availabilityFilter === "enabled" && !tool.is_enabled) return false;
      if (availabilityFilter === "disabled" && tool.is_enabled) return false;
      if (q) {
        const haystack =
          `${tool.display_name} ${tool.name} ${tool.description} ${tool.category}`.toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [allTools, availabilityFilter, categoryFilter, riskFilter, search, targetFilter]);

  const hasFilters =
    search.trim() !== "" ||
    categoryFilter !== "all" ||
    targetFilter !== "all" ||
    riskFilter !== "all" ||
    availabilityFilter !== "all";

  const clearFilters = () => {
    setSearch("");
    setCategoryFilter("all");
    setTargetFilter("all");
    setRiskFilter("all");
    setAvailabilityFilter("all");
  };

  const handleConfirmToggle = async () => {
    if (!pendingToggle || isToggling || !canManageTools) return;
    const target = pendingToggle;
    const nextEnabled = !target.is_enabled;
    setIsToggling(true);
    try {
      const updated = await authedRequest((token) =>
        api.updateToolEnabled(token, target.name, target.version, {
          is_enabled: nextEnabled,
        }),
      );
      pushToast({
        tone: "success",
        title: `${updated.display_name} ${updated.is_enabled ? "enabled" : "disabled"}`,
        description: `${updated.name} v${updated.version} availability updated.`,
      });
      if (
        selectedTool &&
        selectedTool.name === updated.name &&
        selectedTool.version === updated.version
      ) {
        setSelectedTool(updated);
      }
      setPendingToggle(null);
      await toolsResource.refetch();
      onMutated?.();
    } catch (err) {
      pushToast({
        tone: "error",
        title: "Failed to update tool availability",
        description:
          err instanceof Error ? err.message : "Backend rejected the update.",
      });
    } finally {
      setIsToggling(false);
    }
  };

  if (toolsResource.isLoading) {
    return <LoadingState label="Loading tool catalog..." variant="cards" rows={6} />;
  }

  if (toolsResource.error && allTools.length === 0) {
    return (
      <ErrorState
        title="Unable to load tool catalog"
        error={toolsResource.error}
        onRetry={() => void toolsResource.refetch()}
      />
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2.5 rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-3.5">
        <div className="min-w-[200px] flex-1">
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search tools by name, description, or category..."
            aria-label="Search tools"
            className="w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-1.5 text-xs text-[var(--atlas-text-primary)] placeholder:text-[var(--atlas-text-muted)] focus:border-[var(--atlas-accent-primary)] focus:outline-none"
          />
        </div>

        <select
          aria-label="Filter by category"
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value)}
          className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-2.5 py-1.5 text-xs text-[var(--atlas-text-primary)]"
        >
          <option value="all">All categories</option>
          {categories.map((cat) => (
            <option key={cat} value={cat}>
              {cat.replace(/_/g, " ")}
            </option>
          ))}
        </select>

        <select
          aria-label="Filter by execution target"
          value={targetFilter}
          onChange={(e) => setTargetFilter(e.target.value)}
          className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-2.5 py-1.5 text-xs text-[var(--atlas-text-primary)]"
        >
          <option value="all">All targets</option>
          {targets.map((target) => (
            <option key={target} value={target}>
              {target}
            </option>
          ))}
        </select>

        <select
          aria-label="Filter by risk class"
          value={riskFilter}
          onChange={(e) => setRiskFilter(e.target.value)}
          className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-2.5 py-1.5 text-xs text-[var(--atlas-text-primary)]"
        >
          <option value="all">All risks</option>
          <option value="low">Low</option>
          <option value="medium">Medium</option>
          <option value="high">High</option>
          <option value="critical">Critical</option>
        </select>

        <select
          aria-label="Filter by availability"
          value={availabilityFilter}
          onChange={(e) =>
            setAvailabilityFilter(e.target.value as AvailabilityFilter)
          }
          className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-2.5 py-1.5 text-xs text-[var(--atlas-text-primary)]"
        >
          <option value="all">All statuses</option>
          <option value="enabled">Enabled</option>
          <option value="disabled">Disabled</option>
        </select>

        <button
          type="button"
          disabled={toolsResource.isRefreshing}
          onClick={() => void toolsResource.refetch()}
          className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--atlas-text-primary)] transition-colors hover:bg-[var(--atlas-bg-canvas)] disabled:opacity-50"
        >
          {toolsResource.isRefreshing ? "Refreshing..." : "Refresh"}
        </button>
      </div>

      {Boolean(toolsResource.error) && allTools.length > 0 && (
        <ErrorState
          title="Tool catalog refresh failed"
          error={toolsResource.error}
          onRetry={() => void toolsResource.refetch()}
        />
      )}

      {filteredTools.length === 0 ? (
        <EmptyState
          title={hasFilters ? "No tools match your filters" : "No tools registered"}
          description={
            hasFilters
              ? "Clear or adjust your search and filter criteria to view available tools."
              : "No tool definitions were returned by the backend registry."
          }
          action={
            hasFilters ? (
              <button
                type="button"
                onClick={clearFilters}
                className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--atlas-text-primary)] hover:bg-[var(--atlas-bg-canvas)]"
              >
                Clear Filters
              </button>
            ) : undefined
          }
        />
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {filteredTools.map((tool) => (
            <article
              key={`${tool.name}@${tool.version}`}
              className="flex min-w-0 flex-col justify-between gap-4 rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-4 transition-colors hover:border-[var(--atlas-border-strong)]"
            >
              <div className="space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="truncate text-sm font-semibold text-[var(--atlas-text-primary)]">
                      {tool.display_name}
                    </h3>
                    <p className="truncate font-mono text-[11px] text-[var(--atlas-accent-primary)]">
                      {tool.name}{" "}
                      <span className="text-[var(--atlas-text-muted)]">
                        v{tool.version}
                      </span>
                    </p>
                  </div>
                  <span
                    className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                      tool.is_enabled
                        ? "border-[var(--atlas-status-ok)]/35 bg-[var(--atlas-status-ok-soft)] text-[var(--atlas-status-ok)]"
                        : "border-[var(--atlas-status-danger)]/40 bg-[var(--atlas-status-danger-soft)] text-[var(--atlas-status-danger)]"
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className={`h-1.5 w-1.5 rounded-full ${
                        tool.is_enabled
                          ? "bg-[var(--atlas-status-ok)]"
                          : "bg-[var(--atlas-status-danger)]"
                      }`}
                    />
                    {tool.is_enabled ? "Enabled" : "Disabled"}
                  </span>
                </div>

                <p className="line-clamp-3 text-xs leading-relaxed text-[var(--atlas-text-secondary)]">
                  {tool.description}
                </p>

                <div className="flex flex-wrap items-center gap-1.5">
                  <RiskBadge riskClass={tool.default_risk_class} />
                  <span className="rounded-full border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] px-2 py-0.5 font-mono text-[10px] text-[var(--atlas-text-secondary)]">
                    {tool.category.replace(/_/g, " ")}
                  </span>
                  <span className="rounded-full border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] px-2 py-0.5 font-mono text-[10px] text-[var(--atlas-text-muted)]">
                    {tool.default_target}
                  </span>
                </div>

                {(tool.requires_workspace || tool.is_prohibited_autonomous) && (
                  <div className="flex flex-wrap gap-1.5 text-[10px] font-medium">
                    {tool.requires_workspace && (
                      <span className="rounded-md border border-[var(--atlas-accent-ai)]/30 bg-[var(--atlas-accent-ai-soft)] px-2 py-0.5 text-[var(--atlas-accent-ai)]">
                        Workspace required
                      </span>
                    )}
                    {tool.is_prohibited_autonomous && (
                      <span className="rounded-md border border-[var(--atlas-status-warn)]/35 bg-[var(--atlas-status-warn-soft)] px-2 py-0.5 text-[var(--atlas-status-warn)]">
                        Manual approval only
                      </span>
                    )}
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between gap-2 border-t border-[var(--atlas-border-subtle)] pt-3">
                <button
                  type="button"
                  onClick={() => setSelectedTool(tool)}
                  className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--atlas-text-primary)] transition-colors hover:border-[var(--atlas-accent-primary)]/50 hover:text-[var(--atlas-accent-primary)]"
                >
                  Inspect
                </button>

                {canManageTools && (
                  <button
                    type="button"
                    disabled={isToggling}
                    onClick={() => setPendingToggle(tool)}
                    className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-50 ${
                      tool.is_enabled
                        ? "border-[var(--atlas-status-danger)]/40 bg-[var(--atlas-status-danger-soft)] text-[var(--atlas-status-danger)] hover:brightness-110"
                        : "border-[var(--atlas-status-ok)]/40 bg-[var(--atlas-status-ok-soft)] text-[var(--atlas-status-ok)] hover:brightness-110"
                    }`}
                  >
                    {tool.is_enabled ? "Disable" : "Enable"}
                  </button>
                )}
              </div>
            </article>
          ))}
        </div>
      )}

      <ToolDetailDrawer
        tool={selectedTool}
        canManageTools={canManageTools}
        isToggling={isToggling}
        onClose={() => setSelectedTool(null)}
        onRequestToggle={(tool) => setPendingToggle(tool)}
      />

      <ConfirmDialog
        open={pendingToggle !== null}
        title={
          pendingToggle?.is_enabled
            ? `Disable ${pendingToggle.display_name}?`
            : `Enable ${pendingToggle?.display_name ?? "tool"}?`
        }
        description={
          pendingToggle?.is_enabled
            ? `Disabling ${pendingToggle.name} v${pendingToggle.version} prevents new executions from using this tool across the platform. This action is audit-logged.`
            : `Enabling ${pendingToggle?.name ?? ""} v${pendingToggle?.version ?? ""} makes it available for authorized execution policies again. This action is audit-logged.`
        }
        confirmLabel={pendingToggle?.is_enabled ? "Disable Tool" : "Enable Tool"}
        tone={pendingToggle?.is_enabled ? "danger" : "primary"}
        isSubmitting={isToggling}
        onConfirm={() => void handleConfirmToggle()}
        onCancel={() => {
          if (!isToggling) setPendingToggle(null);
        }}
      />
    </div>
  );
}
