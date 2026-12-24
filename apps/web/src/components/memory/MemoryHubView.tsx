"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { EmptyState } from "@/components/ui";
import { useAuth } from "@/lib/auth-context";
import { useApiResource } from "@/lib/use-api-resource";
import { hasPermission } from "@/lib/validation";
import { HybridSearchPanel } from "./HybridSearchPanel";
import { KnowledgeDocumentsPanel } from "./KnowledgeDocumentsPanel";
import { MemoriesPanel } from "./MemoriesPanel";
import { ProposedQueuePanel } from "./ProposedQueuePanel";

export type MemoryHubTab = "memories" | "proposed" | "search" | "knowledge";

interface TabDef {
  id: MemoryHubTab;
  label: string;
  badge?: number | null;
}

export function MemoryHubView() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { api, user, profile } = useAuth();
  const permissions = profile?.permissions;

  const canReadMemories = hasPermission(permissions, "memories:read:own");
  const canWriteMemories = hasPermission(permissions, "memories:write:own");
  const canDeleteMemories = hasPermission(permissions, "memories:delete:own");
  const canReadKnowledge = hasPermission(permissions, "knowledge:read:own");
  const canWriteKnowledge = hasPermission(permissions, "knowledge:write:own");
  const canDeleteKnowledge = hasPermission(permissions, "knowledge:delete:own");

  const defaultTab: MemoryHubTab = canReadMemories ? "memories" : "knowledge";
  const [activeTab, setActiveTab] = useState<MemoryHubTab>(defaultTab);
  const [jumpDocId, setJumpDocId] = useState<string | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);

  // Sync tab with URL ?tab= query parameter.
  useEffect(() => {
    const param = searchParams?.get("tab");
    if (
      param === "memories" && canReadMemories ||
      param === "proposed" && canReadMemories ||
      param === "search" && canReadMemories ||
      param === "knowledge" && canReadKnowledge
    ) {
      setActiveTab(param);
    }
  }, [searchParams, canReadMemories, canReadKnowledge]);

  const handleTabChange = useCallback(
    (next: MemoryHubTab) => {
      setActiveTab(next);
      router.replace(`/memory?tab=${next}`, { scroll: false });
    },
    [router],
  );

  // Lightweight overview counters (best-effort, non-blocking).
  const statsResource = useApiResource(
    async (token) => {
      const [activeRes, proposedRes, docsRes] = await Promise.allSettled([
        canReadMemories
          ? api.listMemories(token, { status: "active", limit: 1, offset: 0 })
          : Promise.resolve(null),
        canReadMemories
          ? api.listMemories(token, { status: "proposed", limit: 1, offset: 0 })
          : Promise.resolve(null),
        canReadKnowledge
          ? api.listKnowledgeDocuments(token, { limit: 1, offset: 0 })
          : Promise.resolve(null),
      ]);
      return {
        activeMemories:
          activeRes.status === "fulfilled" && activeRes.value
            ? activeRes.value.total
            : null,
        proposedCount:
          proposedRes.status === "fulfilled" && proposedRes.value
            ? proposedRes.value.total
            : null,
        knowledgeDocs:
          docsRes.status === "fulfilled" && docsRes.value
            ? docsRes.value.total
            : null,
      };
    },
    [user?.id, canReadMemories, canReadKnowledge, refreshTick],
    { enabled: Boolean(user?.id && (canReadMemories || canReadKnowledge)) },
  );

  const tabs = useMemo<TabDef[]>(
    () => [
      ...(canReadMemories
        ? [
            { id: "memories" as const, label: "Memories" },
            {
              id: "proposed" as const,
              label: "Review Queue",
              badge: statsResource.data?.proposedCount ?? null,
            },
            { id: "search" as const, label: "Hybrid Search" },
          ]
        : []),
      ...(canReadKnowledge
        ? [
            {
              id: "knowledge" as const,
              label: "Knowledge Docs",
              badge: statsResource.data?.knowledgeDocs ?? null,
            },
          ]
        : []),
    ],
    [canReadMemories, canReadKnowledge, statsResource.data],
  );

  const bumpStats = useCallback(() => {
    setRefreshTick((t) => t + 1);
  }, []);

  if (!canReadMemories && !canReadKnowledge) {
    return (
      <EmptyState
        title="Memory & Knowledge access restricted"
        description="Your account does not currently hold memories:read:own or knowledge:read:own permissions."
      />
    );
  }

  return (
    <div className="space-y-6">
      {/* Telemetry Strip */}
      <section
        aria-label="Memory and Knowledge Overview"
        className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
      >
        <div className="rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] px-4 py-3.5">
          <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-[var(--atlas-text-muted)]">
            Active Memories
          </p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[var(--atlas-text-primary)]">
            {statsResource.data?.activeMemories ?? "—"}
          </p>
        </div>

        <div className="rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] px-4 py-3.5">
          <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-[var(--atlas-text-muted)]">
            Pending Review
          </p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-amber-700 dark:text-amber-300">
            {statsResource.data?.proposedCount ?? "—"}
          </p>
        </div>

        <div className="rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] px-4 py-3.5">
          <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-[var(--atlas-text-muted)]">
            Knowledge Documents
          </p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[var(--atlas-text-primary)]">
            {statsResource.data?.knowledgeDocs ?? "—"}
          </p>
        </div>

        <div className="rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] px-4 py-3.5">
          <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-[var(--atlas-text-muted)]">
            Privacy Posture
          </p>
          <p className="mt-1 text-sm font-semibold text-emerald-700 dark:text-emerald-300">
            Fail-Closed Cloud Gate
          </p>
          <p className="mt-0.5 text-[11px] text-[var(--atlas-text-muted)]">
            Private &amp; confidential stay lexical-only.
          </p>
        </div>
      </section>

      {/* Accessible Tablist */}
      <div
        role="tablist"
        aria-label="Memory and Knowledge sections"
        className="flex flex-wrap gap-2 border-b border-[var(--atlas-border-subtle)] pb-3"
      >
        {tabs.map((tab) => {
          const selected = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              role="tab"
              type="button"
              id={`memory-tab-${tab.id}`}
              aria-selected={selected}
              aria-controls={`memory-panel-${tab.id}`}
              onClick={() => handleTabChange(tab.id)}
              className={`inline-flex items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-semibold transition ${
                selected
                  ? "border-[var(--atlas-accent-primary)]/50 bg-[var(--atlas-accent-primary-soft)] text-[var(--atlas-accent-primary)]"
                  : "border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] text-[var(--atlas-text-secondary)] hover:border-[var(--atlas-border-strong)] hover:text-[var(--atlas-text-primary)]"
              }`}
            >
              <span>{tab.label}</span>
              {typeof tab.badge === "number" && tab.badge > 0 && (
                <span className="rounded-full bg-[var(--atlas-bg-canvas)] px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[var(--atlas-text-primary)]">
                  {tab.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Tab Panels */}
      <div
        role="tabpanel"
        id={`memory-panel-${activeTab}`}
        aria-labelledby={`memory-tab-${activeTab}`}
      >
        {activeTab === "memories" && canReadMemories && (
          <MemoriesPanel
            canWrite={canWriteMemories}
            canDelete={canDeleteMemories}
            onMutated={bumpStats}
          />
        )}
        {activeTab === "proposed" && canReadMemories && (
          <ProposedQueuePanel
            canWrite={canWriteMemories}
            onMutated={bumpStats}
          />
        )}
        {activeTab === "search" && canReadMemories && (
          <HybridSearchPanel
            canReadKnowledge={canReadKnowledge}
            onJumpToDocument={(docId) => {
              setJumpDocId(docId);
              handleTabChange("knowledge");
            }}
          />
        )}
        {activeTab === "knowledge" && canReadKnowledge && (
          <KnowledgeDocumentsPanel
            canWrite={canWriteKnowledge}
            canDelete={canDeleteKnowledge}
            initialSelectedDocumentId={jumpDocId}
            onMutated={bumpStats}
          />
        )}
      </div>
    </div>
  );
}
