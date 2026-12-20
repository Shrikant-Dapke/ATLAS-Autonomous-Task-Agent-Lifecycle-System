"use client";

import { useState } from "react";
import type { AgentItem } from "@atlas/shared-types";
import { AppShell } from "@/components/AppShell";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import {
  EmptyState,
  ErrorState,
  HashChip,
  LoadingState,
} from "@/components/ui";
import { useAuth } from "@/lib/auth-context";
import { formatDateTime } from "@/lib/format";
import { useApiResource } from "@/lib/use-api-resource";

function AgentCard({ agent }: { agent: AgentItem }) {
  const [showVersions, setShowVersions] = useState(false);
  const latest = agent.latest_version;
  const versions = agent.versions;

  return (
    <article className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5 space-y-4 text-xs">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-800 pb-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold text-white">{agent.name}</h2>
            <span className="rounded border border-slate-700 bg-slate-950 px-2 py-0.5 font-mono text-[11px] text-slate-300">
              {agent.slug}
            </span>
          </div>
          {agent.description && (
            <p className="text-slate-300 whitespace-pre-wrap break-words">
              {agent.description}
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="rounded-full border border-cyan-500/40 bg-cyan-500/10 px-2.5 py-0.5 text-[11px] font-medium text-cyan-200">
            {agent.agent_type}
          </span>
          <span
            className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
              agent.status === "active"
                ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
                : "border-slate-700 bg-slate-800 text-slate-300"
            }`}
          >
            {agent.status}
          </span>
        </div>
      </div>

      {latest ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-mono text-[11px] text-slate-300">
              Latest Version: v{latest.version}
            </span>
            <HashChip hash={latest.definition_hash} label="Definition Hash" />
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div className="rounded-lg border border-slate-800/80 bg-slate-950/50 p-3 space-y-1.5">
              <h3 className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                Capabilities
              </h3>
              <div className="flex flex-wrap gap-1.5">
                {latest.capabilities.map((cap) => (
                  <span
                    key={cap}
                    className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-[11px] text-slate-200"
                  >
                    {cap}
                  </span>
                ))}
              </div>
            </div>

            <div className="rounded-lg border border-slate-800/80 bg-slate-950/50 p-3 space-y-1.5">
              <h3 className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                Allowed Tools
              </h3>
              <div className="flex flex-wrap gap-1.5">
                {latest.allowed_tools.map((tool) => (
                  <span
                    key={tool}
                    className="rounded border border-cyan-800/70 bg-cyan-950/30 px-2 py-0.5 font-mono text-[11px] text-cyan-200"
                  >
                    {tool}
                  </span>
                ))}
              </div>
            </div>
          </div>

          {Object.keys(latest.execution_limits ?? {}).length > 0 && (
            <div className="flex flex-wrap gap-3 text-[11px] text-slate-400">
              {Object.entries(latest.execution_limits).map(([key, val]) => (
                <span key={key} className="font-mono">
                  {key}: <strong className="text-slate-200">{String(val)}</strong>
                </span>
              ))}
            </div>
          )}
        </div>
      ) : (
        <p className="text-slate-400">No active version published.</p>
      )}

      {versions.length > 0 && (
        <div className="border-t border-slate-800 pt-3 space-y-2">
          <button
            type="button"
            aria-expanded={showVersions}
            onClick={() => setShowVersions((prev) => !prev)}
            className="text-xs font-medium text-cyan-300 hover:underline"
          >
            {showVersions
              ? "Hide version history"
              : `Show version history (${versions.length})`}
          </button>
          {showVersions && (
            <ul className="space-y-2">
              {versions.map((ver) => (
                <li
                  key={ver.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2 text-[11px]"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono font-medium text-slate-100">
                      v{ver.version}
                    </span>
                    <span className="text-slate-400">
                      {ver.is_active ? "active" : "inactive"}
                    </span>
                    <span className="text-slate-500">
                      {formatDateTime(ver.created_at)}
                    </span>
                  </div>
                  <HashChip hash={ver.definition_hash} />
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </article>
  );
}

function AgentsCatalogContent() {
  const { api, user } = useAuth();

  const { data, error, isLoading, isRefreshing, lastUpdatedAt, refetch } =
    useApiResource<AgentItem[]>(
      (token) => api.listAgents(token),
      [user?.id],
      {
        enabled: Boolean(user?.id),
      },
    );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-slate-400">
          Read-only catalog of built-in and user-owned agents available for task
          planning. Agent management is deferred beyond M5.
        </p>
        <div className="flex flex-wrap items-center gap-3 text-xs text-slate-400">
          {lastUpdatedAt && <span>Updated {formatDateTime(lastUpdatedAt)}</span>}
          <button
            type="button"
            disabled={isRefreshing}
            onClick={() => void refetch()}
            className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50"
          >
            {isRefreshing ? "Refreshing..." : "Refresh"}
          </button>
        </div>
      </div>

      {isLoading && <LoadingState label="Loading agent catalog..." rows={3} />}

      {!isLoading && error !== null && (
        <ErrorState
          error={error}
          title="Unable to load agents"
          onRetry={() => void refetch()}
        />
      )}

      {!isLoading && error === null && data && (
        <>
          {data.length === 0 ? (
            <EmptyState
              title="No agents available"
              description="Built-in and user-owned agents accessible to your account will appear here."
            />
          ) : (
            <div className="grid grid-cols-1 gap-4">
              {data.map((agent) => (
                <AgentCard key={agent.id} agent={agent} />
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

export default function AgentsPage() {
  return (
    <AppShell
      title="Agent Catalog"
      subtitle="Browse available built-in and custom agents, their capabilities, allowed tools, and immutable versions."
    >
      <ProtectedRoute requiredPermission="agents:read">
        <AgentsCatalogContent />
      </ProtectedRoute>
    </AppShell>
  );
}
