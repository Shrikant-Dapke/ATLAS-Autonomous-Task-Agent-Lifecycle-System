import type { ReadyResponse } from "@atlas/shared-types";

export function isValidReadyResponse(value: unknown): value is ReadyResponse {
  if (!value || typeof value !== "object") {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  if (
    typeof candidate.status !== "string" ||
    !candidate.components ||
    typeof candidate.components !== "object"
  ) {
    return false;
  }
  const components = candidate.components as Record<string, unknown>;
  const db = components.database as Record<string, unknown> | undefined;
  const redis = components.redis as Record<string, unknown> | undefined;
  return Boolean(
    db &&
      typeof db === "object" &&
      typeof db.status === "string" &&
      redis &&
      typeof redis === "object" &&
      typeof redis.status === "string",
  );
}
