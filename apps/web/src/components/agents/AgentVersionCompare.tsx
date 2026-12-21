"use client";

import { useMemo, useState } from "react";
import type { AgentVersionItem } from "@atlas/shared-types";
import { formatDateTime } from "@/lib/format";
import { HashChip, JsonTextViewer, TextOutputViewer } from "@/components/ui";
import {
  diffAgentVersions,
  formatAgentLimitLabel,
  formatAgentLimitValue,
} from "./agent-validation";

export function AgentVersionCompare({
  versions,
  canClone,
  onCloneVersion,
}: {
  versions: readonly AgentVersionItem[];
  canClone: boolean;
  onCloneVersion?: (version: AgentVersionItem) => void;
}) {
  const ordered = useMemo(
    () => [...versions].sort((a, b) => b.version - a.version),
    [versions],
  );

  const [targetId, setTargetId] = useState<string>(ordered[0]?.id ?? "");
  const [baseId, setBaseId] = useState<string>(
    ordered[1]?.id ?? ordered[0]?.id ?? "",
  );

  const target = ordered.find((v) => v.id === targetId) ?? ordered[0] ?? null;
  const base = ordered.find((v) => v.id === baseId) ?? ordered[1] ?? target;

  if (!ordered.length) {
    return (
      <p className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/50 px-4 py-3 text-xs text-[var(--atlas-text-muted)]">
        No immutable versions recorded for this agent yet.
      </p>
    );
  }

  const diff = base && target ? diffAgentVersions(base, target) : null;
  const limitKeys =
    base && target
      ? Array.from(
          new Set([
            ...Object.keys(base.execution_limits ?? {}),
            ...Object.keys(target.execution_limits ?? {}),
          ]),
        )
      : [];

  return (
    <div className="space-y-5">
      {/* Immutable version timeline */}
      <div className="space-y-2.5">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--atlas-text-secondary)]">
          Immutable Version History ({ordered.length})
        </h3>
        <ul className="space-y-2" aria-label="Agent version history">
          {ordered.map((ver) => (
            <li
              key={ver.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/60 px-4 py-3 text-xs"
            >
              <div className="flex flex-wrap items-center gap-2.5 min-w-0">
                <span className="rounded-md border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] px-2 py-0.5 font-mono text-[11px] font-semibold tabular-nums text-[var(--atlas-text-primary)]">
                  v{ver.version}
                </span>
                <span
                  className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                    ver.is_active
                      ? "border-[var(--atlas-status-ok)]/35 bg-[var(--atlas-status-ok-soft)] text-[var(--atlas-status-ok)]"
                      : "border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-elevated)] text-[var(--atlas-text-muted)]"
                  }`}
                >
                  {ver.is_active ? "Immutable · Active" : "Immutable"}
                </span>
                <span className="text-[11px] tabular-nums text-[var(--atlas-text-muted)]">
                  {formatDateTime(ver.created_at)}
                </span>
                <HashChip hash={ver.definition_hash} />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {canClone && onCloneVersion && (
                  <button
                    type="button"
                    onClick={() => onCloneVersion(ver)}
                    className="rounded-lg border border-[var(--atlas-accent-primary)]/40 bg-[var(--atlas-accent-primary-soft)] px-2.5 py-1 text-[11px] font-medium text-[var(--atlas-accent-primary)] transition-colors hover:bg-[var(--atlas-accent-primary)]/20"
                  >
                    Clone v{ver.version} to Editor
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      </div>

      {/* Side-by-side comparison */}
      {ordered.length >= 2 && base && target && diff && (
        <div className="rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/50 p-4 sm:p-5 space-y-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--atlas-border-subtle)] pb-3">
            <div>
              <h3 className="text-sm font-semibold text-[var(--atlas-text-primary)]">
                Compare Versions
              </h3>
              <p className="text-[11px] text-[var(--atlas-text-muted)]">
                Historical versions are immutable and never overwritten.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <label className="flex items-center gap-1.5 text-[11px] text-[var(--atlas-text-secondary)]">
                Base
                <select
                  aria-label="Base version"
                  value={base.id}
                  onChange={(e) => setBaseId(e.target.value)}
                  className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] px-2 py-1 font-mono text-xs text-[var(--atlas-text-primary)]"
                >
                  {ordered.map((v) => (
                    <option key={v.id} value={v.id}>
                      v{v.version}
                    </option>
                  ))}
                </select>
              </label>
              <span aria-hidden="true" className="text-[var(--atlas-text-muted)]">
                &rarr;
              </span>
              <label className="flex items-center gap-1.5 text-[11px] text-[var(--atlas-text-secondary)]">
                Target
                <select
                  aria-label="Target version"
                  value={target.id}
                  onChange={(e) => setTargetId(e.target.value)}
                  className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] px-2 py-1 font-mono text-xs text-[var(--atlas-text-primary)]"
                >
                  {ordered.map((v) => (
                    <option key={v.id} value={v.id}>
                      v{v.version}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            <span
              className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
                diff.hashChanged
                  ? "border-[var(--atlas-status-warn)]/40 bg-[var(--atlas-status-warn-soft)] text-[var(--atlas-status-warn)]"
                  : "border-[var(--atlas-status-ok)]/35 bg-[var(--atlas-status-ok-soft)] text-[var(--atlas-status-ok)]"
              }`}
            >
              {diff.hashChanged ? "Definition changed" : "Identical hash"}
            </span>
            {diff.instructionsChanged && (
              <span className="rounded-full border border-[var(--atlas-accent-primary)]/35 bg-[var(--atlas-accent-primary-soft)] px-2.5 py-0.5 text-[11px] text-[var(--atlas-accent-primary)]">
                Instructions modified
              </span>
            )}
            {diff.limitsChanged && (
              <span className="rounded-full border border-[var(--atlas-accent-secondary)]/35 bg-[var(--atlas-accent-secondary)]/10 px-2.5 py-0.5 text-[11px] text-[var(--atlas-accent-secondary)]">
                Limits changed
              </span>
            )}
            {diff.modelPolicyChanged && (
              <span className="rounded-full border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] px-2.5 py-0.5 text-[11px] text-[var(--atlas-text-secondary)]">
                Model policy changed
              </span>
            )}
            {diff.memoryPolicyChanged && (
              <span className="rounded-full border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] px-2.5 py-0.5 text-[11px] text-[var(--atlas-text-secondary)]">
                Memory policy changed
              </span>
            )}
            {diff.outputSchemaChanged && (
              <span className="rounded-full border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] px-2.5 py-0.5 text-[11px] text-[var(--atlas-text-secondary)]">
                Output schema changed
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-3 space-y-2">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[var(--atlas-text-muted)]">
                Tool Changes
              </p>
              {diff.addedTools.length === 0 && diff.removedTools.length === 0 ? (
                <p className="text-[11px] text-[var(--atlas-text-muted)]">
                  No tool changes.
                </p>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {diff.addedTools.map((t) => (
                    <span
                      key={`add-${t}`}
                      className="rounded border border-[var(--atlas-status-ok)]/40 bg-[var(--atlas-status-ok-soft)] px-2 py-0.5 font-mono text-[11px] text-[var(--atlas-status-ok)]"
                    >
                      + {t}
                    </span>
                  ))}
                  {diff.removedTools.map((t) => (
                    <span
                      key={`rm-${t}`}
                      className="rounded border border-[var(--atlas-status-danger)]/40 bg-[var(--atlas-status-danger-soft)] px-2 py-0.5 font-mono text-[11px] text-[var(--atlas-status-danger)] line-through"
                    >
                      - {t}
                    </span>
                  ))}
                </div>
              )}
            </div>

            <div className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-3 space-y-2">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[var(--atlas-text-muted)]">
                Capability Changes
              </p>
              {diff.addedCapabilities.length === 0 &&
              diff.removedCapabilities.length === 0 ? (
                <p className="text-[11px] text-[var(--atlas-text-muted)]">
                  No capability changes.
                </p>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {diff.addedCapabilities.map((c) => (
                    <span
                      key={`add-${c}`}
                      className="rounded border border-[var(--atlas-status-ok)]/40 bg-[var(--atlas-status-ok-soft)] px-2 py-0.5 text-[11px] text-[var(--atlas-status-ok)]"
                    >
                      + {c}
                    </span>
                  ))}
                  {diff.removedCapabilities.map((c) => (
                    <span
                      key={`rm-${c}`}
                      className="rounded border border-[var(--atlas-status-danger)]/40 bg-[var(--atlas-status-danger-soft)] px-2 py-0.5 text-[11px] text-[var(--atlas-status-danger)] line-through"
                    >
                      - {c}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>

          {limitKeys.length > 0 && (
            <div className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-3 space-y-2">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[var(--atlas-text-muted)]">
                Execution Limits Comparison
              </p>
              <dl className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {limitKeys.map((key) => {
                  const bv = base.execution_limits?.[key];
                  const tv = target.execution_limits?.[key];
                  const changed = JSON.stringify(bv) !== JSON.stringify(tv);
                  return (
                    <div
                      key={key}
                      className={`rounded-lg border px-2.5 py-2 ${
                        changed
                          ? "border-[var(--atlas-accent-primary)]/40 bg-[var(--atlas-accent-primary-soft)]/50"
                          : "border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/50"
                      }`}
                    >
                      <dt className="text-[10px] uppercase tracking-wider text-[var(--atlas-text-muted)]">
                        {formatAgentLimitLabel(key)}
                      </dt>
                      <dd className="mt-0.5 font-mono text-xs text-[var(--atlas-text-primary)]">
                        {changed
                          ? `${formatAgentLimitValue(key, bv)} → ${formatAgentLimitValue(key, tv)}`
                          : formatAgentLimitValue(key, tv)}
                      </dd>
                    </div>
                  );
                })}
              </dl>
            </div>
          )}

          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            <TextOutputViewer
              content={base.instructions}
              title={`v${base.version} Instructions`}
              defaultExpanded={false}
              showSensitiveNotice={false}
            />
            <TextOutputViewer
              content={target.instructions}
              title={`v${target.version} Instructions`}
              defaultExpanded={false}
              showSensitiveNotice={false}
            />
          </div>

          {(diff.modelPolicyChanged ||
            diff.memoryPolicyChanged ||
            diff.outputSchemaChanged) && (
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              <JsonTextViewer
                data={{
                  model_policy: base.model_policy,
                  memory_policy: base.memory_policy,
                  output_schema: base.output_schema,
                }}
                title={`v${base.version} Policies & Schema`}
                defaultExpanded={false}
                showSensitiveNotice={false}
              />
              <JsonTextViewer
                data={{
                  model_policy: target.model_policy,
                  memory_policy: target.memory_policy,
                  output_schema: target.output_schema,
                }}
                title={`v${target.version} Policies & Schema`}
                defaultExpanded={false}
                showSensitiveNotice={false}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
