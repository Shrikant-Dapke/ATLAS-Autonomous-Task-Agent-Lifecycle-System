import type { StatusTone } from "@/lib/status-maps";

export interface PolicyReasonDescription {
  code: string;
  label: string;
  description: string;
  tone: StatusTone;
}

export interface RiskClassDescription {
  title: string;
  summary: string;
  guidance: string;
  tone: StatusTone;
}

const KNOWN_REASON_DESCRIPTIONS: Record<
  string,
  Omit<PolicyReasonDescription, "code">
> = {
  // Base risk classifications (risk.py)
  BASE_RISK_LOW: {
    label: "Low Baseline Risk",
    description:
      "The requested tool has a low default impact profile with limited side effects.",
    tone: "neutral",
  },
  BASE_RISK_MEDIUM: {
    label: "Medium Baseline Risk",
    description:
      "The requested tool can alter state or execute code inside bounded environments.",
    tone: "warning",
  },
  BASE_RISK_HIGH: {
    label: "High Baseline Risk",
    description:
      "The requested tool carries elevated impact such as shell execution or destructive writes.",
    tone: "orange",
  },
  BASE_RISK_CRITICAL: {
    label: "Critical Baseline Risk",
    description:
      "The requested tool has critical impact and is blocked from autonomous execution.",
    tone: "danger",
  },

  // Dynamic risk escalations (risk.py)
  FS_WRITE_OVERWRITE: {
    label: "File Overwrite Escalation",
    description:
      "Writing with overwrite mode can replace existing data and escalated risk to High.",
    tone: "orange",
  },
  DESTRUCTIVE_COMMAND_PATTERN: {
    label: "Destructive Command Detected",
    description:
      "Command text matched a destructive system pattern (e.g., recursive force delete or disk format).",
    tone: "danger",
  },
  ELEVATED_SCRIPT_RISK: {
    label: "Elevated Script Risk",
    description:
      "Script exceeded size limits or referenced sensitive modules such as subprocess, ctypes, or /proc/.",
    tone: "orange",
  },
  CONFIDENTIAL_REMOTE_EGRESS: {
    label: "Confidential Remote Egress",
    description:
      "Confidential data routed to a remote target escalated risk to High.",
    tone: "orange",
  },

  // Autonomy x Risk matrix outcomes (engine.py)
  CRITICAL_RISK_DENIED_BY_DEFAULT: {
    label: "Critical Risk Denied",
    description:
      "Deterministic policy denies critical-risk actions automatically by default.",
    tone: "danger",
  },
  PROHIBITED_AUTONOMOUS_TOOL: {
    label: "Prohibited Autonomous Tool",
    description:
      "This tool is explicitly prohibited from running without human approval.",
    tone: "orange",
  },
  SUPERVISED_APPROVAL_REQUIRED: {
    label: "Supervised Mode Gate",
    description:
      "Supervised autonomy requires explicit human authorization for every tool action.",
    tone: "warning",
  },
  ASSISTED_LOW_RISK_ALLOW: {
    label: "Assisted Low-Risk Allow",
    description:
      "Assisted autonomy permitted this low-risk action without pausing for approval.",
    tone: "success",
  },
  ASSISTED_APPROVAL_REQUIRED: {
    label: "Assisted Mode Gate",
    description:
      "Assisted autonomy pauses for approval on medium-risk, high-risk, or restricted tools.",
    tone: "warning",
  },
  AUTONOMOUS_POLICY_ALLOW: {
    label: "Autonomous Policy Allow",
    description:
      "Autonomous mode permitted this low- or medium-risk action within policy guardrails.",
    tone: "success",
  },
  HIGH_RISK_APPROVAL_REQUIRED: {
    label: "High-Risk Approval Gate",
    description:
      "Even in autonomous mode, high-risk actions always require explicit human authorization.",
    tone: "orange",
  },
  UNKNOWN_AUTONOMY_LEVEL: {
    label: "Unknown Autonomy Mode",
    description:
      "The requested autonomy mode is unrecognized and was denied fail-closed.",
    tone: "danger",
  },

  // Fail-closed guardrails (engine.py steps 1-5)
  TOOL_DISABLED: {
    label: "Tool Disabled",
    description: "The requested tool is currently disabled by platform policy.",
    tone: "danger",
  },
  INSUFFICIENT_PERMISSIONS: {
    label: "Missing Permissions",
    description:
      "The requesting account lacks one or more RBAC permissions required by this tool.",
    tone: "danger",
  },
  TARGET_NOT_ALLOWED: {
    label: "Target Not Allowed",
    description:
      "The resolved execution target is not permitted for this tool definition.",
    tone: "danger",
  },
  LOCAL_PRIVATE_DATA_CANNOT_LEAVE_DEVICE: {
    label: "Local-Private Egress Blocked",
    description:
      "Data classified as local_private cannot leave the user's local desktop device.",
    tone: "danger",
  },
  DEVICE_OWNERSHIP_INVALID: {
    label: "Device Ownership Invalid",
    description:
      "The target local device could not be verified as owned by this user.",
    tone: "danger",
  },
  DEVICE_REVOKED: {
    label: "Device Revoked",
    description: "The target local device has been revoked and cannot execute tools.",
    tone: "danger",
  },
  WORKSPACE_ACCESS_DENIED: {
    label: "Workspace Access Denied",
    description:
      "The target workspace is inactive, missing, or not owned by this user on the selected device.",
    tone: "danger",
  },
  WORKSPACE_READ_ONLY: {
    label: "Workspace Is Read-Only",
    description:
      "File write actions require a workspace configured with read_write access.",
    tone: "danger",
  },
  TIMEOUT_BUDGET_EXCEEDED: {
    label: "Timeout Budget Exceeded",
    description:
      "Requested execution timeout exceeded the allowed tool or platform maximum.",
    tone: "danger",
  },
  CONCURRENCY_LIMIT_EXCEEDED: {
    label: "Concurrency Limit Reached",
    description:
      "The maximum number of simultaneous active executions for this account was reached.",
    tone: "danger",
  },
  HOURLY_BUDGET_EXCEEDED: {
    label: "Hourly Rate Limit Reached",
    description:
      "The account reached its hourly tool execution budget and must wait before running more actions.",
    tone: "danger",
  },
};

const RISK_DESCRIPTIONS: Record<string, RiskClassDescription> = {
  low: {
    title: "Low Risk",
    summary: "Read-only or minimal side effects within an isolated boundary.",
    guidance: "Verify target and data classification before authorizing.",
    tone: "neutral",
  },
  medium: {
    title: "Medium Risk",
    summary:
      "May execute bounded code or modify scoped state inside the selected target.",
    guidance: "Confirm the action target and inspect redacted input if unsure.",
    tone: "warning",
  },
  high: {
    title: "High Risk",
    summary:
      "Elevated operational impact such as shell commands, overwrites, or confidential remote egress.",
    guidance:
      "Confirmation dialog required. Carefully verify the SHA-256 action hash, target, and inputs.",
    tone: "orange",
  },
  critical: {
    title: "Critical Risk",
    summary:
      "Potentially destructive or irreversible system action. Blocked from autonomous execution.",
    guidance:
      "Only authorize if strictly intended and confirmed safe. Reject or cancel if unexpected.",
    tone: "danger",
  },
};

function humanizeCode(code: string): string {
  const words = code
    .trim()
    .toLowerCase()
    .split(/[_-]+/)
    .filter(Boolean);
  if (!words.length) return code;
  return words
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

/**
 * Returns a plain-English explanation for a backend policy reason code
 * while keeping the exact raw machine code attached for auditability.
 */
export function describePolicyReasonCode(
  code: string,
): PolicyReasonDescription {
  const normalized = code.trim().toUpperCase();
  const known = KNOWN_REASON_DESCRIPTIONS[normalized];
  if (known) {
    return {
      code,
      ...known,
    };
  }
  return {
    code,
    label: humanizeCode(code),
    description: "Policy engine rule recorded for this execution decision.",
    tone: normalized.includes("DENY") || normalized.includes("BLOCK")
      ? "danger"
      : normalized.includes("APPROVAL") || normalized.includes("CONFIRM")
        ? "warning"
        : normalized.includes("ALLOW")
          ? "success"
          : "neutral",
  };
}

/**
 * Returns a human-readable risk rationale and guidance for an approval or execution risk class.
 */
export function describeRiskClass(riskClass: string): RiskClassDescription {
  const normalized = riskClass.trim().toLowerCase();
  return (
    RISK_DESCRIPTIONS[normalized] ?? {
      title: `${humanizeCode(riskClass || "unknown")} Risk`,
      summary: "Risk classification reported by the deterministic policy engine.",
      guidance: "Inspect action target, inputs, and policy reasons before acting.",
      tone: "neutral",
    }
  );
}
