"use client";

import { useEffect, useId, useRef, useState } from "react";
import type { ToolDefinitionItem } from "@atlas/shared-types";
import { HashChip, JsonTextViewer, RiskBadge } from "@/components/ui";
import { useAuth } from "@/lib/auth-context";
import { formatBytes, formatDateTime } from "@/lib/format";

function CapabilityFlag({ label, enabled }: { label: string; enabled: boolean }) {
  return (
    <div className="flex items-center justify-between gap-2 rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] px-3 py-2 text-xs">
      <span className="text-[var(--atlas-text-secondary)]">{label}</span>
      <span
        className={`rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold uppercase ${
          enabled
            ? "border-[var(--atlas-accent-primary)]/35 bg-[var(--atlas-accent-primary-soft)] text-[var(--atlas-accent-primary)]"
            : "border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] text-[var(--atlas-text-muted)]"
        }`}
      >
        {enabled ? "Yes" : "No"}
      </span>
    </div>
  );
}

export function ToolDetailDrawer({
  tool,
  canManageTools,
  isToggling = false,
  onClose,
  onRequestToggle,
}: {
  tool: ToolDefinitionItem | null;
  canManageTools: boolean;
  isToggling?: boolean;
  onClose: () => void;
  onRequestToggle: (tool: ToolDefinitionItem) => void;
}) {
  const { api, accessToken, authedRequest } = useAuth();
  const titleId = useId();
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  const [detail, setDetail] = useState<ToolDefinitionItem | null>(tool);
  const [isLoadingDetail, setIsLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  useEffect(() => {
    if (!tool) {
      setDetail(null);
      setDetailError(null);
      setIsLoadingDetail(false);
      return;
    }

    setDetail(tool);
    setDetailError(null);
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    requestAnimationFrame(() => {
      closeBtnRef.current?.focus();
    });

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      previousFocusRef.current?.focus();
    };
  }, [onClose, tool]);

  useEffect(() => {
    if (!tool || !accessToken || typeof api.getToolDefinition !== "function") {
      return;
    }
    let cancelled = false;
    setIsLoadingDetail(true);
    setDetailError(null);

    void authedRequest((token) =>
      api.getToolDefinition(token, tool.name, tool.version),
    )
      .then((fresh) => {
        if (!cancelled) {
          setDetail(fresh);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setDetailError(
            err instanceof Error
              ? err.message
              : "Could not refresh latest tool metadata.",
          );
        }
      })
      .finally(() => {
        if (!cancelled) {
          setIsLoadingDetail(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [accessToken, api, authedRequest, tool]);

  if (!tool || !detail) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-[var(--atlas-backdrop)] backdrop-blur-sm"
      role="presentation"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="atlas-fade-in flex h-full w-full max-w-xl flex-col border-l border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-rail)] shadow-[var(--atlas-shadow-elevated)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-[var(--atlas-border-subtle)] px-5 py-4">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2
                id={titleId}
                className="truncate text-lg font-semibold tracking-tight text-[var(--atlas-text-primary)]"
              >
                {detail.display_name}
              </h2>
              <span className="rounded-full border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] px-2 py-0.5 font-mono text-[10px] text-[var(--atlas-text-secondary)]">
                v{detail.version}
              </span>
            </div>
            <p className="truncate font-mono text-xs text-[var(--atlas-accent-primary)]">
              {detail.name}
            </p>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            aria-label="Close tool details"
            onClick={onClose}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] text-[var(--atlas-text-secondary)] transition-colors hover:border-[var(--atlas-border-strong)] hover:text-[var(--atlas-text-primary)]"
          >
            <svg
              className="h-4 w-4"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              aria-hidden="true"
            >
              <path strokeLinecap="round" d="M6 18 18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-5 space-y-5">
          {isLoadingDetail && (
            <p className="font-mono text-[11px] text-[var(--atlas-text-muted)]">
              Refreshing live tool definition...
            </p>
          )}
          {detailError && (
            <div
              role="alert"
              className="rounded-xl border border-[var(--atlas-status-warn)]/40 bg-[var(--atlas-status-warn-soft)] px-3 py-2 text-xs text-[var(--atlas-status-warn)]"
            >
              Showing cached catalog snapshot: {detailError}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
                detail.is_enabled
                  ? "border-[var(--atlas-status-ok)]/35 bg-[var(--atlas-status-ok-soft)] text-[var(--atlas-status-ok)]"
                  : "border-[var(--atlas-status-danger)]/40 bg-[var(--atlas-status-danger-soft)] text-[var(--atlas-status-danger)]"
              }`}
            >
              <span
                aria-hidden="true"
                className={`h-1.5 w-1.5 rounded-full ${
                  detail.is_enabled
                    ? "bg-[var(--atlas-status-ok)]"
                    : "bg-[var(--atlas-status-danger)]"
                }`}
              />
              {detail.is_enabled ? "Enabled" : "Disabled"}
            </span>
            <RiskBadge riskClass={detail.default_risk_class} />
            <span className="rounded-full border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] px-2.5 py-0.5 font-mono text-[10px] uppercase tracking-wider text-[var(--atlas-text-secondary)]">
              {detail.category.replace(/_/g, " ")}
            </span>
          </div>

          <p className="text-sm leading-relaxed text-[var(--atlas-text-secondary)]">
            {detail.description}
          </p>

          <section className="space-y-2.5">
            <h3 className="font-mono text-[10px] font-semibold uppercase tracking-widest text-[var(--atlas-text-muted)]">
              Execution Limits &amp; Targets
            </h3>
            <div className="grid gap-2.5 sm:grid-cols-2">
              <div className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] px-3.5 py-2.5">
                <p className="text-[11px] text-[var(--atlas-text-muted)]">
                  Default Target
                </p>
                <p className="mt-0.5 font-mono text-xs font-medium text-[var(--atlas-text-primary)]">
                  {detail.default_target}
                </p>
              </div>
              <div className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] px-3.5 py-2.5">
                <p className="text-[11px] text-[var(--atlas-text-muted)]">
                  Timeout / Max
                </p>
                <p className="mt-0.5 font-mono text-xs font-medium tabular-nums text-[var(--atlas-text-primary)]">
                  {detail.timeout_seconds}s / {detail.max_timeout_seconds}s
                </p>
              </div>
              <div className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] px-3.5 py-2.5">
                <p className="text-[11px] text-[var(--atlas-text-muted)]">
                  Max Output
                </p>
                <p className="mt-0.5 font-mono text-xs font-medium tabular-nums text-[var(--atlas-text-primary)]">
                  {formatBytes(detail.max_output_bytes)}
                </p>
              </div>
              <div className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] px-3.5 py-2.5">
                <p className="text-[11px] text-[var(--atlas-text-muted)]">
                  Updated
                </p>
                <p className="mt-0.5 font-mono text-xs tabular-nums text-[var(--atlas-text-primary)]">
                  {formatDateTime(detail.updated_at)}
                </p>
              </div>
            </div>

            <div className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] px-3.5 py-2.5 space-y-1.5">
              <p className="text-[11px] text-[var(--atlas-text-muted)]">
                Allowed Targets
              </p>
              <div className="flex flex-wrap gap-1.5">
                {detail.allowed_targets.map((target) => (
                  <span
                    key={target}
                    className="rounded-md border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-2 py-0.5 font-mono text-[11px] text-[var(--atlas-text-secondary)]"
                  >
                    {target}
                  </span>
                ))}
              </div>
            </div>
          </section>

          <section className="space-y-2.5">
            <h3 className="font-mono text-[10px] font-semibold uppercase tracking-widest text-[var(--atlas-text-muted)]">
              Safety &amp; Capabilities
            </h3>
            <div className="grid gap-2 sm:grid-cols-2">
              <CapabilityFlag
                label="Requires workspace"
                enabled={detail.requires_workspace}
              />
              <CapabilityFlag
                label="Supports cancellation"
                enabled={detail.supports_cancellation}
              />
              <CapabilityFlag
                label="Network access"
                enabled={detail.network_access}
              />
              <CapabilityFlag
                label="Prohibited autonomous"
                enabled={detail.is_prohibited_autonomous}
              />
            </div>

            <div className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] px-3.5 py-2.5 space-y-1.5">
              <p className="text-[11px] text-[var(--atlas-text-muted)]">
                Required Permissions
              </p>
              {detail.required_permissions.length === 0 ? (
                <p className="text-xs text-[var(--atlas-text-muted)]">None</p>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {detail.required_permissions.map((perm) => (
                    <span
                      key={perm}
                      className="rounded-md border border-[var(--atlas-accent-ai)]/35 bg-[var(--atlas-accent-ai-soft)] px-2 py-0.5 font-mono text-[11px] text-[var(--atlas-accent-ai)]"
                    >
                      {perm}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </section>

          <section className="space-y-2.5">
            <h3 className="font-mono text-[10px] font-semibold uppercase tracking-widest text-[var(--atlas-text-muted)]">
              Schemas &amp; Integrity
            </h3>
            <div className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] px-3.5 py-2.5">
              <HashChip hash={detail.schema_hash} label="Schema SHA-256" />
            </div>
            <JsonTextViewer
              data={detail.input_schema}
              title="Input Schema"
              defaultExpanded={false}
            />
            <JsonTextViewer
              data={detail.output_schema}
              title="Output Schema"
              defaultExpanded={false}
            />
          </section>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] px-5 py-3.5">
          {canManageTools ? (
            <button
              type="button"
              disabled={isToggling}
              onClick={() => onRequestToggle(detail)}
              className={`rounded-lg border px-4 py-2 text-xs font-semibold transition-colors disabled:opacity-50 ${
                detail.is_enabled
                  ? "border-[var(--atlas-status-danger)]/45 bg-[var(--atlas-status-danger-soft)] text-[var(--atlas-status-danger)] hover:brightness-110"
                  : "border-[var(--atlas-status-ok)]/45 bg-[var(--atlas-status-ok-soft)] text-[var(--atlas-status-ok)] hover:brightness-110"
              }`}
            >
              {detail.is_enabled ? "Disable Tool" : "Enable Tool"}
            </button>
          ) : (
            <p className="text-[11px] text-[var(--atlas-text-muted)]">
              Read-only view (requires tools:manage to toggle availability).
            </p>
          )}
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-elevated)] px-4 py-2 text-xs font-medium text-[var(--atlas-text-primary)] hover:bg-[var(--atlas-bg-canvas)]"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
