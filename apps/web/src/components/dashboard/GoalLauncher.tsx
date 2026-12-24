"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  FormEvent,
  KeyboardEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import type { AutonomyLevel } from "@atlas/shared-types";
import { useToast } from "@/components/shell";
import { AtlasApiError } from "@/lib/api-client";
import { useAuth } from "@/lib/auth-context";
import { hasPermission } from "@/lib/validation";

interface AutonomyOption {
  value: AutonomyLevel;
  label: string;
  tagline: string;
  explanation: string;
}

const AUTONOMY_OPTIONS: readonly AutonomyOption[] = [
  {
    value: "supervised",
    label: "Supervised",
    tagline: "Step-by-step confirmation",
    explanation:
      "Pauses for your approval before executing consequential actions and every high-risk step.",
  },
  {
    value: "assisted",
    label: "Assisted",
    tagline: "Balanced autonomy",
    explanation:
      "Executes low-risk steps after plan review; prompts for approval on sensitive or high-risk actions.",
  },
  {
    value: "autonomous",
    label: "Autonomous",
    tagline: "Policy-bounded speed",
    explanation:
      "Runs approved plan steps with minimal interruption. Backend safety policies, RBAC, and mandatory high-risk approvals remain strictly enforced.",
  },
] as const;

const EXAMPLE_PROMPTS: readonly string[] = [
  "Research competitors and prepare a structured market analysis",
  "Audit my repository for critical security and reliability issues",
  "Analyze project documentation and summarize key action items",
] as const;

type LaunchPhase = "idle" | "creating" | "planning";

interface SubmissionState {
  signature: string;
  idempotencyKey: string;
  createdTaskId: string | null;
}

function generateIdempotencyKey(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return `goal-${crypto.randomUUID()}`;
  }
  return `goal-${Date.now()}-${Math.random().toString(16).slice(2, 12)}`;
}

function getAutonomyOption(level: AutonomyLevel): AutonomyOption {
  return (
    AUTONOMY_OPTIONS.find((item) => item.value === level) ?? AUTONOMY_OPTIONS[1]
  );
}

export function GoalLauncher({
  canCreateTask,
  canPlanTask,
  prefillObjective,
  onPrefillConsumed,
  onMissionCreated,
}: {
  canCreateTask: boolean;
  canPlanTask: boolean;
  prefillObjective?: string | null;
  onPrefillConsumed?: () => void;
  onMissionCreated?: () => void;
}) {
  const router = useRouter();
  const { api, accessToken, profile, authedRequest, isBootstrapping } = useAuth();
  const { pushToast } = useToast();
  const canReadMemories = hasPermission(profile?.permissions, "memories:read:own");

  const [objective, setObjective] = useState("");
  const [autonomy, setAutonomy] = useState<AutonomyLevel>("assisted");
  const [useMemory, setUseMemory] = useState(false);
  const [phase, setPhase] = useState<LaunchPhase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [persistedTaskId, setPersistedTaskId] = useState<string | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const inFlightRef = useRef(false);
  const submissionRef = useRef<SubmissionState | null>(null);
  const prefsLoadedRef = useRef(false);

  // Respect user's saved default autonomy level when available (non-blocking).
  useEffect(() => {
    if (
      !canCreateTask ||
      isBootstrapping ||
      !accessToken ||
      prefsLoadedRef.current ||
      typeof api?.getPreferences !== "function"
    ) {
      return;
    }

    let cancelled = false;
    prefsLoadedRef.current = true;

    const loadPrefs = async () => {
      try {
        const prefs =
          typeof authedRequest === "function"
            ? await authedRequest((token) => api.getPreferences(token))
            : await api.getPreferences(accessToken);
          if (!cancelled && prefs) {
            if (
              prefs.default_autonomy_level === "supervised" ||
              prefs.default_autonomy_level === "assisted" ||
              prefs.default_autonomy_level === "autonomous"
            ) {
              setAutonomy(prefs.default_autonomy_level);
            }
            if (typeof prefs.data_sharing_opt_in === "boolean") {
              setUseMemory(prefs.data_sharing_opt_in);
            }
          }
      } catch {
        // Non-fatal: keep default "assisted".
      }
    };

    void loadPrefs();
    return () => {
      cancelled = true;
    };
  }, [accessToken, api, authedRequest, canCreateTask, isBootstrapping]);

  // Populate from onboarding starter trigger without auto-submitting.
  useEffect(() => {
    if (!prefillObjective) return;
    setObjective(prefillObjective);
    setError(null);
    setPersistedTaskId(null);
    submissionRef.current = null;
    textareaRef.current?.focus();
    onPrefillConsumed?.();
  }, [onPrefillConsumed, prefillObjective]);

  const runAuthed = useCallback(
    async <T,>(fn: (token: string) => Promise<T>): Promise<T> => {
      if (typeof authedRequest === "function") {
        return authedRequest(fn);
      }
      if (!accessToken) {
        throw new Error("Authentication session unavailable. Please sign in again.");
      }
      return fn(accessToken);
    },
    [accessToken, authedRequest],
  );

  const handleObjectiveChange = (value: string) => {
    setObjective(value);
    if (error) setError(null);
    const trimmed = value.trim();
    const signature = `${trimmed}::${autonomy}::${useMemory}`;
    if (submissionRef.current && submissionRef.current.signature !== signature) {
      submissionRef.current = null;
      setPersistedTaskId(null);
    }
  };

  const handleAutonomyChange = (next: AutonomyLevel) => {
    setAutonomy(next);
    if (error) setError(null);
    const trimmed = objective.trim();
    const signature = `${trimmed}::${next}::${useMemory}`;
    if (submissionRef.current && submissionRef.current.signature !== signature) {
      submissionRef.current = null;
      setPersistedTaskId(null);
    }
  };

  const handleMemoryToggle = () => {
    const next = !useMemory;
    setUseMemory(next);
    if (error) setError(null);
    const trimmed = objective.trim();
    const signature = `${trimmed}::${autonomy}::${next}`;
    if (submissionRef.current && submissionRef.current.signature !== signature) {
      submissionRef.current = null;
      setPersistedTaskId(null);
    }
  };

  const submitGoal = useCallback(async () => {
    if (!canCreateTask || inFlightRef.current) return;

    const trimmed = objective.trim();
    if (trimmed.length < 3) {
      setError("Describe your objective in at least 3 characters.");
      textareaRef.current?.focus();
      return;
    }
    if (trimmed.length > 4000) {
      setError("Objectives must be 4,000 characters or fewer.");
      return;
    }

    inFlightRef.current = true;
    setError(null);

    const signature = `${trimmed}::${autonomy}::${useMemory}`;
    if (!submissionRef.current || submissionRef.current.signature !== signature) {
      submissionRef.current = {
        signature,
        idempotencyKey: generateIdempotencyKey(),
        createdTaskId: null,
      };
    }

    const entry = submissionRef.current;

    try {
      // Phase 1: Create task once (reusing identical idempotency_key on retries).
      if (!entry.createdTaskId) {
        setPhase("creating");
        const created = await runAuthed((token) =>
          api.createTask(token, {
            objective: trimmed,
            autonomy_level: autonomy,
            data_classification: "internal",
            idempotency_key: entry.idempotencyKey,
            ...(canReadMemories
              ? { execution_preferences: { memory_enabled: useMemory } }
              : {}),
          }),
        );
        entry.createdTaskId = created.id;
        setPersistedTaskId(created.id);
        onMissionCreated?.();
      }

      const taskId = entry.createdTaskId;

      // Phase 2: Generate execution plan before routing to review.
      if (canPlanTask && typeof api?.planTask === "function") {
        setPhase("planning");
        try {
          await runAuthed((token) =>
            api.planTask(token, taskId, { replan: false }),
          );
          submissionRef.current = null;
          setPersistedTaskId(null);
          pushToast({
            tone: "success",
            title: "Mission planned",
            description: "Review the generated plan before starting execution.",
          });
          router.push(`/tasks/${taskId}`);
          return;
        } catch (planErr) {
          if (planErr instanceof AtlasApiError && planErr.status === 504) {
            submissionRef.current = null;
            setPersistedTaskId(null);
            pushToast({
              tone: "info",
              title: "Planning still in progress",
              description:
                "Opening your mission while ATLAS finishes generating the plan.",
            });
            router.push(`/tasks/${taskId}`);
            return;
          }

          setError(
            planErr instanceof Error
              ? `Mission created, but planning failed: ${planErr.message}`
              : "Mission created, but planning failed. Retry planning or open the mission.",
          );
          return;
        }
      }

      // User has tasks:create without tasks:update:own -> hand off created mission.
      submissionRef.current = null;
      setPersistedTaskId(null);
      pushToast({
        tone: "success",
        title: "Mission created",
        description: "Opening mission details.",
      });
      router.push(`/tasks/${taskId}`);
    } catch (createErr) {
      setError(
        createErr instanceof Error
          ? createErr.message
          : "Unable to create mission. Please retry.",
      );
    } finally {
      inFlightRef.current = false;
      setPhase("idle");
    }
  }, [
    api,
    autonomy,
    canCreateTask,
    canPlanTask,
    canReadMemories,
    objective,
    onMissionCreated,
    pushToast,
    router,
    runAuthed,
    useMemory,
  ]);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    void submitGoal();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      void submitGoal();
    }
  };

  const isBusy = phase !== "idle";
  const activeOption = getAutonomyOption(autonomy);

  if (!canCreateTask) {
    return (
      <section
        aria-label="Goal Launcher"
        className="rounded-2xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] px-5 py-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="font-mono text-[11px] font-semibold uppercase tracking-wider text-[var(--atlas-text-muted)]">
              Goal Launcher
            </p>
            <p className="mt-1 text-sm text-[var(--atlas-text-secondary)]">
              Your account has read-only mission access. Launching new autonomous missions requires the{" "}
              <code className="font-mono text-xs text-[var(--atlas-text-primary)]">
                tasks:create
              </code>{" "}
              permission.
            </p>
          </div>
          <Link
            href="/tasks"
            className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--atlas-text-primary)] transition hover:border-[var(--atlas-accent-primary)]/40"
          >
            Browse Missions
          </Link>
        </div>
      </section>
    );
  }

  return (
    <section
      aria-label="Goal Launcher"
      className="relative overflow-hidden rounded-2xl border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] p-5 shadow-[var(--atlas-shadow-elevated)] sm:p-6"
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-[var(--atlas-accent-primary)]/80 to-transparent"
      />

      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="inline-flex items-center gap-2 font-mono text-[11px] font-semibold uppercase tracking-wider text-[var(--atlas-accent-primary)]">
            <span
              aria-hidden="true"
              className="h-1.5 w-1.5 rounded-full bg-[var(--atlas-accent-primary)]"
            />
            Goal Launcher
          </div>
          <h2 className="mt-1 text-lg font-semibold tracking-tight text-[var(--atlas-text-primary)] sm:text-xl">
            What should ATLAS accomplish?
          </h2>
        </div>

        <Link
          href="/tasks/new"
          className="text-xs font-medium text-[var(--atlas-text-secondary)] transition hover:text-[var(--atlas-accent-primary)]"
        >
          Advanced Builder &rarr;
        </Link>
      </div>

      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="rounded-xl border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] transition focus-within:border-[var(--atlas-accent-primary)]">
          <label htmlFor="goal-launcher-input" className="sr-only">
            Mission objective
          </label>
          <textarea
            ref={textareaRef}
            id="goal-launcher-input"
            rows={3}
            maxLength={4000}
            disabled={isBusy}
            value={objective}
            onChange={(e) => handleObjectiveChange(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Describe an outcome in plain language — e.g., analyze our API error logs, propose root causes, and draft a remediation plan..."
            className="w-full resize-none bg-transparent px-4 pt-3.5 pb-2 text-sm leading-relaxed text-[var(--atlas-text-primary)] placeholder:text-[var(--atlas-text-muted)] focus:outline-none disabled:opacity-60 sm:text-[15px]"
          />

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--atlas-border-subtle)] px-3.5 py-2.5">
            <span className="font-mono text-[11px] text-[var(--atlas-text-muted)]">
              {objective.trim().length}/4000 &middot; Ctrl/Cmd + Enter to launch
            </span>

            <div className="flex flex-wrap items-center gap-2">
              {persistedTaskId && !isBusy && (
                <Link
                  href={`/tasks/${persistedTaskId}`}
                  className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--atlas-text-primary)] transition hover:border-[var(--atlas-accent-primary)]/40"
                >
                  Open Created Mission &rarr;
                </Link>
              )}

              <button
                type="submit"
                disabled={isBusy}
                className="inline-flex items-center gap-2 rounded-lg bg-[var(--atlas-accent-primary)] px-4 py-1.5 text-xs font-semibold text-slate-950 transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-60 sm:text-sm atlas-on-accent"
              >
                {isBusy && (
                  <span
                    aria-hidden="true"
                    className="h-2 w-2 animate-pulse rounded-full bg-slate-950"
                  />
                )}
                {phase === "creating"
                  ? "Creating mission..."
                  : phase === "planning"
                    ? "Generating plan..."
                    : persistedTaskId
                      ? "Retry Planning"
                      : error
                        ? "Retry Launch"
                        : canPlanTask
                          ? "Create & Plan Mission"
                          : "Create Mission"}
              </button>
            </div>
          </div>
        </div>

        {/* Example Prompts */}
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-[10px] font-medium uppercase tracking-wider text-[var(--atlas-text-muted)]">
            Try:
          </span>
          {EXAMPLE_PROMPTS.map((prompt) => (
            <button
              key={prompt}
              type="button"
              disabled={isBusy}
              onClick={() => {
                handleObjectiveChange(prompt);
                textareaRef.current?.focus();
              }}
              className="rounded-full border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-elevated)]/70 px-3 py-1 text-left text-xs text-[var(--atlas-text-secondary)] transition hover:border-[var(--atlas-accent-primary)]/40 hover:text-[var(--atlas-text-primary)] disabled:opacity-50"
            >
              {prompt}
            </button>
          ))}
        </div>

        {/* Autonomy Selector + Explicit Policy Explanation */}
        <div className="space-y-2 rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-elevated)]/45 p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-mono text-[11px] font-semibold uppercase tracking-wider text-[var(--atlas-text-secondary)]">
              Autonomy Mode
            </span>

            <div
              role="radiogroup"
              aria-label="Autonomy level"
              className="inline-flex flex-wrap gap-1 rounded-lg border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] p-1"
            >
              {AUTONOMY_OPTIONS.map((option) => {
                const selected = option.value === autonomy;
                return (
                  <button
                    key={option.value}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    disabled={isBusy}
                    onClick={() => handleAutonomyChange(option.value)}
                    className={`rounded-md px-3 py-1 text-xs font-medium transition disabled:opacity-50 ${
                      selected
                        ? option.value === "autonomous"
                          ? "bg-[var(--atlas-accent-ai-soft)] text-[var(--atlas-accent-ai)] ring-1 ring-[var(--atlas-accent-ai)]/45"
                          : "bg-[var(--atlas-accent-primary-soft)] text-[var(--atlas-accent-primary)] ring-1 ring-[var(--atlas-accent-primary)]/45"
                        : "text-[var(--atlas-text-secondary)] hover:text-[var(--atlas-text-primary)]"
                    }`}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div
            aria-live="polite"
            className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--atlas-text-secondary)]"
          >
            <p>
              <strong className="font-semibold text-[var(--atlas-text-primary)]">
                {activeOption.label}:
              </strong>{" "}
              {activeOption.explanation}
            </p>
            {autonomy === "autonomous" && (
              <span className="shrink-0 rounded-full border border-[var(--atlas-status-warn)]/35 bg-[var(--atlas-status-warn-soft)] px-2 py-0.5 font-mono text-[10px] font-medium uppercase tracking-wider text-[var(--atlas-status-warn)]">
                Safety policies enforced
              </span>
            )}
          </div>

          {canReadMemories && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--atlas-border-subtle)] pt-2.5">
              <div>
                <p className="text-xs font-medium text-[var(--atlas-text-primary)]">
                  Use Memory &amp; Knowledge Context
                </p>
                <p className="text-[11px] text-[var(--atlas-text-muted)]">
                  Explicit opt-in: retrieves approved memories and indexed documents matching agent policy.
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={useMemory}
                aria-label="Use Memory and Knowledge Context"
                disabled={isBusy}
                onClick={handleMemoryToggle}
                className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition disabled:opacity-50 ${
                  useMemory
                    ? "border-[var(--atlas-accent-primary)] bg-[var(--atlas-accent-primary)]"
                    : "border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)]"
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition ${
                    useMemory ? "translate-x-4" : "translate-x-0.5"
                  }`}
                />
              </button>
            </div>
          )}
        </div>

        {/* Error & Recovery Feedback */}
        {error && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--atlas-status-danger)]/40 bg-[var(--atlas-status-danger-soft)] px-3.5 py-2.5 text-xs text-[var(--atlas-status-danger)]"
          >
            <span>{error}</span>
            {persistedTaskId ? (
              <span className="font-mono text-[11px] opacity-90">
                Mission saved — retrying will only rerun planning.
              </span>
            ) : (
              <span className="font-mono text-[11px] opacity-90">
                Idempotency key preserved — retrying will not duplicate this mission.
              </span>
            )}
          </div>
        )}

        <p className="text-[11px] leading-relaxed text-[var(--atlas-text-muted)]">
          Creates and plans your mission first. Execution starts only after you review the plan &mdash; high-risk steps always require explicit approval.
        </p>
      </form>
    </section>
  );
}
