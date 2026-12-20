export type StatusTone =
  | "neutral"
  | "info"
  | "warning"
  | "success"
  | "danger"
  | "orange";

export interface StatusMeta {
  label: string;
  tone: StatusTone;
  /** True only for permanently terminal states (failed tasks remain retryable). */
  isPermanentlyTerminal: boolean;
}

export const TASK_STATUS_META: Record<string, StatusMeta> = {
  created: { label: "Created", tone: "neutral", isPermanentlyTerminal: false },
  understanding: {
    label: "Understanding",
    tone: "info",
    isPermanentlyTerminal: false,
  },
  planning: { label: "Planning", tone: "info", isPermanentlyTerminal: false },
  ready: { label: "Ready", tone: "info", isPermanentlyTerminal: false },
  running: { label: "Running", tone: "info", isPermanentlyTerminal: false },
  awaiting_approval: {
    label: "Awaiting Approval",
    tone: "warning",
    isPermanentlyTerminal: false,
  },
  replanning: {
    label: "Replanning",
    tone: "info",
    isPermanentlyTerminal: false,
  },
  verifying: { label: "Verifying", tone: "info", isPermanentlyTerminal: false },
  completed: {
    label: "Completed",
    tone: "success",
    isPermanentlyTerminal: true,
  },
  failed: {
    label: "Failed",
    tone: "danger",
    // M4 supports retrying/replanning failed tasks.
    isPermanentlyTerminal: false,
  },
  cancelled: {
    label: "Cancelled",
    tone: "neutral",
    isPermanentlyTerminal: true,
  },
  expired: { label: "Expired", tone: "neutral", isPermanentlyTerminal: true },
};

export const TASK_STEP_STATUS_META: Record<string, StatusMeta> = {
  pending: { label: "Pending", tone: "neutral", isPermanentlyTerminal: false },
  ready: { label: "Ready", tone: "info", isPermanentlyTerminal: false },
  awaiting_approval: {
    label: "Awaiting Approval",
    tone: "warning",
    isPermanentlyTerminal: false,
  },
  running: { label: "Running", tone: "info", isPermanentlyTerminal: false },
  completed: {
    label: "Completed",
    tone: "success",
    isPermanentlyTerminal: true,
  },
  failed: { label: "Failed", tone: "danger", isPermanentlyTerminal: false },
  skipped: { label: "Skipped", tone: "neutral", isPermanentlyTerminal: true },
  cancelled: {
    label: "Cancelled",
    tone: "neutral",
    isPermanentlyTerminal: true,
  },
};

export const EXECUTION_STATUS_META: Record<string, StatusMeta> = {
  created: { label: "Created", tone: "neutral", isPermanentlyTerminal: false },
  evaluating: {
    label: "Evaluating",
    tone: "info",
    isPermanentlyTerminal: false,
  },
  awaiting_approval: {
    label: "Awaiting Approval",
    tone: "warning",
    isPermanentlyTerminal: false,
  },
  queued: { label: "Queued", tone: "info", isPermanentlyTerminal: false },
  running: { label: "Running", tone: "info", isPermanentlyTerminal: false },
  completed: {
    label: "Completed",
    tone: "success",
    isPermanentlyTerminal: true,
  },
  failed: { label: "Failed", tone: "danger", isPermanentlyTerminal: false },
  denied: { label: "Denied", tone: "danger", isPermanentlyTerminal: true },
  cancelled: {
    label: "Cancelled",
    tone: "neutral",
    isPermanentlyTerminal: true,
  },
  timed_out: {
    label: "Timed Out",
    tone: "danger",
    isPermanentlyTerminal: false,
  },
  expired: { label: "Expired", tone: "neutral", isPermanentlyTerminal: false },
};

export const APPROVAL_STATUS_META: Record<string, StatusMeta> = {
  pending: { label: "Pending", tone: "warning", isPermanentlyTerminal: false },
  approved: {
    label: "Approved",
    tone: "success",
    isPermanentlyTerminal: true,
  },
  rejected: { label: "Rejected", tone: "danger", isPermanentlyTerminal: true },
  expired: { label: "Expired", tone: "neutral", isPermanentlyTerminal: true },
  cancelled: {
    label: "Cancelled",
    tone: "neutral",
    isPermanentlyTerminal: true,
  },
};

export const RISK_CLASS_META: Record<string, { label: string; tone: StatusTone }> = {
  low: { label: "Low", tone: "neutral" },
  medium: { label: "Medium", tone: "warning" },
  high: { label: "High", tone: "orange" },
  critical: { label: "Critical", tone: "danger" },
};

export const POLICY_DECISION_META: Record<
  string,
  { label: string; tone: StatusTone }
> = {
  allow: { label: "Allow", tone: "success" },
  require_approval: { label: "Require Approval", tone: "warning" },
  deny: { label: "Deny", tone: "danger" },
};

export function getStatusMeta(
  status: string,
  domain: "task" | "step" | "execution" | "approval" = "task",
): StatusMeta {
  const table =
    domain === "execution"
      ? EXECUTION_STATUS_META
      : domain === "approval"
        ? APPROVAL_STATUS_META
        : domain === "step"
          ? TASK_STEP_STATUS_META
          : TASK_STATUS_META;
  return (
    table[status] ?? {
      label: status.replace(/_/g, " "),
      tone: "neutral",
      isPermanentlyTerminal: false,
    }
  );
}

export function getRiskMeta(riskClass: string): {
  label: string;
  tone: StatusTone;
} {
  return (
    RISK_CLASS_META[riskClass] ?? {
      label: riskClass,
      tone: "neutral",
    }
  );
}

export function isHighOrCriticalRisk(riskClass: string): boolean {
  return riskClass === "high" || riskClass === "critical";
}

export const TONE_BADGE_CLASSES: Record<StatusTone, string> = {
  neutral: "border-slate-700 bg-slate-800/80 text-slate-300",
  info: "border-cyan-500/40 bg-cyan-500/10 text-cyan-300",
  warning: "border-amber-500/40 bg-amber-500/10 text-amber-300",
  orange: "border-orange-500/40 bg-orange-500/10 text-orange-300",
  success: "border-emerald-500/40 bg-emerald-500/10 text-emerald-300",
  danger: "border-rose-500/40 bg-rose-500/10 text-rose-300",
};
