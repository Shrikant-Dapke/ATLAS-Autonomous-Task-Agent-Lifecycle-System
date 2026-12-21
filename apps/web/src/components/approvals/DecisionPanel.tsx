"use client";

import { useId, useRef, useState } from "react";
import type { ApprovalItem } from "@atlas/shared-types";
import { AtlasApiError } from "@/lib/api-client";
import { getAvailableApprovalActions } from "@/lib/task-actions";
import { ConfirmDialog, HashChip, RiskBadge, StatusBadge } from "@/components/ui";
import { extractActionSummaryFields } from "./action-summary";

type DecisionAction = "approve" | "reject" | "cancel";

interface DecisionFeedback {
  kind: "success" | "security" | "error";
  title: string;
  message: string;
  code?: string;
  requestId?: string;
}

export function DecisionPanel({
  approval,
  currentUserId,
  permissions,
  isLocallyExpired,
  onApprove,
  onReject,
  onCancel,
  onRefresh,
}: {
  approval: ApprovalItem;
  currentUserId: string | null | undefined;
  permissions: readonly string[] | null | undefined;
  isLocallyExpired: boolean;
  onApprove: (payload: {
    expected_action_hash: string;
    reason?: string;
  }) => Promise<ApprovalItem>;
  onReject: (payload: { reason?: string }) => Promise<ApprovalItem>;
  onCancel: (payload: { reason?: string }) => Promise<ApprovalItem>;
  onRefresh: () => Promise<unknown>;
}) {
  const reasonId = useId();
  const [reason, setReason] = useState("");
  const [activeAction, setActiveAction] = useState<DecisionAction | null>(null);
  const [confirmAction, setConfirmAction] = useState<DecisionAction | null>(null);
  const [feedback, setFeedback] = useState<DecisionFeedback | null>(null);
  const submittingRef = useRef(false);

  const hints = getAvailableApprovalActions(approval, currentUserId, permissions);
  const effectiveExpired = isLocallyExpired || hints.isOverduePending;
  const canApprove = hints.canApprove && !effectiveExpired;
  const canReject = hints.canReject && !effectiveExpired;
  const canOwnerCancel = hints.isOwner && hints.canCancel;
  const canAdminCancel = !hints.isOwner && hints.canCancel;
  const isSubmitting = activeAction !== null;
  const isHighRisk =
    approval.risk_class === "high" || approval.risk_class === "critical";

  const summary = extractActionSummaryFields(approval.action_summary_json);

  const submitDecision = async (action: DecisionAction) => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setActiveAction(action);
    setFeedback(null);

    const trimmedReason = reason.trim();
    const optionalReason = trimmedReason.length > 0 ? { reason: trimmedReason } : {};

    try {
      if (action === "approve") {
        await onApprove({
          expected_action_hash: approval.action_hash,
          ...optionalReason,
        });
      } else if (action === "reject") {
        await onReject(optionalReason);
      } else {
        await onCancel(optionalReason);
      }
      setConfirmAction(null);
      setReason("");
      const successMessage =
        action === "approve"
          ? "Action approved and verified against the displayed action hash."
          : action === "reject"
            ? "Action rejected. Execution will not proceed."
            : "Pending approval cancelled.";
      setFeedback({
        kind: "success",
        title: "Decision Recorded",
        message: successMessage,
      });
      await onRefresh();
    } catch (err) {
      setConfirmAction(null);
      if (err instanceof AtlasApiError) {
        const requestId =
          err.requestId && err.requestId !== "unknown" ? err.requestId : undefined;
        if (err.status === 409 && err.code === "APPROVAL_HASH_MISMATCH") {
          setFeedback({
            kind: "security",
            title: "Security Warning: Action Hash Mismatch",
            message:
              "The action payload changed or no longer matches the SHA-256 hash you reviewed. No authorization was granted; reloading the latest server state.",
            code: err.code,
            requestId,
          });
          void onRefresh();
        } else if (err.status === 409) {
          setFeedback({
            kind: "error",
            title: "Approval State Conflict",
            message: err.message,
            code: err.code,
            requestId,
          });
          void onRefresh();
        } else if (err.status === 403) {
          setFeedback({
            kind: "error",
            title: "Authorization Denied",
            message: err.message,
            code: err.code,
            requestId,
          });
        } else if (err.status >= 500) {
          setFeedback({
            kind: "error",
            title: "Server Error — State Refreshing",
            message: `${err.message} The decision may have been recorded server-side; refreshing authoritative state.`,
            code: err.code,
            requestId,
          });
          void onRefresh();
        } else {
          setFeedback({
            kind: "error",
            title: "Decision Failed",
            message: err.message,
            code: err.code,
            requestId,
          });
        }
      } else {
        setFeedback({
          kind: "error",
          title: "Decision Failed",
          message:
            err instanceof Error
              ? err.message
              : "An unexpected error occurred while submitting your decision.",
        });
      }
    } finally {
      submittingRef.current = false;
      setActiveAction(null);
    }
  };

  const handleApproveClick = () => {
    if (!canApprove || isSubmitting) return;
    if (isHighRisk) {
      setConfirmAction("approve");
      return;
    }
    void submitDecision("approve");
  };

  const renderFeedback = () => {
    if (!feedback) return null;
    if (feedback.kind === "success") {
      return (
        <div
          role="status"
          aria-live="polite"
          className="rounded-xl border border-emerald-700/70 bg-emerald-950/30 p-4 text-xs text-emerald-100 space-y-1"
        >
          <p className="font-semibold text-emerald-200">{feedback.title}</p>
          <p>{feedback.message}</p>
        </div>
      );
    }
    if (feedback.kind === "security") {
      return (
        <div
          role="alert"
          className="rounded-xl border-2 border-rose-500/80 bg-rose-950/50 p-4 text-xs text-rose-100 space-y-1.5"
        >
          <p className="text-sm font-semibold text-rose-200">{feedback.title}</p>
          <p>{feedback.message}</p>
          {(feedback.code || feedback.requestId) && (
            <p className="font-mono text-[11px] text-rose-300">
              {feedback.code ? `Code: ${feedback.code}` : ""}
              {feedback.code && feedback.requestId ? " · " : ""}
              {feedback.requestId ? `Request ID: ${feedback.requestId}` : ""}
            </p>
          )}
        </div>
      );
    }
    return (
      <div
        role="alert"
        className="rounded-xl border border-rose-800/70 bg-rose-950/30 p-4 text-xs text-rose-100 space-y-1"
      >
        <p className="font-semibold text-rose-200">{feedback.title}</p>
        <p>{feedback.message}</p>
        {(feedback.code || feedback.requestId) && (
          <p className="font-mono text-[11px] text-rose-300">
            {feedback.code ? `Code: ${feedback.code}` : ""}
            {feedback.code && feedback.requestId ? " · " : ""}
            {feedback.requestId ? `Request ID: ${feedback.requestId}` : ""}
          </p>
        )}
      </div>
    );
  };

  return (
    <section
      aria-label="Approval Decision"
      className="rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-5 sm:p-6 space-y-4 shadow-[0_12px_32px_rgba(0,0,0,0.22)]"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--atlas-border-subtle)] pb-3">
        <div>
          <h2 className="text-base font-semibold text-[var(--atlas-text-primary)]">
            Decision Controls
          </h2>
          <p className="mt-0.5 text-[11px] text-[var(--atlas-text-muted)]">
            Cryptographically hash-bound human authorization
          </p>
        </div>
        <StatusBadge
          status={approval.status}
          domain="approval"
          labelOverride={
            approval.status === "pending" && effectiveExpired
              ? "Expired (awaiting sweep)"
              : undefined
          }
        />
      </div>

      {renderFeedback()}

      {/* Foreign-resource read-only view (D4) */}
      {!hints.isOwner && (
        <div className="space-y-4">
          <div className="rounded-xl border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-elevated)]/70 p-4 text-xs text-[var(--atlas-text-secondary)]">
            <p className="font-medium text-[var(--atlas-text-primary)]">Read-only view</p>
            <p className="mt-1">
              This approval belongs to another user. Only the execution owner may
              approve or reject it.
            </p>
          </div>

          {canAdminCancel && (
            <div className="rounded-xl border border-amber-700/60 bg-amber-950/20 p-4 space-y-3">
              <div>
                <h3 className="text-sm font-semibold text-amber-200">
                  Administrative Cancellation (SUPER_ADMIN)
                </h3>
                <p className="mt-1 text-xs text-amber-100/80">
                  Administrators may cancel pending approvals to prevent execution,
                  but cannot approve or reject actions on behalf of the owner.
                </p>
              </div>
              <div className="space-y-1.5">
                <label
                  htmlFor={reasonId}
                  className="block text-xs font-medium text-slate-300"
                >
                  Cancellation reason (optional)
                </label>
                <textarea
                  id={reasonId}
                  rows={2}
                  maxLength={500}
                  disabled={isSubmitting}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="Document why this pending approval is being cancelled..."
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none disabled:opacity-50"
                />
              </div>
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => setConfirmAction("cancel")}
                className="rounded-lg border border-amber-500/60 bg-amber-600/90 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-500 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {activeAction === "cancel"
                  ? "Cancelling..."
                  : "Cancel Pending Approval"}
              </button>
            </div>
          )}
        </div>
      )}

      {/* Owner view for non-pending terminal states */}
      {hints.isOwner && approval.status !== "pending" && (
        <div className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/60 p-4 text-xs text-[var(--atlas-text-secondary)]">
          This approval request is{" "}
          <strong className="text-[var(--atlas-text-primary)]">{approval.status}</strong> and no
          further decisions can be submitted.
        </div>
      )}

      {/* Owner view for overdue pending approval awaiting sweep */}
      {hints.isOwner && approval.status === "pending" && effectiveExpired && (
        <div className="rounded-xl border border-rose-800/70 bg-rose-950/25 p-4 space-y-3 text-xs text-rose-100">
          <p>
            This approval has expired and is awaiting server sweep. Approve and
            reject controls are disabled.
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void onRefresh()}
              className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
            >
              Refresh Status
            </button>
            {canOwnerCancel && (
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => setConfirmAction("cancel")}
                className="rounded-lg border border-[var(--atlas-status-warn)]/50 bg-[var(--atlas-status-warn-soft)] px-3 py-1.5 text-xs font-medium text-[var(--atlas-status-warn)] transition-colors hover:brightness-110 disabled:opacity-50"
              >
                Cancel Request
              </button>
            )}
          </div>
        </div>
      )}

      {/* Owner active pending decision controls */}
      {hints.isOwner && approval.status === "pending" && !effectiveExpired && (
        <div className="space-y-4">
          <div className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/70 p-3.5 text-xs space-y-2">
            <p className="text-[var(--atlas-text-secondary)]">
              Approving submits this exact server-verified SHA-256 hash:
            </p>
            <HashChip hash={approval.action_hash} label="Expected Hash" />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor={reasonId}
              className="block text-xs font-medium text-[var(--atlas-text-secondary)]"
            >
              Decision reason (optional)
            </label>
            <textarea
              id={reasonId}
              rows={3}
              maxLength={500}
              disabled={isSubmitting}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Optional note recorded in the approval audit log..."
              className="w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-2 text-xs text-[var(--atlas-text-primary)] placeholder:text-[var(--atlas-text-muted)] focus:border-[var(--atlas-accent-primary)] focus:outline-none disabled:opacity-50"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              disabled={!canApprove || isSubmitting}
              onClick={handleApproveClick}
              className="rounded-lg border border-emerald-500/60 bg-emerald-500 px-4 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {activeAction === "approve" ? "Approving..." : "Approve Action"}
            </button>
            <button
              type="button"
              disabled={!canReject || isSubmitting}
              onClick={() => setConfirmAction("reject")}
              className="rounded-lg border border-rose-500/60 bg-rose-600/90 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-rose-500 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {activeAction === "reject" ? "Rejecting..." : "Reject Action"}
            </button>
            {canOwnerCancel && (
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => setConfirmAction("cancel")}
                className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-elevated)] px-4 py-2 text-xs font-medium text-[var(--atlas-text-primary)] transition-colors hover:border-[var(--atlas-text-muted)] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {activeAction === "cancel" ? "Cancelling..." : "Cancel Request"}
              </button>
            )}
          </div>
          {!hints.canApprove && (
            <p className="text-[11px] text-amber-300">
              Your account lacks the <code className="font-mono">approvals:decide:own</code>{" "}
              permission required to submit a decision.
            </p>
          )}
        </div>
      )}

      {/* High/Critical Approve Confirmation Dialog */}
      <ConfirmDialog
        open={confirmAction === "approve"}
        title="Confirm High-Risk Approval"
        description="Verify the tool, execution target, data classification, risk level, and SHA-256 action hash before authorizing."
        confirmLabel="Confirm Approval"
        tone={approval.risk_class === "critical" ? "danger" : "warning"}
        isSubmitting={activeAction === "approve"}
        onCancel={() => {
          if (!isSubmitting) setConfirmAction(null);
        }}
        onConfirm={() => void submitDecision("approve")}
      >
        <dl className="grid grid-cols-1 gap-2 rounded-lg border border-slate-800 bg-slate-950/70 p-3 text-xs sm:grid-cols-2">
          <div>
            <dt className="text-slate-400">Tool</dt>
            <dd className="font-mono text-slate-100">
              {summary.toolName}
              {summary.toolVersion ? ` v${summary.toolVersion}` : ""}
            </dd>
          </div>
          <div>
            <dt className="text-slate-400">Risk Class</dt>
            <dd className="mt-0.5">
              <RiskBadge riskClass={approval.risk_class} />
            </dd>
          </div>
          <div>
            <dt className="text-slate-400">Resolved Target</dt>
            <dd className="font-mono text-slate-100">
              {summary.resolvedTarget ?? "—"}
            </dd>
          </div>
          <div>
            <dt className="text-slate-400">Data Classification</dt>
            <dd className="text-slate-100">{summary.dataClassification ?? "—"}</dd>
          </div>
          <div className="sm:col-span-2">
            <dt className="text-slate-400">Action Hash</dt>
            <dd className="mt-0.5 font-mono text-[11px] text-cyan-200 break-all">
              {approval.action_hash}
            </dd>
          </div>
        </dl>
      </ConfirmDialog>

      {/* Reject Confirmation Dialog */}
      <ConfirmDialog
        open={confirmAction === "reject"}
        title="Reject Approval Request"
        description="Rejecting prevents this action from executing and records your decision in the audit log."
        confirmLabel="Confirm Rejection"
        tone="danger"
        isSubmitting={activeAction === "reject"}
        onCancel={() => {
          if (!isSubmitting) setConfirmAction(null);
        }}
        onConfirm={() => void submitDecision("reject")}
      />

      {/* Cancel Confirmation Dialog (owner or SUPER_ADMIN) */}
      <ConfirmDialog
        open={confirmAction === "cancel"}
        title={
          canAdminCancel
            ? "Administratively Cancel Pending Approval"
            : "Cancel Approval Request"
        }
        description={
          canAdminCancel
            ? "This will cancel the user's pending approval request and stop execution. Administrators cannot approve or reject on behalf of the owner."
            : "Cancelling withdraws this pending approval request and marks the execution cancelled."
        }
        confirmLabel="Confirm Cancellation"
        tone="warning"
        isSubmitting={activeAction === "cancel"}
        onCancel={() => {
          if (!isSubmitting) setConfirmAction(null);
        }}
        onConfirm={() => void submitDecision("cancel")}
      />
    </section>
  );
}
