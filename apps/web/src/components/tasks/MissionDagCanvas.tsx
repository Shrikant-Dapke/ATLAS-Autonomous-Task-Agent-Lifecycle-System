"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
} from "react";
import type {
  AgentItem,
  ToolDefinitionItem,
} from "@atlas/shared-types";
import type {
  MissionDagEdgeTone,
  MissionDagModel,
  MissionDagNode,
  MissionDagVisualStatus,
} from "@/lib/mission-dag";

const MIN_ZOOM = 0.35;
const MAX_ZOOM = 1.85;
const ZOOM_STEP = 0.15;

const NODE_STATUS_STYLE: Record<
  MissionDagVisualStatus,
  {
    label: string;
    border: string;
    badge: string;
    dot: string;
    pulse?: boolean;
  }
> = {
  pending: {
    label: "Pending",
    border: "border-[var(--atlas-border-strong)]",
    badge: "bg-[var(--atlas-bg-elevated)] text-[var(--atlas-text-secondary)]",
    dot: "bg-[var(--atlas-text-muted)]",
  },
  ready: {
    label: "Ready",
    border: "border-[var(--atlas-accent-primary)]/45",
    badge: "bg-[var(--atlas-accent-primary-soft)] text-[var(--atlas-accent-primary)]",
    dot: "bg-[var(--atlas-accent-primary)]",
  },
  awaiting_approval: {
    label: "Approval",
    border: "border-[var(--atlas-status-warn)]/60",
    badge: "bg-[var(--atlas-status-warn-soft)] text-[var(--atlas-status-warn)]",
    dot: "bg-[var(--atlas-status-warn)]",
  },
  running: {
    label: "Running",
    border: "border-[var(--atlas-accent-primary)]",
    badge: "bg-[var(--atlas-accent-primary-soft)] text-[var(--atlas-accent-primary)]",
    dot: "bg-[var(--atlas-accent-primary)]",
    pulse: true,
  },
  completed: {
    label: "Completed",
    border: "border-[var(--atlas-status-ok)]/50",
    badge: "bg-[var(--atlas-status-ok-soft)] text-[var(--atlas-status-ok)]",
    dot: "bg-[var(--atlas-status-ok)]",
  },
  failed: {
    label: "Failed",
    border: "border-[var(--atlas-status-danger)]",
    badge: "bg-[var(--atlas-status-danger-soft)] text-[var(--atlas-status-danger)]",
    dot: "bg-[var(--atlas-status-danger)]",
  },
  blocked: {
    label: "Blocked",
    border: "border-[var(--atlas-status-high)]/75 border-dashed",
    badge: "bg-[var(--atlas-status-high-soft)] text-[var(--atlas-status-high)]",
    dot: "bg-[var(--atlas-status-high)]",
  },
  skipped: {
    label: "Skipped",
    border: "border-[var(--atlas-border-subtle)] border-dashed",
    badge: "bg-[var(--atlas-bg-elevated)] text-[var(--atlas-text-muted)]",
    dot: "bg-[var(--atlas-text-muted)]",
  },
  cancelled: {
    label: "Cancelled",
    border: "border-[var(--atlas-border-subtle)]",
    badge: "bg-[var(--atlas-bg-elevated)] text-[var(--atlas-text-muted)]",
    dot: "bg-[var(--atlas-text-muted)]",
  },
  archived: {
    label: "Archived",
    border: "border-[var(--atlas-border-subtle)] border-dashed",
    badge: "bg-[var(--atlas-bg-elevated)] text-[var(--atlas-text-muted)]",
    dot: "bg-[var(--atlas-text-muted)]",
  },
};

const EDGE_STROKE_BY_TONE: Record<MissionDagEdgeTone, string> = {
  default: "var(--atlas-border-strong)",
  active: "var(--atlas-accent-primary)",
  completed: "var(--atlas-status-ok)",
  warning: "var(--atlas-status-warn)",
  blocked: "var(--atlas-status-danger)",
};

function clampZoom(value: number): number {
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(value * 100) / 100));
}

function buildNodeAriaLabel(node: MissionDagNode): string {
  const style = NODE_STATUS_STYLE[node.visualStatus];
  const parts = [`Step ${node.stepOrder}: ${node.title}`, `Status: ${style.label}`];
  if (node.blockedBy.length > 0) {
    parts.push(`Blocked by ${node.blockedBy.join(", ")}`);
  } else if (node.dependencies.length > 0) {
    parts.push(`Depends on ${node.dependencies.join(", ")}`);
  } else {
    parts.push("Root step");
  }
  parts.push(`Tool: ${node.toolName}`);
  return parts.join(". ");
}

export function MissionDagCanvas({
  dag,
  selectedStepKey,
  onSelectStep,
  agentsByVersionId,
  toolsByName,
}: {
  dag: MissionDagModel;
  selectedStepKey: string | null;
  onSelectStep: (stepKey: string) => void;
  agentsByVersionId?: ReadonlyMap<string, { agent: AgentItem; version: number }>;
  toolsByName?: ReadonlyMap<string, ToolDefinitionItem>;
}) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{
    startX: number;
    startY: number;
    originX: number;
    originY: number;
  } | null>(null);

  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);

  const fitToView = useCallback(() => {
    const el = viewportRef.current;
    if (!el || dag.width <= 0 || dag.height <= 0) {
      setZoom(1);
      setPan({ x: 0, y: 0 });
      return;
    }
    const vw = el.clientWidth || 720;
    const vh = el.clientHeight || 380;
    const scaleX = vw / dag.width;
    const scaleY = vh / dag.height;
    const nextZoom = clampZoom(Math.min(scaleX, scaleY, 1));
    const offsetX = Math.round((vw - dag.width * nextZoom) / 2);
    const offsetY = Math.round((vh - dag.height * nextZoom) / 2);
    setZoom(nextZoom);
    setPan({ x: Math.max(0, offsetX), y: Math.max(0, offsetY) });
  }, [dag.height, dag.width]);

  // Fit graph when DAG geometry changes (keeps large & diamond DAGs framed immediately).
  useEffect(() => {
    fitToView();
  }, [fitToView, dag.nodes.length, dag.edges.length]);

  // Related nodes & edges for selection emphasis (O(1) lookup).
  const related = useMemo(() => {
    const nodeKeys = new Set<string>();
    const edgeIds = new Set<string>();
    if (!selectedStepKey) return { nodeKeys, edgeIds };
    nodeKeys.add(selectedStepKey);
    const parents = dag.parentsByKey.get(selectedStepKey) ?? [];
    const children = dag.childrenByKey.get(selectedStepKey) ?? [];
    for (const p of parents) {
      nodeKeys.add(p);
      edgeIds.add(`${p}->${selectedStepKey}`);
    }
    for (const c of children) {
      nodeKeys.add(c);
      edgeIds.add(`${selectedStepKey}->${c}`);
    }
    return { nodeKeys, edgeIds };
  }, [dag.childrenByKey, dag.parentsByKey, selectedStepKey]);

  const presentStatuses = useMemo(() => {
    const seen = new Set<MissionDagVisualStatus>();
    for (const node of dag.nodes) seen.add(node.visualStatus);
    return Array.from(seen);
  }, [dag.nodes]);

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    // Only pan when dragging background viewport (not buttons).
    if ((event.target as HTMLElement).closest("button")) return;
    dragRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      originX: pan.x,
      originY: pan.y,
    };
    setIsDragging(true);
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    setPan({
      x: drag.originX + (event.clientX - drag.startX),
      y: drag.originY + (event.clientY - drag.startY),
    });
  };

  const handlePointerUp = () => {
    dragRef.current = null;
    setIsDragging(false);
  };

  const handleWheel = (event: ReactWheelEvent<HTMLDivElement>) => {
    if (!(event.ctrlKey || event.metaKey)) return;
    event.preventDefault();
    const delta = event.deltaY < 0 ? ZOOM_STEP : -ZOOM_STEP;
    setZoom((prev) => clampZoom(prev + delta));
  };

  const handleNodeKeyDown = (
    event: ReactKeyboardEvent<HTMLButtonElement>,
    index: number,
  ) => {
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      event.preventDefault();
      const next = dag.nodes[(index + 1) % dag.nodes.length];
      if (next) onSelectStep(next.stepKey);
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      event.preventDefault();
      const prev = dag.nodes[(index - 1 + dag.nodes.length) % dag.nodes.length];
      if (prev) onSelectStep(prev.stepKey);
    }
  };

  if (dag.nodes.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)]/50 px-5 py-8 text-center text-xs text-[var(--atlas-text-muted)]">
        No DAG nodes recorded for this plan revision.
      </div>
    );
  }

  const viewportHeight = Math.min(540, Math.max(260, dag.height + 24));
  const failedCount = dag.progress?.failed ?? 0;
  const blockedCount = dag.progress?.blocked ?? 0;

  return (
    <div className="space-y-3" aria-label="Mission DAG workspace">
      {dag.isHistorical && (
        <div
          role="status"
          className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-elevated)]/70 px-3.5 py-2 text-xs text-[var(--atlas-text-secondary)]"
        >
          Read-only archived plan revision &mdash; live execution statuses are shown only for the active revision.
        </div>
      )}

      {dag.hasCycle && (
        <div
          role="alert"
          className="rounded-lg border border-[var(--atlas-status-danger)]/45 bg-[var(--atlas-status-danger-soft)] px-3.5 py-2 text-xs text-[var(--atlas-status-danger)]"
        >
          Warning: this graph contains a cycle reference. Nodes are displayed defensively without hiding data.
        </div>
      )}

      {/* Interactive Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="font-mono text-[11px] font-semibold uppercase tracking-wider text-[var(--atlas-text-secondary)]">
            Mission DAG
          </span>
          <span className="rounded border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-elevated)] px-2 py-0.5 font-mono text-[10px] tabular-nums text-[var(--atlas-text-secondary)]">
            {dag.nodes.length} {dag.nodes.length === 1 ? "node" : "nodes"} &middot;{" "}
            {dag.edges.length} {dag.edges.length === 1 ? "edge" : "edges"} &middot;{" "}
            {dag.layerCount} {dag.layerCount === 1 ? "layer" : "layers"}
          </span>
          {failedCount > 0 && (
            <span className="rounded border border-[var(--atlas-status-danger)]/45 bg-[var(--atlas-status-danger-soft)] px-2 py-0.5 font-mono text-[10px] text-[var(--atlas-status-danger)]">
              {failedCount} failed
            </span>
          )}
          {blockedCount > 0 && (
            <span className="rounded border border-[var(--atlas-status-high)]/45 bg-[var(--atlas-status-high-soft)] px-2 py-0.5 font-mono text-[10px] text-[var(--atlas-status-high)]">
              {blockedCount} blocked
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5" role="toolbar" aria-label="DAG viewport controls">
          <button
            type="button"
            aria-label="Zoom out"
            onClick={() => setZoom((z) => clampZoom(z - ZOOM_STEP))}
            className="rounded-md border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-2 py-1 font-mono text-xs text-[var(--atlas-text-primary)] transition hover:border-[var(--atlas-accent-primary)]/40"
          >
            &minus;
          </button>
          <span
            aria-live="polite"
            className="min-w-[46px] text-center font-mono text-[11px] tabular-nums text-[var(--atlas-text-secondary)]"
          >
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            aria-label="Zoom in"
            onClick={() => setZoom((z) => clampZoom(z + ZOOM_STEP))}
            className="rounded-md border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-2 py-1 font-mono text-xs text-[var(--atlas-text-primary)] transition hover:border-[var(--atlas-accent-primary)]/40"
          >
            +
          </button>
          <button
            type="button"
            onClick={() => {
              setZoom(1);
              setPan({ x: 0, y: 0 });
            }}
            className="rounded-md border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-canvas)] px-2.5 py-1 text-[11px] font-medium text-[var(--atlas-text-secondary)] transition hover:text-[var(--atlas-text-primary)]"
          >
            Reset
          </button>
          <button
            type="button"
            onClick={fitToView}
            className="rounded-md border border-[var(--atlas-accent-primary)]/40 bg-[var(--atlas-accent-primary-soft)] px-2.5 py-1 text-[11px] font-medium text-[var(--atlas-accent-primary)] transition hover:brightness-110"
          >
            Fit to View
          </button>
        </div>
      </div>

      {/* Interactive Pan/Zoom Canvas */}
      <div
        ref={viewportRef}
        data-testid="mission-dag-viewport"
        style={{ height: `${viewportHeight}px` }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onWheel={handleWheel}
        className={`relative w-full overflow-hidden rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] ${
          isDragging ? "cursor-grabbing select-none" : "cursor-grab"
        }`}
      >
        {/* Subtle technical dot grid */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 opacity-35"
          style={{
            backgroundImage:
              "radial-gradient(var(--atlas-border-strong) 1px, transparent 1px)",
            backgroundSize: "20px 20px",
          }}
        />

        <div
          data-testid="mission-dag-world"
          style={{
            width: `${dag.width}px`,
            height: `${dag.height}px`,
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
            transformOrigin: "0 0",
          }}
          className="relative"
        >
          {/* Directed Cubic-Bezier Edge Layer */}
          <svg
            aria-hidden="true"
            width={dag.width}
            height={dag.height}
            viewBox={`0 0 ${dag.width} ${dag.height}`}
            className="pointer-events-none absolute inset-0"
          >
            <defs>
              {(["default", "active", "completed", "warning", "blocked"] as const).map(
                (tone) => (
                  <marker
                    key={tone}
                    id={`atlas-arrow-${tone}`}
                    viewBox="0 0 10 10"
                    refX="8.5"
                    refY="5"
                    markerWidth="6"
                    markerHeight="6"
                    orient="auto-start-reverse"
                  >
                    <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill={EDGE_STROKE_BY_TONE[tone]} />
                  </marker>
                ),
              )}
            </defs>

            {dag.edges.map((edge) => {
              const isRelated = related.edgeIds.has(edge.id);
              const dimmed = Boolean(selectedStepKey) && !isRelated;
              const stroke = EDGE_STROKE_BY_TONE[edge.tone];
              return (
                <path
                  key={edge.id}
                  data-edge-id={edge.id}
                  data-edge-tone={edge.tone}
                  d={edge.path}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={isRelated ? 2.6 : edge.tone === "blocked" ? 2.2 : 1.75}
                  strokeDasharray={edge.tone === "blocked" ? "6 4" : undefined}
                  strokeOpacity={dimmed ? 0.25 : 0.92}
                  markerEnd={`url(#atlas-arrow-${edge.tone})`}
                />
              );
            })}
          </svg>

          {/* Interactive Node Cards */}
          {dag.nodes.map((node, index) => {
            const style = NODE_STATUS_STYLE[node.visualStatus];
            const isSelected = selectedStepKey === node.stepKey;
            const isDimmed =
              Boolean(selectedStepKey) &&
              !isSelected &&
              !related.nodeKeys.has(node.stepKey);

            const matchedAgent = node.agentVersionId
              ? agentsByVersionId?.get(node.agentVersionId)
              : undefined;
            const agentLabel =
              matchedAgent?.agent.name ??
              (node.agentSlug ? node.agentSlug.replace(/[-_]+/g, " ") : null);
            const toolMeta = toolsByName?.get(node.toolName);
            const target = node.executionTarget ?? toolMeta?.default_target ?? null;

            return (
              <button
                key={node.id}
                type="button"
                data-node-key={node.stepKey}
                data-node-layer={node.layer}
                data-node-status={node.visualStatus}
                aria-pressed={isSelected}
                aria-label={buildNodeAriaLabel(node)}
                title={`${node.title} (${node.stepKey}) — ${style.label}`}
                onClick={() => onSelectStep(node.stepKey)}
                onKeyDown={(e) => handleNodeKeyDown(e, index)}
                style={{
                  left: `${node.x}px`,
                  top: `${node.y}px`,
                  width: `${node.width}px`,
                  height: `${node.height}px`,
                }}
                className={`absolute flex flex-col justify-between rounded-xl border bg-[var(--atlas-bg-surface)] p-3 text-left transition ${style.border} ${
                  isSelected
                    ? "ring-2 ring-[var(--atlas-accent-primary)] shadow-[var(--atlas-shadow-elevated)]"
                    : "hover:border-[var(--atlas-accent-primary)]/70"
                } ${isDimmed ? "opacity-55" : "opacity-100"}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-mono text-[10px] text-[var(--atlas-text-muted)]">
                    Step {node.stepOrder} &middot; {node.stepKey}
                  </span>
                  <span
                    className={`inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 font-mono text-[10px] font-medium ${style.badge}`}
                  >
                    <span
                      aria-hidden="true"
                      className={`h-1.5 w-1.5 rounded-full ${style.dot} ${
                        style.pulse ? "animate-pulse" : ""
                      }`}
                    />
                    {style.label}
                  </span>
                </div>

                <p className="line-clamp-2 text-xs font-semibold leading-snug text-[var(--atlas-text-primary)]">
                  {node.title}
                </p>

                <div className="flex items-center justify-between gap-1.5">
                  <span className="truncate font-mono text-[10px] text-[var(--atlas-accent-primary)]">
                    {node.toolName}
                  </span>
                  {node.blockedBy.length > 0 ? (
                    <span className="shrink-0 truncate font-mono text-[10px] text-[var(--atlas-status-high)]">
                      by {node.blockedBy[0]}
                    </span>
                  ) : agentLabel ? (
                    <span className="shrink-0 truncate rounded bg-[var(--atlas-accent-ai-soft)] px-1.5 py-0.5 font-mono text-[9px] capitalize text-[var(--atlas-accent-ai)]">
                      {agentLabel}
                    </span>
                  ) : target ? (
                    <span className="shrink-0 truncate rounded bg-[var(--atlas-bg-elevated)] px-1.5 py-0.5 font-mono text-[9px] text-[var(--atlas-text-muted)]">
                      {target}
                    </span>
                  ) : null}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Status Legend */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--atlas-text-muted)]">
        <div className="flex flex-wrap items-center gap-3">
          {presentStatuses.map((status) => {
            const style = NODE_STATUS_STYLE[status];
            return (
              <span key={status} className="inline-flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className={`h-2 w-2 rounded-full ${style.dot}`}
                />
                <span>{style.label}</span>
              </span>
            );
          })}
        </div>
        <span className="font-mono text-[10px]">
          Drag canvas to pan &middot; Ctrl/Cmd+Scroll to zoom &middot; Arrow keys to navigate
        </span>
      </div>
    </div>
  );
}
