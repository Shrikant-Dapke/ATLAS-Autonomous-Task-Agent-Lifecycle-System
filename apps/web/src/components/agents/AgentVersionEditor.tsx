"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import type {
  AgentItem,
  AgentValidationResponse,
  AgentVersionItem,
  CreateAgentVersionRequest,
  ToolDefinitionItem,
} from "@atlas/shared-types";
import { AtlasApiError } from "@/lib/api-client";
import { TONE_BADGE_CLASSES } from "@/lib/status-maps";
import { ConfirmDialog, HashChip, RiskBadge } from "@/components/ui";
import {
  canonicalAgentConfigKey,
  DEFAULT_AGENT_EXECUTION_LIMITS,
  DEFAULT_AGENT_OUTPUT_SCHEMA,
  safeParseJsonObject,
  validateAgentConfigClient,
} from "./agent-validation";

interface ValidatedRecord {
  key: string;
  payload: CreateAgentVersionRequest;
  response: AgentValidationResponse;
}

export function AgentVersionEditor({
  agent,
  seedVersion,
  seedSourceLabel,
  tools,
  onValidate,
  onPublish,
  onDirtyChange,
}: {
  agent: AgentItem;
  seedVersion: AgentVersionItem | null;
  seedSourceLabel?: string | null;
  tools: readonly ToolDefinitionItem[];
  onValidate: (
    payload: CreateAgentVersionRequest,
  ) => Promise<AgentValidationResponse>;
  onPublish: (payload: CreateAgentVersionRequest) => Promise<AgentVersionItem>;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const instructionsId = useId();
  const capInputId = useId();
  const manualToolId = useId();
  const maxStepsId = useId();
  const maxTimeoutId = useId();
  const maxRetriesId = useId();
  const modelPolicyId = useId();
  const memoryPolicyId = useId();
  const outputSchemaId = useId();

  const maxExistingVersion = agent.versions.reduce(
    (max, v) => (v.version > max ? v.version : max),
    agent.latest_version?.version ?? 0,
  );
  const nextVersionNumber = maxExistingVersion + 1;

  const [instructions, setInstructions] = useState(
    seedVersion?.instructions ?? "",
  );
  const [capInput, setCapInput] = useState("");
  const [capabilities, setCapabilities] = useState<string[]>(
    seedVersion ? [...seedVersion.capabilities] : [],
  );
  const [selectedTools, setSelectedTools] = useState<string[]>(
    seedVersion ? [...seedVersion.allowed_tools] : [],
  );
  const [toolSearch, setToolSearch] = useState("");
  const [manualTool, setManualTool] = useState("");

  const [maxSteps, setMaxSteps] = useState(
    String(
      seedVersion?.execution_limits?.max_steps ??
        DEFAULT_AGENT_EXECUTION_LIMITS.max_steps,
    ),
  );
  const [maxTimeout, setMaxTimeout] = useState(
    String(
      seedVersion?.execution_limits?.max_timeout_seconds ??
        DEFAULT_AGENT_EXECUTION_LIMITS.max_timeout_seconds,
    ),
  );
  const [maxRetries, setMaxRetries] = useState(
    String(
      seedVersion?.execution_limits?.max_retries ??
        DEFAULT_AGENT_EXECUTION_LIMITS.max_retries,
    ),
  );
  const [modelPolicyRaw, setModelPolicyRaw] = useState(
    JSON.stringify(seedVersion?.model_policy ?? {}, null, 2),
  );
  const [memoryPolicyRaw, setMemoryPolicyRaw] = useState(
    JSON.stringify(seedVersion?.memory_policy ?? {}, null, 2),
  );
  const [outputSchemaRaw, setOutputSchemaRaw] = useState(
    JSON.stringify(
      seedVersion?.output_schema ?? DEFAULT_AGENT_OUTPUT_SCHEMA,
      null,
      2,
    ),
  );

  // Strict Validation Integrity state: publishing ONLY submits the exact validated payload.
  const [validatedRecord, setValidatedRecord] =
    useState<ValidatedRecord | null>(null);
  const [validationErrors, setValidationErrors] = useState<string[]>([]);
  const [publishError, setPublishError] = useState<string | null>(null);
  const [isValidating, setIsValidating] = useState(false);
  const [isPublishing, setIsPublishing] = useState(false);
  const [showPublishConfirm, setShowPublishConfirm] = useState(false);

  const validatingRef = useRef(false);
  const publishingRef = useRef(false);

  // Re-seed editor when user explicitly clones a historical version or switches agents.
  useEffect(() => {
    setInstructions(seedVersion?.instructions ?? "");
    setCapabilities(seedVersion ? [...seedVersion.capabilities] : []);
    setSelectedTools(seedVersion ? [...seedVersion.allowed_tools] : []);
    setMaxSteps(
      String(
        seedVersion?.execution_limits?.max_steps ??
          DEFAULT_AGENT_EXECUTION_LIMITS.max_steps,
      ),
    );
    setMaxTimeout(
      String(
        seedVersion?.execution_limits?.max_timeout_seconds ??
          DEFAULT_AGENT_EXECUTION_LIMITS.max_timeout_seconds,
      ),
    );
    setMaxRetries(
      String(
        seedVersion?.execution_limits?.max_retries ??
          DEFAULT_AGENT_EXECUTION_LIMITS.max_retries,
      ),
    );
    setModelPolicyRaw(
      JSON.stringify(seedVersion?.model_policy ?? {}, null, 2),
    );
    setMemoryPolicyRaw(
      JSON.stringify(seedVersion?.memory_policy ?? {}, null, 2),
    );
    setOutputSchemaRaw(
      JSON.stringify(
        seedVersion?.output_schema ?? DEFAULT_AGENT_OUTPUT_SCHEMA,
        null,
        2,
      ),
    );
    setValidatedRecord(null);
    setValidationErrors([]);
    setPublishError(null);
  }, [agent.id, seedVersion]);

  const buildPayloadResult = useMemo(() => {
    const modelParsed = safeParseJsonObject(modelPolicyRaw, "Model policy");
    const memoryParsed = safeParseJsonObject(memoryPolicyRaw, "Memory policy");
    const schemaParsed = safeParseJsonObject(outputSchemaRaw, "Output schema");
    const parseErrors = [
      modelParsed.error,
      memoryParsed.error,
      schemaParsed.error,
    ].filter((x): x is string => Boolean(x));

    const executionLimits: Record<string, unknown> = {
      max_steps: Number.parseInt(maxSteps, 10),
      max_timeout_seconds: Number.parseInt(maxTimeout, 10),
      max_retries: Number.parseInt(maxRetries, 10),
    };

    const payload: CreateAgentVersionRequest = {
      instructions: instructions.trim(),
      capabilities: capabilities.map((c) => c.trim()).filter(Boolean),
      allowed_tools: Array.from(
        new Set(selectedTools.map((t) => t.trim()).filter(Boolean)),
      ),
      model_policy: modelParsed.value ?? {},
      memory_policy: memoryParsed.value ?? {},
      execution_limits: executionLimits,
      output_schema: schemaParsed.value ?? DEFAULT_AGENT_OUTPUT_SCHEMA,
    };

    return {
      payload,
      parseErrors,
      key: parseErrors.length === 0 ? canonicalAgentConfigKey(payload) : null,
    };
  }, [
    instructions,
    capabilities,
    selectedTools,
    maxSteps,
    maxTimeout,
    maxRetries,
    modelPolicyRaw,
    memoryPolicyRaw,
    outputSchemaRaw,
  ]);

  const baselineKey = useMemo(() => {
    const baseline = agent.latest_version;
    if (!baseline) return null;
    return canonicalAgentConfigKey({
      instructions: baseline.instructions,
      capabilities: baseline.capabilities,
      allowed_tools: baseline.allowed_tools,
      model_policy: baseline.model_policy,
      memory_policy: baseline.memory_policy,
      execution_limits: baseline.execution_limits,
      output_schema: baseline.output_schema,
    });
  }, [agent.latest_version]);

  const isDirty =
    buildPayloadResult.parseErrors.length > 0 ||
    (buildPayloadResult.key !== null && buildPayloadResult.key !== baselineKey);

  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  const isValidationCurrent =
    validatedRecord !== null &&
    validatedRecord.response.valid &&
    buildPayloadResult.key !== null &&
    validatedRecord.key === buildPayloadResult.key;

  const isValidationStale =
    validatedRecord !== null &&
    validatedRecord.response.valid &&
    !isValidationCurrent;

  const workflowBadge = isValidationCurrent
    ? { label: "Validated (Ready to Publish)", className: TONE_BADGE_CLASSES.success }
    : isValidationStale
      ? {
          label: "Validation Stale — Re-validate Required",
          className: TONE_BADGE_CLASSES.warning,
        }
      : validationErrors.length > 0
        ? { label: "Validation Failed", className: TONE_BADGE_CLASSES.danger }
        : { label: "Unsaved Draft", className: TONE_BADGE_CLASSES.neutral };

  const filteredTools = useMemo(() => {
    const q = toolSearch.trim().toLowerCase();
    if (!q) return tools;
    return tools.filter(
      (t) =>
        t.name.toLowerCase().includes(q) ||
        t.description.toLowerCase().includes(q) ||
        t.category.toLowerCase().includes(q),
    );
  }, [tools, toolSearch]);

  const addCapability = () => {
    const next = capInput.trim();
    if (!next) return;
    if (!capabilities.includes(next)) {
      setCapabilities((prev) => [...prev, next]);
    }
    setCapInput("");
  };

  const toggleTool = (toolName: string) => {
    setSelectedTools((prev) =>
      prev.includes(toolName)
        ? prev.filter((t) => t !== toolName)
        : [...prev, toolName],
    );
  };

  const addManualTool = () => {
    const next = manualTool.trim();
    if (!next) return;
    if (!selectedTools.includes(next)) {
      setSelectedTools((prev) => [...prev, next]);
    }
    setManualTool("");
  };

  const handleValidate = async () => {
    if (validatingRef.current || isPublishing) return;
    setPublishError(null);

    const clientErrors = [
      ...buildPayloadResult.parseErrors,
      ...(buildPayloadResult.parseErrors.length === 0
        ? validateAgentConfigClient({
            instructions: buildPayloadResult.payload.instructions,
            capabilities: buildPayloadResult.payload.capabilities,
            allowed_tools: buildPayloadResult.payload.allowed_tools,
            model_policy: buildPayloadResult.payload.model_policy,
            memory_policy: buildPayloadResult.payload.memory_policy,
            execution_limits: buildPayloadResult.payload.execution_limits,
            output_schema: buildPayloadResult.payload.output_schema,
          })
        : []),
    ];

    if (clientErrors.length > 0 || buildPayloadResult.key === null) {
      setValidatedRecord(null);
      setValidationErrors(clientErrors);
      return;
    }

    const snapshotPayload: CreateAgentVersionRequest = JSON.parse(
      JSON.stringify(buildPayloadResult.payload),
    );
    const snapshotKey = buildPayloadResult.key;

    validatingRef.current = true;
    setIsValidating(true);
    setValidationErrors([]);
    try {
      const response = await onValidate(snapshotPayload);
      if (response.valid) {
        setValidatedRecord({
          key: snapshotKey,
          payload: snapshotPayload,
          response,
        });
        setValidationErrors([]);
      } else {
        setValidatedRecord(null);
        setValidationErrors(
          response.errors.length > 0
            ? response.errors
            : ["Server validation failed for this configuration."],
        );
      }
    } catch (err) {
      setValidatedRecord(null);
      if (err instanceof AtlasApiError) {
        setValidationErrors([err.message]);
      } else {
        setValidationErrors([
          err instanceof Error
            ? err.message
            : "Validation request failed.",
        ]);
      }
    } finally {
      validatingRef.current = false;
      setIsValidating(false);
    }
  };

  const handlePublishConfirm = async () => {
    // Hard security/integrity guard: ONLY submit the exact validated snapshot.
    if (
      publishingRef.current ||
      !isValidationCurrent ||
      !validatedRecord
    ) {
      return;
    }
    publishingRef.current = true;
    setIsPublishing(true);
    setPublishError(null);
    try {
      await onPublish(validatedRecord.payload);
      setShowPublishConfirm(false);
      setValidatedRecord(null);
    } catch (err) {
      setShowPublishConfirm(false);
      if (err instanceof AtlasApiError) {
        const detailErrors = Array.isArray(err.details?.errors)
          ? (err.details.errors as unknown[]).map((x) => String(x))
          : null;
        if (detailErrors && detailErrors.length > 0) {
          setValidationErrors(detailErrors);
          setValidatedRecord(null);
        }
        setPublishError(err.message);
      } else {
        setPublishError(
          err instanceof Error
            ? err.message
            : "Failed to publish new agent version.",
        );
      }
    } finally {
      publishingRef.current = false;
      setIsPublishing(false);
    }
  };

  return (
    <div className="space-y-5 text-xs">
      {/* Workflow State Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/60 p-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${workflowBadge.className}`}
            >
              {workflowBadge.label}
            </span>
            <span className="font-mono text-[11px] text-[var(--atlas-text-muted)]">
              Target: v{nextVersionNumber} (immutable)
            </span>
          </div>
          {seedSourceLabel && (
            <p className="text-[11px] text-[var(--atlas-accent-primary)]">
              {seedSourceLabel}
            </p>
          )}
          <p className="text-[11px] text-[var(--atlas-text-muted)]">
            Publishing requires a current server validation result. Any edit
            invalidates the prior validation and disables publishing until
            re-validated.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={isValidating || isPublishing}
            onClick={() => void handleValidate()}
            className="rounded-lg border border-[var(--atlas-accent-primary)]/45 bg-[var(--atlas-accent-primary-soft)] px-3.5 py-2 text-xs font-semibold text-[var(--atlas-accent-primary)] transition-colors hover:bg-[var(--atlas-accent-primary)]/20 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isValidating ? "Validating..." : "Validate Definition"}
          </button>
          <button
            type="button"
            disabled={!isValidationCurrent || isPublishing || isValidating}
            onClick={() => setShowPublishConfirm(true)}
            className="rounded-lg border border-[var(--atlas-status-ok)]/50 bg-[var(--atlas-status-ok)] px-3.5 py-2 text-xs font-semibold text-slate-950 transition-colors hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {isPublishing
              ? "Publishing..."
              : `Publish Version v${nextVersionNumber}`}
          </button>
        </div>
      </div>

      {/* Validation Result Preview */}
      {isValidationCurrent && validatedRecord && (
        <div
          role="status"
          aria-live="polite"
          className="rounded-xl border border-[var(--atlas-status-ok)]/40 bg-[var(--atlas-status-ok-soft)] p-4 space-y-2 text-[var(--atlas-status-ok)]"
        >
          <p className="font-semibold">
            Definition Validated &mdash; Ready to publish v{nextVersionNumber}
          </p>
          <div className="flex flex-wrap items-center gap-3 text-[11px]">
            {validatedRecord.response.definition_hash && (
              <HashChip
                hash={validatedRecord.response.definition_hash}
                label="Preview Hash"
              />
            )}
            <span className="font-mono">
              Normalized tools:{" "}
              {validatedRecord.response.normalized_tools.join(", ") || "none"}
            </span>
          </div>
        </div>
      )}

      {isValidationStale && (
        <div
          role="status"
          className="rounded-xl border border-[var(--atlas-status-warn)]/45 bg-[var(--atlas-status-warn-soft)] px-4 py-3 text-[var(--atlas-status-warn)]"
        >
          Configuration changed after validation. Publishing is disabled until
          you re-run <strong>Validate Definition</strong>.
        </div>
      )}

      {validationErrors.length > 0 && (
        <div
          role="alert"
          className="rounded-xl border border-[var(--atlas-status-danger)]/45 bg-[var(--atlas-status-danger-soft)] p-4 text-[var(--atlas-status-danger)] space-y-1.5"
        >
          <p className="font-semibold">Validation errors:</p>
          <ul className="list-disc pl-4 space-y-0.5">
            {validationErrors.map((err, idx) => (
              <li key={idx}>{err}</li>
            ))}
          </ul>
        </div>
      )}

      {publishError && (
        <div
          role="alert"
          className="rounded-xl border border-[var(--atlas-status-danger)]/45 bg-[var(--atlas-status-danger-soft)] px-4 py-3 text-[var(--atlas-status-danger)]"
        >
          {publishError}
        </div>
      )}

      {/* Core Instructions */}
      <div className="space-y-1.5">
        <label
          htmlFor={instructionsId}
          className="block font-medium text-[var(--atlas-text-secondary)]"
        >
          System Instructions
        </label>
        <textarea
          id={instructionsId}
          rows={6}
          maxLength={8000}
          value={instructions}
          onChange={(e) => setInstructions(e.target.value)}
          className="w-full rounded-xl border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3.5 py-2.5 font-mono text-xs text-[var(--atlas-text-primary)] focus:border-[var(--atlas-accent-primary)] focus:outline-none"
        />
        <p className="text-[11px] tabular-nums text-[var(--atlas-text-muted)]">
          {instructions.length} / 8,000 characters
        </p>
      </div>

      {/* Capabilities */}
      <div className="space-y-2">
        <label
          htmlFor={capInputId}
          className="block font-medium text-[var(--atlas-text-secondary)]"
        >
          Capabilities ({capabilities.length}/30)
        </label>
        <div className="flex gap-2">
          <input
            id={capInputId}
            type="text"
            value={capInput}
            onChange={(e) => setCapInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                addCapability();
              }
            }}
            placeholder="Add capability tag..."
            className="flex-1 rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-1.5 text-xs text-[var(--atlas-text-primary)] focus:border-[var(--atlas-accent-primary)] focus:outline-none"
          />
          <button
            type="button"
            onClick={addCapability}
            className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--atlas-text-primary)]"
          >
            Add
          </button>
        </div>
        {capabilities.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {capabilities.map((cap) => (
              <span
                key={cap}
                className="inline-flex items-center gap-1.5 rounded-md border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] px-2 py-0.5 text-[11px] text-[var(--atlas-text-primary)]"
              >
                {cap}
                <button
                  type="button"
                  aria-label={`Remove capability ${cap}`}
                  onClick={() =>
                    setCapabilities((prev) => prev.filter((c) => c !== cap))
                  }
                  className="text-[var(--atlas-text-muted)] hover:text-[var(--atlas-status-danger)]"
                >
                  &times;
                </button>
              </span>
            ))}
          </div>
        )}
      </div>

      {/* Allowed Tools */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-medium text-[var(--atlas-text-secondary)]">
            Allowed Tools ({selectedTools.length}/25)
          </span>
          {tools.length > 4 && (
            <input
              type="search"
              aria-label="Filter available tools"
              value={toolSearch}
              onChange={(e) => setToolSearch(e.target.value)}
              placeholder="Filter tools..."
              className="w-40 rounded-md border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] px-2 py-1 text-[11px] text-[var(--atlas-text-primary)]"
            />
          )}
        </div>

        {tools.length > 0 ? (
          <div className="max-h-52 space-y-1.5 overflow-y-auto rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/60 p-2.5">
            {filteredTools.map((tool) => {
              const checked = selectedTools.includes(tool.name);
              return (
                <label
                  key={`${tool.name}-${tool.version}`}
                  className={`flex cursor-pointer items-start justify-between gap-3 rounded-lg border px-3 py-2 transition-colors ${
                    checked
                      ? "border-[var(--atlas-accent-primary)]/45 bg-[var(--atlas-accent-primary-soft)]/50"
                      : "border-transparent hover:bg-[var(--atlas-bg-elevated)]/50"
                  }`}
                >
                  <div className="flex items-start gap-2 min-w-0">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleTool(tool.name)}
                      className="mt-0.5"
                    />
                    <div className="min-w-0">
                      <p className="font-mono text-[11px] font-medium text-[var(--atlas-text-primary)]">
                        {tool.name}
                      </p>
                      <p className="text-[11px] text-[var(--atlas-text-muted)] line-clamp-1">
                        {tool.description}
                      </p>
                    </div>
                  </div>
                  <RiskBadge riskClass={tool.default_risk_class} />
                </label>
              );
            })}
          </div>
        ) : (
          <div className="flex gap-2">
            <input
              id={manualToolId}
              type="text"
              value={manualTool}
              onChange={(e) => setManualTool(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  addManualTool();
                }
              }}
              placeholder="Add tool name (e.g. fs.read)..."
              className="flex-1 rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-1.5 font-mono text-xs text-[var(--atlas-text-primary)]"
            />
            <button
              type="button"
              onClick={addManualTool}
              className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--atlas-text-primary)]"
            >
              Add
            </button>
          </div>
        )}

        {selectedTools.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {selectedTools.map((t) => (
              <span
                key={t}
                className="inline-flex items-center gap-1 rounded-md border border-[var(--atlas-accent-primary)]/35 bg-[var(--atlas-accent-primary-soft)] px-2 py-0.5 font-mono text-[10px] text-[var(--atlas-accent-primary)]"
              >
                {t}
                <button
                  type="button"
                  aria-label={`Remove tool ${t}`}
                  onClick={() => toggleTool(t)}
                >
                  &times;
                </button>
              </span>
            ))}
          </div>
        )}
      </div>

      {/* Collapsible Advanced Limits, Policies & Output Schema */}
      <details className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/50 px-4 py-3">
        <summary className="cursor-pointer select-none font-semibold text-[var(--atlas-text-secondary)] hover:text-[var(--atlas-text-primary)]">
          Advanced Execution Limits, Policies &amp; Output Schema
        </summary>
        <div className="mt-4 space-y-4 border-t border-[var(--atlas-border-subtle)] pt-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="space-y-1">
              <label
                htmlFor={maxStepsId}
                className="block text-[11px] text-[var(--atlas-text-secondary)]"
              >
                Max Steps
              </label>
              <input
                id={maxStepsId}
                type="number"
                min={1}
                max={50}
                value={maxSteps}
                onChange={(e) => setMaxSteps(e.target.value)}
                className="w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] px-2.5 py-1.5 font-mono text-xs text-[var(--atlas-text-primary)]"
              />
            </div>
            <div className="space-y-1">
              <label
                htmlFor={maxTimeoutId}
                className="block text-[11px] text-[var(--atlas-text-secondary)]"
              >
                Timeout (seconds)
              </label>
              <input
                id={maxTimeoutId}
                type="number"
                min={1}
                max={600}
                value={maxTimeout}
                onChange={(e) => setMaxTimeout(e.target.value)}
                className="w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] px-2.5 py-1.5 font-mono text-xs text-[var(--atlas-text-primary)]"
              />
            </div>
            <div className="space-y-1">
              <label
                htmlFor={maxRetriesId}
                className="block text-[11px] text-[var(--atlas-text-secondary)]"
              >
                Max Retries
              </label>
              <input
                id={maxRetriesId}
                type="number"
                min={0}
                max={10}
                value={maxRetries}
                onChange={(e) => setMaxRetries(e.target.value)}
                className="w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] px-2.5 py-1.5 font-mono text-xs text-[var(--atlas-text-primary)]"
              />
            </div>
          </div>

          <div className="space-y-1">
            <label
              htmlFor={modelPolicyId}
              className="block text-[11px] text-[var(--atlas-text-secondary)]"
            >
              Model Policy (JSON object)
            </label>
            <textarea
              id={modelPolicyId}
              rows={3}
              value={modelPolicyRaw}
              onChange={(e) => setModelPolicyRaw(e.target.value)}
              className="w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] px-2.5 py-1.5 font-mono text-xs text-[var(--atlas-text-primary)]"
            />
          </div>

          <div className="space-y-1">
            <label
              htmlFor={memoryPolicyId}
              className="block text-[11px] text-[var(--atlas-text-secondary)]"
            >
              Memory Policy (JSON object)
            </label>
            <textarea
              id={memoryPolicyId}
              rows={3}
              value={memoryPolicyRaw}
              onChange={(e) => setMemoryPolicyRaw(e.target.value)}
              className="w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] px-2.5 py-1.5 font-mono text-xs text-[var(--atlas-text-primary)]"
            />
          </div>

          <div className="space-y-1">
            <label
              htmlFor={outputSchemaId}
              className="block text-[11px] text-[var(--atlas-text-secondary)]"
            >
              Output Schema (JSON Schema Draft 2020-12)
            </label>
            <textarea
              id={outputSchemaId}
              rows={4}
              value={outputSchemaRaw}
              onChange={(e) => setOutputSchemaRaw(e.target.value)}
              className="w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] px-2.5 py-1.5 font-mono text-xs text-[var(--atlas-text-primary)]"
            />
          </div>
        </div>
      </details>

      {/* Immutable Publish Confirmation Dialog */}
      <ConfirmDialog
        open={showPublishConfirm}
        title={`Publish Immutable Version v${nextVersionNumber}`}
        description="Publishing creates a new immutable version without modifying historical versions. Only the exact server-validated configuration will be submitted."
        confirmLabel={`Confirm Publish v${nextVersionNumber}`}
        tone="primary"
        isSubmitting={isPublishing}
        onCancel={() => {
          if (!isPublishing) setShowPublishConfirm(false);
        }}
        onConfirm={() => void handlePublishConfirm()}
      >
        {validatedRecord && (
          <dl className="space-y-2 rounded-lg border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/70 p-3 text-xs">
            <div>
              <dt className="text-[var(--atlas-text-muted)]">
                Validated Tools
              </dt>
              <dd className="mt-0.5 font-mono text-[var(--atlas-text-primary)]">
                {validatedRecord.response.normalized_tools.join(", ") || "none"}
              </dd>
            </div>
            {validatedRecord.response.definition_hash && (
              <div>
                <dt className="text-[var(--atlas-text-muted)]">
                  Definition Hash
                </dt>
                <dd className="mt-0.5 font-mono text-[11px] text-[var(--atlas-accent-primary)] break-all">
                  {validatedRecord.response.definition_hash}
                </dd>
              </div>
            )}
          </dl>
        )}
      </ConfirmDialog>
    </div>
  );
}
