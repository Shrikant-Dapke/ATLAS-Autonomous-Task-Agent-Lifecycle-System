"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { EmptyState } from "@/components/ui";
import { useAuth } from "@/lib/auth-context";
import { useApiResource } from "@/lib/use-api-resource";
import { hasPermission } from "@/lib/validation";
import { DevicesPanel } from "./DevicesPanel";
import { ToolCatalogPanel } from "./ToolCatalogPanel";
import { WorkspacesPanel } from "./WorkspacesPanel";

export type CapabilitiesTab = "tools" | "devices" | "workspaces";

interface TabDef {
  id: CapabilitiesTab;
  label: string;
  badge?: number | null;
}

export function CapabilitiesHub() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { api, user, profile } = useAuth();
  const permissions = profile?.permissions;

  const canReadTools = hasPermission(permissions, "tools:read");
  const canManageTools = hasPermission(permissions, "tools:manage");
  const canManageDevices = hasPermission(permissions, "devices:manage:own");
  const canManageWorkspaces = hasPermission(
    permissions,
    "workspaces:manage:own",
  );

  const defaultTab: CapabilitiesTab = canReadTools
    ? "tools"
    : canManageDevices
      ? "devices"
      : "workspaces";

  const [activeTab, setActiveTab] = useState<CapabilitiesTab>(defaultTab);
  const [refreshTick, setRefreshTick] = useState(0);

  useEffect(() => {
    const param = searchParams?.get("tab");
    if (
      (param === "tools" && canReadTools) ||
      (param === "devices" && canManageDevices) ||
      (param === "workspaces" && canManageWorkspaces)
    ) {
      setActiveTab(param);
    }
  }, [canManageDevices, canManageWorkspaces, canReadTools, searchParams]);

  const handleTabChange = useCallback(
    (next: CapabilitiesTab) => {
      setActiveTab(next);
      router.replace(`/capabilities?tab=${next}`, { scroll: false });
    },
    [router],
  );

  const statsResource = useApiResource(
    async (token) => {
      const [toolsRes, devicesRes, workspacesRes] = await Promise.allSettled([
        canReadTools
          ? api.listTools(token, { enabled_only: false })
          : Promise.resolve(null),
        canManageDevices ? api.listDevices(token) : Promise.resolve(null),
        canManageWorkspaces
          ? api.listWorkspaces(token)
          : Promise.resolve(null),
      ]);

      const toolsList =
        toolsRes.status === "fulfilled" && toolsRes.value
          ? toolsRes.value.items
          : null;
      const devicesList =
        devicesRes.status === "fulfilled" ? devicesRes.value : null;
      const workspacesList =
        workspacesRes.status === "fulfilled" ? workspacesRes.value : null;

      return {
        enabledTools: toolsList
          ? toolsList.filter((t) => t.is_enabled).length
          : null,
        totalTools: toolsList ? toolsList.length : null,
        onlineDevices: devicesList
          ? devicesList.filter((d) => d.status === "online").length
          : null,
        enrolledDevices: devicesList
          ? devicesList.filter((d) => d.status !== "revoked").length
          : null,
        activeWorkspaces: workspacesList ? workspacesList.length : null,
      };
    },
    [user?.id, canReadTools, canManageDevices, canManageWorkspaces, refreshTick],
    {
      enabled: Boolean(
        user?.id && (canReadTools || canManageDevices || canManageWorkspaces),
      ),
    },
  );

  const tabs = useMemo<TabDef[]>(
    () => [
      ...(canReadTools
        ? [
            {
              id: "tools" as const,
              label: "Tools Catalog",
              badge: statsResource.data?.totalTools ?? null,
            },
          ]
        : []),
      ...(canManageDevices
        ? [
            {
              id: "devices" as const,
              label: "Paired Devices",
              badge: statsResource.data?.enrolledDevices ?? null,
            },
          ]
        : []),
      ...(canManageWorkspaces
        ? [
            {
              id: "workspaces" as const,
              label: "Authorized Workspaces",
              badge: statsResource.data?.activeWorkspaces ?? null,
            },
          ]
        : []),
    ],
    [canManageDevices, canManageWorkspaces, canReadTools, statsResource.data],
  );

  const bumpStats = useCallback(() => {
    setRefreshTick((t) => t + 1);
  }, []);

  if (!canReadTools && !canManageDevices && !canManageWorkspaces) {
    return (
      <EmptyState
        title="Capabilities access restricted"
        description="Your account does not currently hold tools:read, devices:manage:own, or workspaces:manage:own permissions."
      />
    );
  }

  return (
    <div className="space-y-6">
      <section
        aria-label="Capabilities Overview"
        className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
      >
        <div className="rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] px-4 py-3.5">
          <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-[var(--atlas-text-muted)]">
            Enabled Tools
          </p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[var(--atlas-text-primary)]">
            {statsResource.data?.enabledTools !== null &&
            statsResource.data?.enabledTools !== undefined
              ? `${statsResource.data.enabledTools}/${statsResource.data.totalTools ?? 0}`
              : "—"}
          </p>
        </div>

        <div className="rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] px-4 py-3.5">
          <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-[var(--atlas-text-muted)]">
            Online Devices
          </p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[var(--atlas-status-ok)]">
            {statsResource.data?.onlineDevices !== null &&
            statsResource.data?.onlineDevices !== undefined
              ? `${statsResource.data.onlineDevices}/${statsResource.data.enrolledDevices ?? 0}`
              : "—"}
          </p>
        </div>

        <div className="rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] px-4 py-3.5">
          <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-[var(--atlas-text-muted)]">
            Active Workspaces
          </p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[var(--atlas-text-primary)]">
            {statsResource.data?.activeWorkspaces ?? "—"}
          </p>
        </div>

        <div className="rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] px-4 py-3.5">
          <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-[var(--atlas-text-muted)]">
            Governance Mode
          </p>
          <p className="mt-1 text-sm font-semibold text-[var(--atlas-accent-primary)]">
            {canManageTools ? "Tool Admin + Owner" : "Read-Only Tools + Owner"}
          </p>
          <p className="mt-0.5 text-[11px] text-[var(--atlas-text-muted)]">
            Backend RBAC enforced on every action.
          </p>
        </div>
      </section>

      <div
        role="tablist"
        aria-label="Capabilities sections"
        className="flex flex-wrap gap-1.5 border-b border-[var(--atlas-border-subtle)] pb-2"
      >
        {tabs.map((tab) => {
          const selected = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              id={`capabilities-tab-${tab.id}`}
              aria-controls={`capabilities-panel-${tab.id}`}
              aria-selected={selected}
              onClick={() => handleTabChange(tab.id)}
              className={`inline-flex items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-medium transition-colors ${
                selected
                  ? "border-[var(--atlas-accent-primary)]/40 bg-[var(--atlas-accent-primary-soft)] text-[var(--atlas-accent-primary)]"
                  : "border-transparent text-[var(--atlas-text-secondary)] hover:bg-[var(--atlas-bg-elevated)] hover:text-[var(--atlas-text-primary)]"
              }`}
            >
              <span>{tab.label}</span>
              {typeof tab.badge === "number" && (
                <span className="atlas-tabular rounded-full border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--atlas-text-secondary)]">
                  {tab.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>

      <div
        role="tabpanel"
        id={`capabilities-panel-${activeTab}`}
        aria-labelledby={`capabilities-tab-${activeTab}`}
      >
        {activeTab === "tools" && canReadTools && (
          <ToolCatalogPanel
            canManageTools={canManageTools}
            onMutated={bumpStats}
          />
        )}
        {activeTab === "devices" && canManageDevices && (
          <DevicesPanel onMutated={bumpStats} />
        )}
        {activeTab === "workspaces" && canManageWorkspaces && (
          <WorkspacesPanel
            canReadDevices={canManageDevices}
            onMutated={bumpStats}
          />
        )}
      </div>
    </div>
  );
}
