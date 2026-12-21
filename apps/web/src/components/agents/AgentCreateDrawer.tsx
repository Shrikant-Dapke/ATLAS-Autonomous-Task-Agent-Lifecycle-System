"use client";

import { FormEvent, useEffect, useId, useMemo, useRef, useState } from "react";
import type {
  AgentItem,
  CreateAgentRequest,
  ToolDefinitionItem,
} from "@atlas/shared-types";
import { AtlasApiError } from "@/lib/api-client";
import { ConfirmDialog, RiskBadge } from "@/components/ui";
import {
  DEFAULT_AGENT_EXECUTION_LIMITS,
  DEFAULT_AGENT_OUTPUT_SCHEMA,
  safeParseJsonObject,
  slugifyAgentName,
  validateAgentConfigClient,
  validateAgentMetadataClient,
} from "./agent-validation";

export function AgentCreateDrawer({
  open,
  tools,
  onClose,
  onCreate,
}: {
  open: boolean;
  tools: readonly ToolDefinitionItem[];
  onClose: () => void;
  onCreate: (payload: CreateAgentRequest) => Promise<AgentItem>;
}) {
  const nameId = useId();
  const slugId = useId();
  const descId = useId();
  const instructionsId = useId();
  const capInputId = useId();
  const manualToolId = useId();
  const maxStepsId = useId();
  const maxTimeoutId = useId();
  const maxRetriesId = useId();
  const modelPolicyId = useId();
  const memoryPolicyId = useId();
  const outputSchemaId = useId();

  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [description, setDescription] = useState("");
  const [instructions, setInstructions] = useState("");
  const [capInput, setCapInput] = useState("");
  const [capabilities, setCapabilities] = useState<string[]>([]);
  const [selectedTools, setSelectedTools] = useState<string[]>([]);
  const [toolSearch, setToolSearch] = useState("");
  const [manualTool, setManualTool] = useState("");

  const [maxSteps, setMaxSteps] = useState(
    String(DEFAULT_AGENT_EXECUTION_LIMITS.max_steps),
  );
  const [maxTimeout, setMaxTimeout] = useState(
    String(DEFAULT_AGENT_EXECUTION_LIMITS.max_timeout_seconds),
  );
  const [maxRetries, setMaxRetries] = useState(
    String(DEFAULT_AGENT_EXECUTION_LIMITS.max_retries),
  );
  const [modelPolicyRaw, setModelPolicyRaw] = useState("{}");
  const [memoryPolicyRaw, setMemoryPolicyRaw] = useState("{}");
  const [outputSchemaRaw, setOutputSchemaRaw] = useState(
    JSON.stringify(DEFAULT_AGENT_OUTPUT_SCHEMA, null, 2),
  );

  const [errors, setErrors] = useState<string[]>([]);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [showDiscardConfirm, setShowDiscardConfirm] = useState(false);
  const submittingRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    setName("");
    setSlug("");
    setSlugTouched(false);
    setDescription("");
    setInstructions("");
    setCapInput("");
    setCapabilities([]);
    setSelectedTools([]);
    setToolSearch("");
    setManualTool("");
    setMaxSteps(String(DEFAULT_AGENT_EXECUTION_LIMITS.max_steps));
    setMaxTimeout(String(DEFAULT_AGENT_EXECUTION_LIMITS.max_timeout_seconds));
    setMaxRetries(String(DEFAULT_AGENT_EXECUTION_LIMITS.max_retries));
    setModelPolicyRaw("{}");
    setMemoryPolicyRaw("{}");
    setOutputSchemaRaw(JSON.stringify(DEFAULT_AGENT_OUTPUT_SCHEMA, null, 2));
    setErrors([]);
    setShowDiscardConfirm(false);
  }, [open]);

  const isDirty = Boolean(
    name.trim() ||
      slug.trim() ||
      description.trim() ||
      instructions.trim() ||
      capabilities.length > 0 ||
      selectedTools.length > 0,
  );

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

  if (!open) return null;

  const requestClose = () => {
    if (isSubmitting) return;
    if (isDirty) {
      setShowDiscardConfirm(true);
      return;
    }
    onClose();
  };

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

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submittingRef.current) return;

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

    const effectiveSlug = slug.trim();
    const clientErrors = [
      ...validateAgentMetadataClient({
        slug: effectiveSlug,
        name,
        description,
        requireSlug: true,
      }),
      ...parseErrors,
      ...(parseErrors.length === 0
        ? validateAgentConfigClient({
            instructions,
            capabilities,
            allowed_tools: selectedTools,
            model_policy: modelParsed.value,
            memory_policy: memoryParsed.value,
            execution_limits: executionLimits,
            output_schema: schemaParsed.value,
          })
        : []),
    ];

    if (clientErrors.length > 0) {
      setErrors(clientErrors);
      return;
    }

    const payload: CreateAgentRequest = {
      slug: effectiveSlug,
      name: name.trim(),
      description: description.trim(),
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

    submittingRef.current = true;
    setIsSubmitting(true);
    setErrors([]);
    try {
      await onCreate(payload);
    } catch (err) {
      if (err instanceof AtlasApiError) {
        const detailErrors = Array.isArray(err.details?.errors)
          ? (err.details.errors as unknown[]).map((x) => String(x))
          : null;
        if (err.code === "AGENT_SLUG_EXISTS") {
          setErrors([
            `An agent with slug "${effectiveSlug}" already exists for your account. Choose a unique slug.`,
          ]);
        } else if (detailErrors && detailErrors.length > 0) {
          setErrors(detailErrors);
        } else {
          setErrors([err.message]);
        }
      } else {
        setErrors([
          err instanceof Error
            ? err.message
            : "Failed to create custom agent.",
        ]);
      }
    } finally {
      submittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label="Create Custom Agent"
    >
      <div className="flex h-full w-full max-w-2xl flex-col border-l border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-[var(--atlas-border-subtle)] px-6 py-4">
          <div>
            <p className="font-mono text-[10px] font-semibold uppercase tracking-widest text-[var(--atlas-accent-primary)]">
              Agent Studio
            </p>
            <h2 className="mt-0.5 text-lg font-semibold text-[var(--atlas-text-primary)]">
              Create Custom Agent
            </h2>
            <p className="mt-0.5 text-xs text-[var(--atlas-text-muted)]">
              Publishes immutable version v1 owned by your account. Server
              validation remains authoritative.
            </p>
          </div>
          <button
            type="button"
            disabled={isSubmitting}
            onClick={requestClose}
            className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-2.5 py-1.5 text-xs font-medium text-[var(--atlas-text-secondary)] hover:text-[var(--atlas-text-primary)] disabled:opacity-50"
          >
            Close
          </button>
        </div>

        {/* Form Body */}
        <form
          onSubmit={(e) => void handleSubmit(e)}
          className="flex min-h-0 flex-1 flex-col"
        >
          <div className="flex-1 space-y-6 overflow-y-auto px-6 py-5 text-xs">
            {errors.length > 0 && (
              <div
                role="alert"
                className="rounded-xl border border-[var(--atlas-status-danger)]/45 bg-[var(--atlas-status-danger-soft)] p-4 text-[var(--atlas-status-danger)] space-y-1.5"
              >
                <p className="font-semibold">
                  Please resolve the following validation issues:
                </p>
                <ul className="list-disc pl-4 space-y-0.5">
                  {errors.map((err, i) => (
                    <li key={i}>{err}</li>
                  ))}
                </ul>
              </div>
            )}

            {/* Section 1: Identity */}
            <fieldset className="space-y-3">
              <legend className="text-[11px] font-semibold uppercase tracking-wider text-[var(--atlas-text-secondary)]">
                1. Identity
              </legend>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <label
                    htmlFor={nameId}
                    className="block font-medium text-[var(--atlas-text-secondary)]"
                  >
                    Agent Name
                  </label>
                  <input
                    id={nameId}
                    type="text"
                    required
                    maxLength={120}
                    value={name}
                    onChange={(e) => {
                      const next = e.target.value;
                      setName(next);
                      if (!slugTouched) {
                        setSlug(slugifyAgentName(next));
                      }
                    }}
                    placeholder="e.g. Security Auditor"
                    className="w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-2 text-xs text-[var(--atlas-text-primary)] placeholder:text-[var(--atlas-text-muted)] focus:border-[var(--atlas-accent-primary)] focus:outline-none"
                  />
                </div>
                <div className="space-y-1">
                  <label
                    htmlFor={slugId}
                    className="block font-medium text-[var(--atlas-text-secondary)]"
                  >
                    Unique Slug
                  </label>
                  <input
                    id={slugId}
                    type="text"
                    required
                    maxLength={64}
                    value={slug}
                    onChange={(e) => {
                      setSlugTouched(true);
                      setSlug(e.target.value.toLowerCase());
                    }}
                    placeholder="security-auditor"
                    className="w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-2 font-mono text-xs text-[var(--atlas-text-primary)] placeholder:text-[var(--atlas-text-muted)] focus:border-[var(--atlas-accent-primary)] focus:outline-none"
                  />
                </div>
              </div>
              <div className="space-y-1">
                <label
                  htmlFor={descId}
                  className="block font-medium text-[var(--atlas-text-secondary)]"
                >
                  Description
                </label>
                <textarea
                  id={descId}
                  rows={2}
                  required
                  maxLength={1000}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Describe what tasks this agent should handle during planning."
                  className="w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-2 text-xs text-[var(--atlas-text-primary)] placeholder:text-[var(--atlas-text-muted)] focus:border-[var(--atlas-accent-primary)] focus:outline-none"
                />
              </div>
            </fieldset>

            {/* Section 2: Behavior & Tools */}
            <fieldset className="space-y-4 border-t border-[var(--atlas-border-subtle)] pt-5">
              <legend className="text-[11px] font-semibold uppercase tracking-wider text-[var(--atlas-text-secondary)]">
                2. Behavior &amp; Tools
              </legend>

              <div className="space-y-1">
                <label
                  htmlFor={instructionsId}
                  className="block font-medium text-[var(--atlas-text-secondary)]"
                >
                  System Instructions
                </label>
                <textarea
                  id={instructionsId}
                  rows={5}
                  required
                  maxLength={8000}
                  value={instructions}
                  onChange={(e) => setInstructions(e.target.value)}
                  placeholder="Define the agent's role, constraints, verification discipline, and safety boundaries..."
                  className="w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-2 font-mono text-xs text-[var(--atlas-text-primary)] placeholder:text-[var(--atlas-text-muted)] focus:border-[var(--atlas-accent-primary)] focus:outline-none"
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
                    placeholder="e.g. code_review, summarization"
                    className="flex-1 rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-3 py-1.5 text-xs text-[var(--atlas-text-primary)] placeholder:text-[var(--atlas-text-muted)] focus:border-[var(--atlas-accent-primary)] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={addCapability}
                    className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--atlas-text-primary)] hover:border-[var(--atlas-accent-primary)]/40"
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
                            setCapabilities((prev) =>
                              prev.filter((c) => c !== cap),
                            )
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
                      className="w-40 rounded-md border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] px-2 py-1 text-[11px] text-[var(--atlas-text-primary)] focus:border-[var(--atlas-accent-primary)] focus:outline-none"
                    />
                  )}
                </div>

                {tools.length > 0 ? (
                  <div className="max-h-48 space-y-1.5 overflow-y-auto rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/60 p-2.5">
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
                  <div className="space-y-2 rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/60 p-3">
                    <p className="text-[11px] text-[var(--atlas-text-muted)]">
                      Tool catalog unavailable. Add tool names manually (validated
                      server-side on create).
                    </p>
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
                        placeholder="e.g. fs.read"
                        className="flex-1 rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] px-2.5 py-1.5 font-mono text-xs text-[var(--atlas-text-primary)]"
                      />
                      <button
                        type="button"
                        onClick={addManualTool}
                        className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--atlas-text-primary)]"
                      >
                        Add
                      </button>
                    </div>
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
                          className="opacity-80 hover:opacity-100"
                        >
                          &times;
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </fieldset>

            {/* Section 3: Collapsible Advanced Limits & Policies */}
            <details className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/50 px-4 py-3">
              <summary className="cursor-pointer select-none text-[11px] font-semibold uppercase tracking-wider text-[var(--atlas-text-secondary)] hover:text-[var(--atlas-text-primary)]">
                3. Advanced Limits, Policies &amp; Output Schema
              </summary>
              <div className="mt-4 space-y-4 border-t border-[var(--atlas-border-subtle)] pt-4">
                <div className="grid grid-cols-3 gap-3">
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
                      Timeout (s)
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
                    rows={2}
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
                    rows={2}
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
                    rows={3}
                    value={outputSchemaRaw}
                    onChange={(e) => setOutputSchemaRaw(e.target.value)}
                    className="w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] px-2.5 py-1.5 font-mono text-xs text-[var(--atlas-text-primary)]"
                  />
                </div>
              </div>
            </details>
          </div>

          {/* Sticky Footer */}
          <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/60 px-6 py-4">
            <button
              type="button"
              disabled={isSubmitting}
              onClick={requestClose}
              className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] px-4 py-2 text-xs font-medium text-[var(--atlas-text-primary)] hover:bg-[var(--atlas-bg-elevated)] disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="rounded-lg border border-[var(--atlas-accent-primary)]/50 bg-[var(--atlas-accent-primary)] px-4 py-2 text-xs font-semibold text-slate-950 transition-colors hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isSubmitting ? "Creating..." : "Create Agent (v1)"}
            </button>
          </div>
        </form>
      </div>

      <ConfirmDialog
        open={showDiscardConfirm}
        title="Discard Unsaved Agent Draft?"
        description="Closing this drawer will discard your unsaved custom agent configuration."
        confirmLabel="Discard Draft"
        tone="warning"
        onCancel={() => setShowDiscardConfirm(false)}
        onConfirm={() => {
          setShowDiscardConfirm(false);
          onClose();
        }}
      />
    </div>
  );
}
