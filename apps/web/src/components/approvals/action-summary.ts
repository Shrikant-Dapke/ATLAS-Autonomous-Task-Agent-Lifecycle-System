export interface ExtractedActionSummary {
  toolName: string;
  toolVersion: string | null;
  resolvedTarget: string | null;
  dataClassification: string | null;
  redactedInput: unknown;
}

function asNonEmptyString(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  return null;
}

/**
 * Safely extracts display fields from server-provided `approval.action_summary_json`.
 */
export function extractActionSummaryFields(
  summary: Record<string, unknown> | null | undefined,
): ExtractedActionSummary {
  const safe = summary && typeof summary === "object" ? summary : {};
  return {
    toolName: asNonEmptyString(safe.tool_name) ?? "Unknown tool",
    toolVersion: asNonEmptyString(safe.tool_version),
    resolvedTarget: asNonEmptyString(safe.resolved_target),
    dataClassification: asNonEmptyString(safe.data_classification),
    redactedInput: safe.redacted_input ?? null,
  };
}
