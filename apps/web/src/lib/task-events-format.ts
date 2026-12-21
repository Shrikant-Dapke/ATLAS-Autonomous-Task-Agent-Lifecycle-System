import type { TaskEventItem } from "@atlas/shared-types";
import type { StatusTone } from "./status-maps";

export interface FormattedTaskEvent {
  label: string;
  tone: StatusTone;
  summary: string | null;
}

function safePayloadString(
  payload: Record<string, unknown> | null | undefined,
  key: string,
): string | null {
  if (!payload || typeof payload !== "object") return null;
  const val = payload[key];
  return typeof val === "string" && val.trim().length > 0 ? val.trim() : null;
}

function safePayloadNumber(
  payload: Record<string, unknown> | null | undefined,
  key: string,
): number | null {
  if (!payload || typeof payload !== "object") return null;
  const val = payload[key];
  return typeof val === "number" && Number.isFinite(val) ? val : null;
}

/**
 * Translates backend lifecycle event codes into concise human-readable narrative labels.
 * Only reads safe structural metadata keys (`step_key`, `tool_name`, `revision`, `attempt`,
 * `status`, `step_count`) — never renders raw untrusted outputs or error blobs outside JsonTextViewer.
 */
export function formatTaskEvent(event: TaskEventItem): FormattedTaskEvent {
  const payload = event.payload;
  const stepKey = safePayloadString(payload, "step_key");
  const toolName = safePayloadString(payload, "tool_name");
  const revision = safePayloadNumber(payload, "revision");
  const stepCount = safePayloadNumber(payload, "step_count");
  const attempt = safePayloadNumber(payload, "attempt");

  switch (event.event_type) {
    case "task.created":
      return {
        label: "Mission Created",
        tone: "neutral",
        summary: "Objective registered and ready for planning.",
      };
    case "intent.extracted":
      return {
        label: "Intent Extracted",
        tone: "info",
        summary: "ATLAS parsed goal capabilities and recommended routing.",
      };
    case "plan.validated":
      return {
        label: revision !== null ? `Plan v${revision} Validated` : "Plan Validated",
        tone: "success",
        summary:
          stepCount !== null
            ? `DAG validated with ${stepCount} ${stepCount === 1 ? "step" : "steps"}.`
            : "Execution DAG passed deterministic policy and schema checks.",
      };
    case "plan.rejected":
      return {
        label: revision !== null ? `Plan v${revision} Rejected` : "Plan Rejected",
        tone: "danger",
        summary: "Validation identified issues preventing execution.",
      };
    case "step.dispatched":
      return {
        label: stepKey ? `Step Dispatched (${stepKey})` : "Step Dispatched",
        tone: "info",
        summary: [
          toolName ? `Tool: ${toolName}` : null,
          attempt !== null ? `Attempt ${attempt}` : null,
        ]
          .filter(Boolean)
          .join(" · ") || "Dispatched to execution runtime.",
      };
    case "step.awaiting_approval":
      return {
        label: stepKey ? `Approval Required (${stepKey})` : "Approval Required",
        tone: "warning",
        summary: toolName
          ? `Paused for human review before running ${toolName}.`
          : "Paused awaiting human approval decision.",
      };
    case "step.resumed":
      return {
        label: stepKey ? `Step Resumed (${stepKey})` : "Step Resumed",
        tone: "info",
        summary: "Execution resumed after approval decision.",
      };
    case "step.completed":
      return {
        label: stepKey ? `Step Completed (${stepKey})` : "Step Completed",
        tone: "success",
        summary: toolName ? `Completed ${toolName}.` : "Step finished successfully.",
      };
    case "step.failed":
      return {
        label: stepKey ? `Step Failed (${stepKey})` : "Step Failed",
        tone: "danger",
        summary: toolName
          ? `${toolName} failed. Dependent steps are blocked.`
          : "Step encountered an error.",
      };
    case "task.verifying":
      return {
        label: "Verifying Mission",
        tone: "info",
        summary: "Checking completed steps against verification criteria.",
      };
    case "task.completed":
      return {
        label: "Mission Completed",
        tone: "success",
        summary: "All required mission steps completed.",
      };
    case "task.failed":
      return {
        label: "Mission Failed",
        tone: "danger",
        summary: "Mission halted due to one or more step failures.",
      };
    case "task.replanning":
      return {
        label: "Replanning Mission",
        tone: "warning",
        summary: revision !== null ? `Generating plan revision v${revision}.` : "Generating a new plan revision.",
      };
    case "task.retried":
      return {
        label: "Mission Retried",
        tone: "info",
        summary: "Retry requested for eligible failed steps.",
      };
    case "task.cancelled":
      return {
        label: "Mission Cancelled",
        tone: "neutral",
        summary: "Execution stopped and pending work cancelled.",
      };
    case "task.expired":
      return {
        label: "Mission Expired",
        tone: "neutral",
        summary: "Mission reached expiration before completion.",
      };
    default: {
      const readable = event.event_type
        .replace(/[._]+/g, " ")
        .replace(/\b\w/g, (ch) => ch.toUpperCase());
      return {
        label: readable,
        tone: "neutral",
        summary: stepKey ? `Step: ${stepKey}` : null,
      };
    }
  }
}
