"use client";

import Link from "next/link";
import { FormEvent, useCallback, useState } from "react";
import type {
  AgentItem,
  AgentVersionItem,
  ToolDefinitionItem,
} from "@atlas/shared-types";
import { useToast } from "@/components/shell";
import {
  ConfirmDialog,
  ErrorState,
  HashChip,
  JsonTextViewer,
  LoadingState,
  TextOutputViewer,
} from "@/components/ui";
import { AtlasApiError } from "@/lib/api-client";
import { useAuth } from "@/lib/auth-context";
import { formatDateTime } from "@/lib/format";
import { TONE_BADGE_CLASSES } from "@/lib/status-maps";
import { useApiResource } from "@/lib/use-api-resource";
import { hasPermission } from "@/lib/validation";
import {
  canCreateAgentVersion,
  canManageAgent,
  formatAgentLimitLabel,
  formatAgentLimitValue,
  validateAgentMetadataClient,
} from "./agent-validation";
import { AgentVersionCompare } from "./AgentVersionCompare";
import { AgentVersionEditor } from "./AgentVersionEditor";

type StudioTab = "overview" | "versions" | "edit";

interface AgentStudioBundle {
  agent: AgentItem;
  tools: ToolDefinitionItem[];
}

export function AgentDetailView({ agentId }: { agentId: string }) {
  const { api, user, profile, authedRequest } = useAuth();
  const { pushToast } = useToast();
  const permissions = profile?.permissions;
  const canReadTools =
    hasPermission(permissions, "tools:read") &&
    typeof api?.listTools === "function";

  const [activeTab, setActiveTab] = useState<StudioTab>("overview");
  const [editorSeed, setEditorSeed] = useState<{
    version: AgentVersionItem | null;
    label: string | null;
  }>({ version: null, label: null });
  const [editorDirty, setEditorDirty] = useState(false);

  const [editingMeta, setEditingMeta] = useState(false);
  const [metaName, setMetaName] = useState("");
  const [metaDesc, setMetaDesc] = useState("");
  const [metaError, setMetaError] = useState<string | null>(null);
  const [metaBusy, setMetaBusy] = useState(false);

  const [statusConfirm, setStatusConfirm] = useState<
    "archived" | "active" | null
  >(null);
  const [statusBusy, setStatusBusy] = useState(false);

  const { data, error, isLoading, isRefreshing, lastUpdatedAt, refetch } =
    useApiResource<AgentStudioBundle>(
      async (token) => {
        const agent = await api.getAgent(token, agentId);
        let tools: ToolDefinitionItem[] = [];
        if (canReadTools) {
          try {
            const toolRes = await api.listTools(token, { enabled_only: true });
            tools = toolRes.items;
          } catch (err) {
            if (err instanceof AtlasApiError && err.status === 401) throw err;
          }
        }
        return { agent, tools };
      },
      [agentId, canReadTools],
      { enabled: Boolean(user?.id && agentId) },
    );

  const agent = data?.agent ?? null;
  const manageAllowed = agent
    ? canManageAgent(agent, user?.id, permissions)
    : false;
  const versionAllowed = agent
    ? canCreateAgentVersion(agent, user?.id, permissions)
    : false;

  const isUnavailable =
    !isLoading &&
    error instanceof AtlasApiError &&
    (error.status === 403 || error.status === 404);

  const handleOpenMetaEdit = () => {
    if (!agent) return;
    setMetaName(agent.name);
    setMetaDesc(agent.description);
    setMetaError(null);
    setEditingMeta(true);
  };

  const handleSaveMeta = async (e: FormEvent) => {
    e.preventDefault();
    if (!agent || metaBusy) return;
    const errs = validateAgentMetadataClient({
      name: metaName,
      description: metaDesc,
      requireSlug: false,
    });
    if (errs.length > 0) {
      setMetaError(errs.join(" "));
      return;
    }
    setMetaBusy(true);
    setMetaError(null);
    try {
      await authedRequest((token) =>
        api.updateAgent(token, agent.id, {
          name: metaName.trim(),
          description: metaDesc.trim(),
        }),
      );
      setEditingMeta(false);
      pushToast({ tone: "success", title: "Agent details updated" });
      await refetch();
    } catch (err) {
      setMetaError(
        err instanceof Error ? err.message : "Failed to update agent details.",
      );
    } finally {
      setMetaBusy(false);
    }
  };

  const handleStatusChange = async (nextStatus: "archived" | "active") => {
    if (!agent || statusBusy) return;
    setStatusBusy(true);
    try {
      await authedRequest((token) =>
        api.updateAgent(token, agent.id, { status: nextStatus }),
      );
      setStatusConfirm(null);
      pushToast({
        tone: "success",
        title: nextStatus === "archived" ? "Agent archived" : "Agent restored",
        description:
          nextStatus === "archived"
            ? "Archived agents are excluded from future mission planning."
            : "This agent is active again for mission planning.",
      });
      await refetch();
    } catch (err) {
      setStatusConfirm(null);
      pushToast({
        tone: "error",
        title: "Status update failed",
        description:
          err instanceof Error ? err.message : "Unable to change agent status.",
      });
    } finally {
      setStatusBusy(false);
    }
  };

  const handleCloneVersion = useCallback(
    (ver: AgentVersionItem) => {
      if (!agent) return;
      const maxVer = agent.versions.reduce(
        (m, v) => (v.version > m ? v.version : m),
        agent.latest_version?.version ?? 0,
      );
      setEditorSeed({
        version: ver,
        label: `Draft cloned from immutable v${ver.version} — will publish as v${maxVer + 1}.`,
      });
      setActiveTab("edit");
    },
    [agent],
  );

  const handleSwitchTab = (next: StudioTab) => {
    if (next === "edit" && activeTab !== "edit" && !editorSeed.version && agent) {
      setEditorSeed({ version: agent.latest_version, label: null });
    }
    setActiveTab(next);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          href="/agents"
          className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--atlas-text-primary)] transition-colors hover:border-[var(--atlas-border-strong)] hover:bg-[var(--atlas-bg-elevated)]"
        >
          &larr; Back to Agent Hub
        </Link>
        <div className="flex flex-wrap items-center gap-3 text-xs text-[var(--atlas-text-muted)]">
          {lastUpdatedAt && (
            <span className="tabular-nums">
              Updated {formatDateTime(lastUpdatedAt)}
            </span>
          )}
          <button
            type="button"
            disabled={isRefreshing}
            onClick={() => void refetch()}
            className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--atlas-text-primary)] hover:bg-[var(--atlas-bg-elevated)] disabled:opacity-50"
          >
            {isRefreshing ? "Refreshing..." : "Refresh"}
          </button>
        </div>
      </div>

      {isLoading && <LoadingState label="Loading agent studio..." rows={4} />}

      {isUnavailable && (
        <div
          role="alert"
          className="rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-8 space-y-3"
        >
          <h2 className="text-lg font-semibold text-[var(--atlas-text-primary)]">
            Agent Not Available
          </h2>
          <p className="text-sm text-[var(--atlas-text-secondary)]">
            This agent could not be found or you do not have access to view it.
          </p>
          <Link
            href="/agents"
            className="inline-block text-sm font-medium text-[var(--atlas-accent-primary)] hover:underline"
          >
            Return to Agent Hub
          </Link>
        </div>
      )}

      {!isLoading && !isUnavailable && error !== null && (
        <ErrorState
          error={error}
          title="Unable to load agent"
          onRetry={() => void refetch()}
        />
      )}

      {!isLoading && error === null && agent && (
        <div className="space-y-6">
          {/* Studio Header */}
          <section className="rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-5 sm:p-6 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="space-y-2 min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-xl font-semibold tracking-tight text-[var(--atlas-text-primary)]">
                    {agent.name}
                  </h2>
                  <span className="rounded-md border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-2 py-0.5 font-mono text-[11px] text-[var(--atlas-text-secondary)]">
                    {agent.slug}
                  </span>
                  {agent.latest_version && (
                    <span className="rounded-md border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-2 py-0.5 font-mono text-[11px] tabular-nums text-[var(--atlas-text-primary)]">
                      v{agent.latest_version.version}
                    </span>
                  )}
                </div>
                <p className="max-w-3xl text-sm text-[var(--atlas-text-secondary)] whitespace-pre-wrap break-words">
                  {agent.description}
                </p>
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <span
                    className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium capitalize ${
                      agent.status === "active"
                        ? TONE_BADGE_CLASSES.success
                        : agent.status === "expired"
                          ? TONE_BADGE_CLASSES.danger
                          : TONE_BADGE_CLASSES.neutral
                    }`}
                  >
                    {agent.status}
                  </span>
                  <span
                    className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
                      agent.agent_type === "builtin"
                        ? "border-[var(--atlas-accent-secondary)]/35 bg-[var(--atlas-accent-secondary)]/10 text-[var(--atlas-accent-secondary)]"
                        : "border-[var(--atlas-accent-primary)]/35 bg-[var(--atlas-accent-primary-soft)] text-[var(--atlas-accent-primary)]"
                    }`}
                  >
                    {agent.agent_type === "builtin"
                      ? manageAllowed
                        ? "System Built-in (SUPER_ADMIN)"
                        : "System Built-in (Read-Only)"
                      : agent.agent_type === "dynamic"
                        ? "Dynamic (Immutable)"
                        : "Custom Agent"}
                  </span>
                </div>
              </div>

              {/* Contextual Actions */}
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {agent.status === "active" && (
                  <Link
                    href="/tasks/new"
                    className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-1.5 text-xs font-medium text-[var(--atlas-text-primary)] hover:border-[var(--atlas-accent-primary)]/40"
                  >
                    Delegate Mission
                  </Link>
                )}
                {manageAllowed && !editingMeta && (
                  <button
                    type="button"
                    onClick={handleOpenMetaEdit}
                    className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-1.5 text-xs font-medium text-[var(--atlas-text-primary)] hover:bg-[var(--atlas-bg-elevated)]"
                  >
                    Edit Details
                  </button>
                )}
                {manageAllowed && agent.status === "active" && (
                  <button
                    type="button"
                    onClick={() => setStatusConfirm("archived")}
                    className="rounded-lg border border-[var(--atlas-status-warn)]/50 bg-[var(--atlas-status-warn-soft)] px-3 py-1.5 text-xs font-medium text-[var(--atlas-status-warn)] hover:brightness-110"
                  >
                    Archive Agent
                  </button>
                )}
                {manageAllowed && agent.status !== "active" && (
                  <button
                    type="button"
                    onClick={() => setStatusConfirm("active")}
                    className="rounded-lg border border-[var(--atlas-status-ok)]/50 bg-[var(--atlas-status-ok-soft)] px-3 py-1.5 text-xs font-medium text-[var(--atlas-status-ok)] hover:brightness-110"
                  >
                    Restore Agent
                  </button>
                )}
              </div>
            </div>

            {editingMeta && (
              <form
                onSubmit={(e) => void handleSaveMeta(e)}
                className="space-y-3 rounded-xl border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)]/70 p-4 text-xs"
              >
                <p className="font-semibold text-[var(--atlas-text-primary)]">
                  Update Agent Metadata
                </p>
                {metaError && (
                  <p role="alert" className="text-[var(--atlas-status-danger)]">
                    {metaError}
                  </p>
                )}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <label className="space-y-1">
                    <span className="block text-[var(--atlas-text-secondary)]">
                      Name
                    </span>
                    <input
                      type="text"
                      required
                      maxLength={120}
                      value={metaName}
                      onChange={(e) => setMetaName(e.target.value)}
                      className="w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] px-3 py-1.5 text-xs text-[var(--atlas-text-primary)]"
                    />
                  </label>
                  <label className="space-y-1 sm:col-span-2">
                    <span className="block text-[var(--atlas-text-secondary)]">
                      Description
                    </span>
                    <textarea
                      rows={2}
                      required
                      maxLength={1000}
                      value={metaDesc}
                      onChange={(e) => setMetaDesc(e.target.value)}
                      className="w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] px-3 py-1.5 text-xs text-[var(--atlas-text-primary)]"
                    />
                  </label>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="submit"
                    disabled={metaBusy}
                    className="rounded-lg bg-[var(--atlas-accent-primary)] px-3.5 py-1.5 text-xs font-semibold text-slate-950 disabled:opacity-50"
                  >
                    {metaBusy ? "Saving..." : "Save Details"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditingMeta(false)}
                    className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] px-3 py-1.5 text-xs text-[var(--atlas-text-secondary)]"
                  >
                    Cancel
                  </button>
                </div>
              </form>
            )}

            {agent.agent_type === "dynamic" && (
              <div className="rounded-xl border border-[var(--atlas-status-warn)]/35 bg-[var(--atlas-status-warn-soft)] px-4 py-2.5 text-xs text-[var(--atlas-status-warn)]">
                Temporary dynamic agents are immutable after creation and cannot
                publish additional versions.
              </div>
            )}
          </section>

          {/* Studio Tabs */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div
              role="tablist"
              aria-label="Agent studio sections"
              className="inline-flex rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-1"
            >
              <button
                role="tab"
                type="button"
                aria-selected={activeTab === "overview"}
                onClick={() => handleSwitchTab("overview")}
                className={`rounded-lg px-4 py-1.5 text-xs font-medium transition-colors ${
                  activeTab === "overview"
                    ? "border border-[var(--atlas-accent-primary)]/40 bg-[var(--atlas-accent-primary-soft)] text-[var(--atlas-accent-primary)]"
                    : "text-[var(--atlas-text-secondary)] hover:text-[var(--atlas-text-primary)]"
                }`}
              >
                Overview &amp; Config
              </button>
              <button
                role="tab"
                type="button"
                aria-selected={activeTab === "versions"}
                onClick={() => handleSwitchTab("versions")}
                className={`rounded-lg px-4 py-1.5 text-xs font-medium transition-colors ${
                  activeTab === "versions"
                    ? "border border-[var(--atlas-accent-primary)]/40 bg-[var(--atlas-accent-primary-soft)] text-[var(--atlas-accent-primary)]"
                    : "text-[var(--atlas-text-secondary)] hover:text-[var(--atlas-text-primary)]"
                }`}
              >
                Versions &amp; Compare ({agent.versions.length})
              </button>
              {versionAllowed && (
                <button
                  role="tab"
                  type="button"
                  aria-selected={activeTab === "edit"}
                  onClick={() => handleSwitchTab("edit")}
                  className={`rounded-lg px-4 py-1.5 text-xs font-medium transition-colors ${
                    activeTab === "edit"
                      ? "border border-[var(--atlas-accent-primary)]/40 bg-[var(--atlas-accent-primary-soft)] text-[var(--atlas-accent-primary)]"
                      : "text-[var(--atlas-text-secondary)] hover:text-[var(--atlas-text-primary)]"
                  }`}
                >
                  Edit &amp; Validate
                  {editorDirty && (
                    <span
                      aria-label="Unsaved changes"
                      className="ml-1.5 inline-block h-1.5 w-1.5 rounded-full bg-[var(--atlas-status-warn)]"
                    />
                  )}
                </button>
              )}
            </div>
          </div>

          {/* Tab Panel */}
          <section className="rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-5 sm:p-6">
            {activeTab === "overview" && (
              <div className="space-y-5 text-xs">
                {agent.latest_version ? (
                  <>
                    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                      <div className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/60 p-4 space-y-2">
                        <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[var(--atlas-text-muted)]">
                          Capabilities
                        </h3>
                        <div className="flex flex-wrap gap-1.5">
                          {agent.latest_version.capabilities.map((cap) => (
                            <span
                              key={cap}
                              className="rounded-md border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] px-2.5 py-1 text-[11px] text-[var(--atlas-text-primary)]"
                            >
                              {cap}
                            </span>
                          ))}
                        </div>
                      </div>

                      <div className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/60 p-4 space-y-2">
                        <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[var(--atlas-text-muted)]">
                          Allowed Tools
                        </h3>
                        <div className="flex flex-wrap gap-1.5">
                          {agent.latest_version.allowed_tools.map((tool) => (
                            <span
                              key={tool}
                              className="rounded-md border border-[var(--atlas-accent-primary)]/30 bg-[var(--atlas-accent-primary-soft)] px-2.5 py-1 font-mono text-[11px] text-[var(--atlas-accent-primary)]"
                            >
                              {tool}
                            </span>
                          ))}
                        </div>
                      </div>
                    </div>

                    {Object.keys(agent.latest_version.execution_limits ?? {})
                      .length > 0 && (
                      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                        {Object.entries(
                          agent.latest_version.execution_limits,
                        ).map(([key, value]) => (
                          <div
                            key={key}
                            className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/60 p-3"
                          >
                            <dt className="text-[11px] uppercase tracking-wider text-[var(--atlas-text-muted)]">
                              {formatAgentLimitLabel(key)}
                            </dt>
                            <dd className="mt-1 font-mono text-sm font-semibold tabular-nums text-[var(--atlas-text-primary)]">
                              {formatAgentLimitValue(key, value)}
                            </dd>
                          </div>
                        ))}
                      </dl>
                    )}

                    {/* Collapsed-by-default safe viewers (T12/T13) */}
                    <div className="space-y-3">
                      <TextOutputViewer
                        content={agent.latest_version.instructions}
                        title={`System Instructions (v${agent.latest_version.version})`}
                        defaultExpanded={false}
                        showSensitiveNotice={false}
                      />
                      <JsonTextViewer
                        data={agent.latest_version.model_policy}
                        title="Model Policy"
                        defaultExpanded={false}
                        showSensitiveNotice={false}
                      />
                      <JsonTextViewer
                        data={agent.latest_version.memory_policy}
                        title="Memory Policy"
                        defaultExpanded={false}
                        showSensitiveNotice={false}
                      />
                      <JsonTextViewer
                        data={agent.latest_version.output_schema}
                        title="Output Schema"
                        defaultExpanded={false}
                        showSensitiveNotice={false}
                      />
                    </div>
                  </>
                ) : (
                  <p className="text-[var(--atlas-text-muted)]">
                    No active version published for this agent.
                  </p>
                )}

                <details className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/50 px-4 py-3">
                  <summary className="cursor-pointer select-none font-medium text-[var(--atlas-text-secondary)] hover:text-[var(--atlas-text-primary)]">
                    Technical Details &amp; Definition Hash
                  </summary>
                  <dl className="mt-3 grid grid-cols-1 gap-3 border-t border-[var(--atlas-border-subtle)] pt-3 sm:grid-cols-2">
                    <div>
                      <dt className="text-[var(--atlas-text-muted)]">
                        Agent ID
                      </dt>
                      <dd className="mt-0.5 font-mono text-[var(--atlas-text-primary)] break-all">
                        {agent.id}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[var(--atlas-text-muted)]">Owner</dt>
                      <dd className="mt-0.5 font-mono text-[var(--atlas-text-primary)] break-all">
                        {agent.owner_id ?? "System (built-in)"}
                      </dd>
                    </div>
                    {agent.latest_version && (
                      <div className="sm:col-span-2">
                        <dt className="text-[var(--atlas-text-muted)]">
                          Definition Hash (v{agent.latest_version.version})
                        </dt>
                        <dd className="mt-1">
                          <HashChip
                            hash={agent.latest_version.definition_hash}
                          />
                        </dd>
                      </div>
                    )}
                  </dl>
                </details>
              </div>
            )}

            {activeTab === "versions" && (
              <AgentVersionCompare
                versions={agent.versions}
                canClone={versionAllowed}
                onCloneVersion={handleCloneVersion}
              />
            )}

            {activeTab === "edit" && versionAllowed && (
              <AgentVersionEditor
                agent={agent}
                seedVersion={editorSeed.version ?? agent.latest_version}
                seedSourceLabel={editorSeed.label}
                tools={data?.tools ?? []}
                onDirtyChange={setEditorDirty}
                onValidate={(payload) =>
                  authedRequest((token) =>
                    api.validateAgent(token, agent.id, payload),
                  )
                }
                onPublish={async (payload) => {
                  const created = await authedRequest((token) =>
                    api.createAgentVersion(token, agent.id, payload),
                  );
                  pushToast({
                    tone: "success",
                    title: `Published version v${created.version}`,
                    description:
                      "Previous versions remain immutable in version history.",
                  });
                  setEditorDirty(false);
                  setEditorSeed({ version: created, label: null });
                  await refetch();
                  setActiveTab("versions");
                  return created;
                }}
              />
            )}
          </section>
        </div>
      )}

      <ConfirmDialog
        open={statusConfirm !== null}
        title={
          statusConfirm === "archived" ? "Archive Agent" : "Restore Agent"
        }
        description={
          statusConfirm === "archived"
            ? "Archiving removes this agent from future mission planning while preserving its immutable version history. You can restore it later."
            : "Restoring makes this agent active and eligible for mission planning again."
        }
        confirmLabel={
          statusConfirm === "archived" ? "Confirm Archive" : "Confirm Restore"
        }
        tone={statusConfirm === "archived" ? "warning" : "primary"}
        isSubmitting={statusBusy}
        onCancel={() => {
          if (!statusBusy) setStatusConfirm(null);
        }}
        onConfirm={() => {
          if (statusConfirm) void handleStatusChange(statusConfirm);
        }}
      />
    </div>
  );
}
