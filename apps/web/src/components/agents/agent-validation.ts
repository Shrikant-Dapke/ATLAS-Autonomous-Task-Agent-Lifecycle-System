import type {
  AgentItem,
  AgentVersionItem,
  CreateAgentVersionRequest,
} from "@atlas/shared-types";
import { hasPermission } from "@/lib/validation";

export const AGENT_SLUG_REGEX = /^[a-z0-9][a-z0-9_-]{1,63}$/;

export const DEFAULT_AGENT_EXECUTION_LIMITS: Record<string, number> = {
  max_steps: 10,
  max_timeout_seconds: 60,
  max_retries: 2,
};

export const DEFAULT_AGENT_OUTPUT_SCHEMA: Record<string, unknown> = {
  type: "object",
};

/**
 * Generates a backend-compatible slug suggestion from a human-readable agent name.
 */
export function slugifyAgentName(name: string): string {
  const cleaned = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .replace(/-+/g, "-")
    .replace(/[-_]+$/, "");
  return cleaned.slice(0, 64);
}

/**
 * True when the caller can create custom agents (`agents:manage:own`).
 */
export function canCreateAgent(
  permissions: readonly string[] | null | undefined,
): boolean {
  return hasPermission(permissions ?? undefined, "agents:manage:own");
}

/**
 * Enforces strict UI RBAC matching backend `AgentRegistryService`:
 * - Built-in agents require `agents:manage:system` (`SUPER_ADMIN`).
 * - Custom/dynamic agents require `agents:manage:own` AND matching `owner_id`.
 */
export function canManageAgent(
  agent: Pick<AgentItem, "agent_type" | "owner_id">,
  currentUserId: string | null | undefined,
  permissions: readonly string[] | null | undefined,
): boolean {
  if (agent.agent_type === "builtin") {
    return hasPermission(permissions ?? undefined, "agents:manage:system");
  }
  if (!currentUserId || agent.owner_id !== currentUserId) {
    return false;
  }
  return hasPermission(permissions ?? undefined, "agents:manage:own");
}

/**
 * Dynamic agents are strictly immutable after creation (`409 DYNAMIC_AGENT_IMMUTABLE`).
 */
export function canCreateAgentVersion(
  agent: Pick<AgentItem, "agent_type" | "owner_id">,
  currentUserId: string | null | undefined,
  permissions: readonly string[] | null | undefined,
): boolean {
  if (agent.agent_type === "dynamic") {
    return false;
  }
  return canManageAgent(agent, currentUserId, permissions);
}

export function validateAgentMetadataClient(input: {
  slug?: string;
  name: string;
  description: string;
  requireSlug?: boolean;
}): string[] {
  const errors: string[] = [];
  const name = input.name.trim();
  const description = input.description.trim();

  if (input.requireSlug) {
    const slug = (input.slug ?? "").trim();
    if (!AGENT_SLUG_REGEX.test(slug)) {
      errors.push(
        "Slug must be 2-64 characters, start with a lowercase letter or digit, and use only lowercase letters, digits, hyphens, or underscores.",
      );
    }
  }
  if (name.length < 2 || name.length > 120) {
    errors.push("Name must be between 2 and 120 characters.");
  }
  if (description.length < 4 || description.length > 1000) {
    errors.push("Description must be between 4 and 1000 characters.");
  }
  return errors;
}

export function validateAgentConfigClient(config: {
  instructions: string;
  capabilities: readonly string[];
  allowed_tools: readonly string[];
  model_policy: unknown;
  memory_policy: unknown;
  execution_limits: unknown;
  output_schema: unknown;
}): string[] {
  const errors: string[] = [];
  const instructions = config.instructions.trim();
  if (instructions.length < 5 || instructions.length > 8000) {
    errors.push("Instructions must be between 5 and 8,000 characters.");
  }

  const caps = config.capabilities.map((c) => c.trim()).filter(Boolean);
  if (caps.length < 1 || caps.length > 30) {
    errors.push("Declare between 1 and 30 capabilities.");
  }

  const tools = config.allowed_tools.map((t) => t.trim()).filter(Boolean);
  if (tools.length < 1 || tools.length > 25) {
    errors.push("Select between 1 and 25 allowed tools.");
  }

  if (!isPlainObject(config.model_policy)) {
    errors.push("Model policy must be a valid JSON object.");
  }
  if (!isPlainObject(config.memory_policy)) {
    errors.push("Memory policy must be a valid JSON object.");
  }
  if (!isPlainObject(config.execution_limits)) {
    errors.push("Execution limits must be a valid JSON object.");
  } else {
    const limits = config.execution_limits;
    if ("max_steps" in limits && limits.max_steps !== undefined) {
      const v = limits.max_steps;
      if (typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > 50) {
        errors.push("execution_limits.max_steps must be an integer between 1 and 50 (server policy may enforce a lower max).");
      }
    }
    if (
      "max_timeout_seconds" in limits &&
      limits.max_timeout_seconds !== undefined
    ) {
      const v = limits.max_timeout_seconds;
      if (typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > 600) {
        errors.push("execution_limits.max_timeout_seconds must be an integer between 1 and 600 (server policy may enforce a lower max).");
      }
    }
    if ("max_retries" in limits && limits.max_retries !== undefined) {
      const v = limits.max_retries;
      if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > 10) {
        errors.push("execution_limits.max_retries must be an integer between 0 and 10.");
      }
    }
  }

  if (
    !isPlainObject(config.output_schema) ||
    typeof config.output_schema.type !== "string" ||
    config.output_schema.type.trim().length === 0
  ) {
    errors.push(
      'Output schema must be a JSON object with a non-empty "type" property (e.g. {"type":"object"}).',
    );
  }

  return errors;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Recursively serializes JSON-compatible values with sorted object keys so
 * validation keys remain deterministic regardless of key insertion order.
 */
export function canonicalizeForKey(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeForKey(item)).join(",")}]`;
  }
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj).sort();
    return `{${keys
      .map((k) => `${JSON.stringify(k)}:${canonicalizeForKey(obj[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * Builds a deterministic key for an agent version configuration payload.
 * Any single edit changes this key and invalidates prior server validation.
 */
export function canonicalAgentConfigKey(
  payload: CreateAgentVersionRequest,
): string {
  const normalized = {
    instructions: payload.instructions.trim(),
    capabilities: payload.capabilities.map((c) => c.trim()).filter(Boolean),
    allowed_tools: Array.from(
      new Set(payload.allowed_tools.map((t) => t.trim()).filter(Boolean)),
    ),
    model_policy: payload.model_policy ?? {},
    memory_policy: payload.memory_policy ?? {},
    execution_limits: payload.execution_limits ?? {},
    output_schema: payload.output_schema ?? {},
  };
  return canonicalizeForKey(normalized);
}

export interface AgentVersionDiff {
  instructionsChanged: boolean;
  addedCapabilities: string[];
  removedCapabilities: string[];
  addedTools: string[];
  removedTools: string[];
  limitsChanged: boolean;
  modelPolicyChanged: boolean;
  memoryPolicyChanged: boolean;
  outputSchemaChanged: boolean;
  hashChanged: boolean;
}

export function diffAgentVersions(
  base: AgentVersionItem,
  target: AgentVersionItem,
): AgentVersionDiff {
  const baseCaps = new Set(base.capabilities);
  const targetCaps = new Set(target.capabilities);
  const baseTools = new Set(base.allowed_tools);
  const targetTools = new Set(target.allowed_tools);

  return {
    instructionsChanged: base.instructions !== target.instructions,
    addedCapabilities: target.capabilities.filter((c) => !baseCaps.has(c)),
    removedCapabilities: base.capabilities.filter((c) => !targetCaps.has(c)),
    addedTools: target.allowed_tools.filter((t) => !baseTools.has(t)),
    removedTools: base.allowed_tools.filter((t) => !targetTools.has(t)),
    limitsChanged:
      canonicalizeForKey(base.execution_limits) !==
      canonicalizeForKey(target.execution_limits),
    modelPolicyChanged:
      canonicalizeForKey(base.model_policy) !==
      canonicalizeForKey(target.model_policy),
    memoryPolicyChanged:
      canonicalizeForKey(base.memory_policy) !==
      canonicalizeForKey(target.memory_policy),
    outputSchemaChanged:
      canonicalizeForKey(base.output_schema) !==
      canonicalizeForKey(target.output_schema),
    hashChanged: base.definition_hash !== target.definition_hash,
  };
}

export function safeParseJsonObject(
  raw: string,
  fieldLabel: string,
): { value: Record<string, unknown> | null; error: string | null } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { value: {}, error: null };
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (!isPlainObject(parsed)) {
      return {
        value: null,
        error: `${fieldLabel} must be a JSON object (e.g. {}).`,
      };
    }
    return { value: parsed, error: null };
  } catch (err) {
    return {
      value: null,
      error: `${fieldLabel} contains invalid JSON: ${err instanceof Error ? err.message : "parse error"}`,
    };
  }
}

export function formatAgentLimitLabel(key: string): string {
  switch (key) {
    case "max_steps":
      return "Max Steps";
    case "max_timeout_seconds":
      return "Max Timeout";
    case "max_retries":
      return "Max Retries";
    default:
      return key.replace(/_/g, " ");
  }
}

export function formatAgentLimitValue(key: string, value: unknown): string {
  if (key === "max_timeout_seconds" && typeof value === "number") {
    return `${value}s`;
  }
  return String(value ?? "—");
}
