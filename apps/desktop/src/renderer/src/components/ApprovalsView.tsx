import { useCallback, useEffect, useState } from "react";
import type { ApprovalItem } from "@atlas/shared-types";
import {
  formatDesktopDate,
  isValidActionHash,
  truncateHash,
  type DesktopApiClient,
} from "../lib/desktop-api";

const APPROVAL_FILTERS = [
  "pending",
  "all",
  "approved",
  "rejected",
  "expired",
  "cancelled",
] as const;

export interface ApprovalsViewProps {
  api: DesktopApiClient;
  userId: string;
  onSummaryDirty?: () => void;
  initialApprovals?: ApprovalItem[];
  initialError?: string | null;
}

export function ApprovalsView({
  api,
  userId,
  onSummaryDirty,
  initialApprovals,
  initialError = null,
}: ApprovalsViewProps) {
  const [approvals, setApprovals] = useState<ApprovalItem[]>(
    initialApprovals ?? [],
  );
  const [statusFilter, setStatusFilter] = useState<string>("pending");
  const [isLoading, setIsLoading] = useState<boolean>(
    initialApprovals === undefined,
  );
  const [error, setError] = useState<string | null>(initialError);
  const [notice, setNotice] = useState<string | null>(null);

  const [selectedId, setSelectedId] = useState<string | null>(
    initialApprovals?.[0]?.id ?? null,
  );
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmHighRisk, setConfirmHighRisk] = useState(false);

  const selected = approvals.find((a) => a.id === selectedId) ?? null;

  const loadApprovals = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const res = await api.fetchApprovals(userId, statusFilter);
      setApprovals(res.items);
      if (
        res.items.length > 0 &&
        !res.items.some((item) => item.id === selectedId)
      ) {
        setSelectedId(res.items[0].id);
      } else if (res.items.length === 0) {
        setSelectedId(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load approvals.");
    } finally {
      setIsLoading(false);
    }
  }, [api, selectedId, statusFilter, userId]);

  useEffect(() => {
    if (initialApprovals !== undefined && statusFilter === "pending") return;
    void loadApprovals();
  }, [initialApprovals, loadApprovals, statusFilter]);

  useEffect(() => {
    setConfirmHighRisk(false);
  }, [selectedId]);

  const handleDecision = async (kind: "approve" | "reject" | "cancel") => {
    if (!selected || busy) return;
    const isHighRisk =
      selected.risk_class === "high" || selected.risk_class === "critical";
    if (kind === "approve" && isHighRisk && !confirmHighRisk) {
      setConfirmHighRisk(true);
      return;
    }

    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      if (kind === "approve") {
        await api.approveApproval(selected.id, selected.action_hash, reason);
        setNotice("Action approved with verified SHA-256 action hash.");
      } else if (kind === "reject") {
        await api.rejectApproval(selected.id, reason);
        setNotice("Action rejected.");
      } else {
        await api.cancelApproval(selected.id, reason);
        setNotice("Approval request cancelled.");
      }
      setReason("");
      setConfirmHighRisk(false);
      await loadApprovals();
      onSummaryDirty?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to ${kind} approval.`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          role="group"
          aria-label="Filter approvals by status"
          className="flex flex-wrap gap-1.5"
        >
          {APPROVAL_FILTERS.map((s) => {
            const active = statusFilter === s;
            return (
              <button
                key={s}
                type="button"
                aria-pressed={active}
                onClick={() => setStatusFilter(s)}
                className={`rounded-full border px-2.5 py-1 text-[11px] font-medium capitalize ${
                  active
                    ? "border-[var(--atlas-status-warn)]/45 bg-[var(--atlas-status-warn-soft)] text-[var(--atlas-status-warn)]"
                    : "border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] text-[var(--atlas-text-secondary)]"
                }`}
              >
                {s}
              </button>
            );
          })}
        </div>
        <button
          type="button"
          onClick={() => void loadApprovals()}
          className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] px-3 py-1 text-xs text-[var(--atlas-text-primary)]"
        >
          Refresh
        </button>
      </div>

      {notice && (
        <p
          role="status"
          className="rounded-xl border px-3 py-2 text-xs"
          style={{
            borderColor: "rgba(52, 211, 153, 0.4)",
            backgroundColor: "var(--atlas-status-ok-soft)",
            color: "var(--atlas-status-ok)",
          }}
        >
          {notice}
        </p>
      )}
      {error && (
        <p
          role="alert"
          className="rounded-xl border px-3 py-2 text-xs"
          style={{
            borderColor: "rgba(248, 113, 113, 0.4)",
            backgroundColor: "var(--atlas-status-danger-soft)",
            color: "var(--atlas-status-danger)",
          }}
        >
          {error}
        </p>
      )}

      <div className="grid gap-4 lg:grid-cols-12">
        <section
          aria-label="Approval queue"
          className="atlas-surface rounded-2xl p-3 lg:col-span-5 space-y-2"
        >
          {isLoading ? (
            <p className="p-4 text-xs text-[var(--atlas-text-muted)]">
              Loading approvals...
            </p>
          ) : approvals.length === 0 ? (
            <p className="p-4 text-xs text-[var(--atlas-text-muted)]">
              No {statusFilter === "all" ? "" : `${statusFilter} `}approvals in queue.
            </p>
          ) : (
            approvals.map((item) => {
              const active = item.id === selectedId;
              const toolLabel =
                typeof item.action_summary_json?.tool_name === "string"
                  ? item.action_summary_json.tool_name
                  : "Authorized action";
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSelectedId(item.id)}
                  className={`w-full rounded-xl border p-3 text-left transition-colors ${
                    active
                      ? "border-[var(--atlas-status-warn)]/45 bg-[var(--atlas-status-warn-soft)]"
                      : "border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] hover:border-[var(--atlas-border-strong)]"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-mono text-xs font-semibold text-[var(--atlas-text-primary)]">
                      {toolLabel}
                    </span>
                    <span className="shrink-0 rounded-full border border-[var(--atlas-border-strong)] px-2 py-0.5 font-mono text-[10px] uppercase text-[var(--atlas-text-secondary)]">
                      {item.risk_class}
                    </span>
                  </div>
                  <p className="atlas-tabular mt-1 font-mono text-[10px] text-[var(--atlas-text-muted)]">
                    {item.status} · expires {formatDesktopDate(item.expires_at)}
                  </p>
                </button>
              );
            })
          )}
        </section>

        <section
          aria-label="Approval details"
          className="atlas-surface rounded-2xl p-4 lg:col-span-7 space-y-4"
        >
          {!selected ? (
            <p className="text-xs text-[var(--atlas-text-muted)]">
              Select an approval request to inspect risk, action hash, and decide.
            </p>
          ) : (
            <>
              <div className="flex flex-wrap items-start justify-between gap-2 border-b border-[var(--atlas-border-subtle)] pb-3">
                <div>
                  <h3 className="text-sm font-semibold text-[var(--atlas-text-primary)]">
                    {typeof selected.action_summary_json?.tool_name === "string"
                      ? selected.action_summary_json.tool_name
                      : "Approval Request"}
                  </h3>
                  <p className="mt-0.5 font-mono text-[11px] text-[var(--atlas-text-muted)]">
                    Hash: {truncateHash(selected.action_hash, 12, 10)}{" "}
                    {isValidActionHash(selected.action_hash) ? "· SHA-256 verified format" : "· Invalid hash"}
                  </p>
                </div>
                <span className="rounded-full border border-[var(--atlas-status-warn)]/45 bg-[var(--atlas-status-warn-soft)] px-2.5 py-0.5 font-mono text-[10px] font-semibold uppercase text-[var(--atlas-status-warn)]">
                  {selected.status} · {selected.risk_class} risk
                </span>
              </div>

              <div className="grid gap-2 text-xs sm:grid-cols-2">
                <div className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] px-3 py-2">
                  <span className="text-[var(--atlas-text-muted)]">Requested</span>
                  <p className="atlas-tabular font-mono text-[var(--atlas-text-primary)]">
                    {formatDesktopDate(selected.requested_at)}
                  </p>
                </div>
                <div className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] px-3 py-2">
                  <span className="text-[var(--atlas-text-muted)]">Expires</span>
                  <p className="atlas-tabular font-mono text-[var(--atlas-text-primary)]">
                    {formatDesktopDate(selected.expires_at)}
                  </p>
                </div>
              </div>

              <details className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] px-3 py-2 text-xs">
                <summary className="cursor-pointer font-mono text-[11px] font-medium text-[var(--atlas-text-secondary)]">
                  Action Summary &amp; Full Hash (Collapsed by default)
                </summary>
                <p className="mt-2 break-all font-mono text-[10px] text-[var(--atlas-accent-primary)]">
                  expected_action_hash: {selected.action_hash}
                </p>
                <pre className="mt-2 max-h-48 overflow-auto rounded-lg border border-[var(--atlas-border-subtle)] p-2 font-mono text-[10px] text-[var(--atlas-text-secondary)]">
                  {JSON.stringify(selected.action_summary_json, null, 2)}
                </pre>
              </details>

              {selected.status === "pending" && (
                <div className="space-y-3 border-t border-[var(--atlas-border-subtle)] pt-3">
                  <input
                    type="text"
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="Optional decision rationale..."
                    aria-label="Decision rationale"
                    className="w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-2 text-xs text-[var(--atlas-text-primary)] placeholder:text-[var(--atlas-text-muted)]"
                  />

                  {confirmHighRisk && (
                    <p
                      role="alert"
                      className="rounded-xl border px-3 py-2 text-xs"
                      style={{
                        borderColor: "rgba(251, 146, 60, 0.45)",
                        backgroundColor: "var(--atlas-status-high-soft)",
                        color: "var(--atlas-status-high)",
                      }}
                    >
                      High/critical risk action: click &ldquo;Confirm Approve&rdquo; to authorize this exact SHA-256 action hash.
                    </p>
                  )}

                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={busy || !isValidActionHash(selected.action_hash)}
                      onClick={() => void handleDecision("approve")}
                      className="rounded-lg bg-[var(--atlas-status-ok)] px-3.5 py-1.5 text-xs font-semibold text-slate-950 disabled:opacity-50"
                    >
                      {confirmHighRisk ? "Confirm Approve" : "Approve"}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleDecision("reject")}
                      className="rounded-lg border px-3.5 py-1.5 text-xs font-semibold disabled:opacity-50"
                      style={{
                        borderColor: "rgba(248, 113, 113, 0.45)",
                        backgroundColor: "var(--atlas-status-danger-soft)",
                        color: "var(--atlas-status-danger)",
                      }}
                    >
                      Reject
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleDecision("cancel")}
                      className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] px-3.5 py-1.5 text-xs font-medium text-[var(--atlas-text-secondary)] disabled:opacity-50"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </section>
      </div>
    </div>
  );
}
