import type { TaskStepItem } from "@atlas/shared-types";

export type MissionDagVisualStatus =
  | "pending"
  | "ready"
  | "awaiting_approval"
  | "running"
  | "completed"
  | "failed"
  | "blocked"
  | "skipped"
  | "cancelled"
  | "archived";

export type MissionDagEdgeTone =
  | "default"
  | "active"
  | "completed"
  | "warning"
  | "blocked";

export interface MissionDagNode {
  id: string;
  stepKey: string;
  stepOrder: number;
  title: string;
  description: string;
  agentSlug: string | null;
  agentVersion: number | null;
  agentVersionId: string | null;
  toolName: string;
  toolVersion: string;
  executionTarget: string | null;
  dependencies: string[];
  backendStatus: string;
  visualStatus: MissionDagVisualStatus;
  blockedBy: string[];
  waitingOnApprovalBy: string[];
  isHistorical: boolean;
  /** Original TaskStepItem when viewing the active revision; null for archived graph_json nodes. */
  step: TaskStepItem | null;
  layer: number;
  row: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MissionDagEdge {
  id: string;
  from: string;
  to: string;
  sourceX: number;
  sourceY: number;
  targetX: number;
  targetY: number;
  path: string;
  tone: MissionDagEdgeTone;
}

export interface MissionDagProgress {
  total: number;
  completed: number;
  running: number;
  awaitingApproval: number;
  failed: number;
  blocked: number;
  ready: number;
  pending: number;
  skipped: number;
  cancelled: number;
  percentComplete: number;
}

export interface MissionDagModel {
  nodes: MissionDagNode[];
  edges: MissionDagEdge[];
  layerCount: number;
  width: number;
  height: number;
  isHistorical: boolean;
  hasCycle: boolean;
  progress: MissionDagProgress | null;
  nodeByKey: Map<string, MissionDagNode>;
  parentsByKey: Map<string, string[]>;
  childrenByKey: Map<string, string[]>;
  blockedByMap: Map<string, string[]>;
}

export const DAG_NODE_WIDTH = 248;
export const DAG_NODE_HEIGHT = 118;
export const DAG_COL_GAP = 84;
export const DAG_ROW_GAP = 28;
export const DAG_PADDING = 36;

interface RawDraftNode {
  id: string;
  stepKey: string;
  stepOrder: number;
  title: string;
  description: string;
  agentSlug: string | null;
  agentVersion: number | null;
  agentVersionId: string | null;
  toolName: string;
  toolVersion: string;
  executionTarget: string | null;
  dependencies: string[];
  backendStatus: string;
  isHistorical: boolean;
  step: TaskStepItem | null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : null;
}

function asNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function normalizeVisualStatus(raw: string): MissionDagVisualStatus {
  switch (raw) {
    case "pending":
    case "ready":
    case "awaiting_approval":
    case "running":
    case "completed":
    case "failed":
    case "skipped":
    case "cancelled":
    case "archived":
      return raw;
    default:
      return "pending";
  }
}

function buildDraftFromLiveSteps(steps: readonly TaskStepItem[]): RawDraftNode[] {
  const ordered = [...steps].sort((a, b) => a.step_order - b.step_order);
  return ordered.map((step) => ({
    id: step.id,
    stepKey: step.step_key,
    stepOrder: step.step_order,
    title: step.title,
    description: step.description,
    agentSlug: null,
    agentVersion: null,
    agentVersionId: step.agent_version_id,
    toolName: step.tool_name,
    toolVersion: step.tool_version,
    executionTarget: step.execution_target ?? null,
    dependencies: Array.isArray(step.dependencies)
      ? Array.from(new Set(step.dependencies.filter((d) => typeof d === "string" && d.length > 0)))
      : [],
    backendStatus: step.status,
    isHistorical: false,
    step,
  }));
}

function buildDraftFromGraphJson(
  graphJson: Record<string, unknown> | null | undefined,
): RawDraftNode[] {
  if (!graphJson || !Array.isArray(graphJson.nodes)) {
    return [];
  }

  const edgeParents = new Map<string, string[]>();
  if (Array.isArray(graphJson.edges)) {
    for (const rawEdge of graphJson.edges) {
      if (!rawEdge || typeof rawEdge !== "object") continue;
      const edgeObj = rawEdge as Record<string, unknown>;
      const from = asString(edgeObj.from);
      const to = asString(edgeObj.to);
      if (!from || !to) continue;
      const list = edgeParents.get(to) ?? [];
      if (!list.includes(from)) list.push(from);
      edgeParents.set(to, list);
    }
  }

  const nodes: RawDraftNode[] = [];
  graphJson.nodes.forEach((rawNode, index) => {
    if (!rawNode || typeof rawNode !== "object") return;
    const obj = rawNode as Record<string, unknown>;
    const stepKey = asString(obj.step_key) ?? `step-${index + 1}`;
    const stepOrder = asNumber(obj.step_order, index + 1);
    const toolName = asString(obj.tool_name) ?? "tool";
    const toolVersion = asString(obj.tool_version) ?? "1.0.0";
    const agentSlug = asString(obj.agent_slug);
    const agentVersion =
      typeof obj.agent_version === "number" && Number.isFinite(obj.agent_version)
        ? obj.agent_version
        : null;
    const directDeps = Array.isArray(obj.dependencies)
      ? obj.dependencies.filter((d): d is string => typeof d === "string" && d.trim().length > 0)
      : [];
    const mergedDeps = Array.from(
      new Set([...directDeps, ...(edgeParents.get(stepKey) ?? [])]),
    );

    nodes.push({
      id: `archived-${stepKey}`,
      stepKey,
      stepOrder,
      title: asString(obj.title) ?? stepKey.replace(/[-_]+/g, " "),
      description: asString(obj.description) ?? "",
      agentSlug,
      agentVersion,
      agentVersionId: asString(obj.agent_version_id),
      toolName,
      toolVersion,
      executionTarget:
        asString(obj.resolved_target) ?? asString(obj.execution_target),
      dependencies: mergedDeps,
      backendStatus: "archived",
      isHistorical: true,
      step: null,
    });
  });

  return nodes.sort((a, b) => a.stepOrder - b.stepOrder);
}

/**
 * Deterministic, O(V + E), zero-truncation Mission DAG builder.
 * Supports multi-root parallel branches, fan-out/fan-in diamonds, derived blocked states
 * (live revisions only), and strictly read-only archived revisions from `plan.graph_json`.
 */
export function buildMissionDag(
  steps: readonly TaskStepItem[],
  graphJson?: Record<string, unknown> | null,
  options?: { isHistorical?: boolean },
): MissionDagModel {
  const useHistorical =
    Boolean(options?.isHistorical) ||
    (steps.length === 0 && Array.isArray(graphJson?.nodes) && graphJson.nodes.length > 0);

  const drafts = useHistorical
    ? buildDraftFromGraphJson(graphJson)
    : buildDraftFromLiveSteps(steps);

  if (drafts.length === 0) {
    return {
      nodes: [],
      edges: [],
      layerCount: 0,
      width: 0,
      height: 0,
      isHistorical: useHistorical,
      hasCycle: false,
      progress: useHistorical ? null : {
        total: 0,
        completed: 0,
        running: 0,
        awaitingApproval: 0,
        failed: 0,
        blocked: 0,
        ready: 0,
        pending: 0,
        skipped: 0,
        cancelled: 0,
        percentComplete: 0,
      },
      nodeByKey: new Map(),
      parentsByKey: new Map(),
      childrenByKey: new Map(),
      blockedByMap: new Map(),
    };
  }

  // Enrich live nodes with agent_slug / agent_version from plan.graph_json if available (read-only metadata)
  const graphMetaByKey = new Map<string, { agentSlug: string | null; agentVersion: number | null }>();
  if (!useHistorical && graphJson && Array.isArray(graphJson.nodes)) {
    for (const rawNode of graphJson.nodes) {
      if (!rawNode || typeof rawNode !== "object") continue;
      const obj = rawNode as Record<string, unknown>;
      const key = asString(obj.step_key);
      if (!key) continue;
      graphMetaByKey.set(key, {
        agentSlug: asString(obj.agent_slug),
        agentVersion:
          typeof obj.agent_version === "number" && Number.isFinite(obj.agent_version)
            ? obj.agent_version
            : null,
      });
    }
  }

  const draftByKey = new Map<string, RawDraftNode>();
  for (const draft of drafts) {
    if (!draft.agentSlug) {
      const meta = graphMetaByKey.get(draft.stepKey);
      if (meta) {
        draft.agentSlug = meta.agentSlug;
        draft.agentVersion = meta.agentVersion;
      }
    }
    draftByKey.set(draft.stepKey, draft);
  }

  // Build validated adjacency lists strictly from real dependencies present in this plan.
  const parentsByKey = new Map<string, string[]>();
  const childrenByKey = new Map<string, string[]>();
  const inDegree = new Map<string, number>();

  for (const draft of drafts) {
    parentsByKey.set(draft.stepKey, []);
    childrenByKey.set(draft.stepKey, []);
    inDegree.set(draft.stepKey, 0);
  }

  for (const draft of drafts) {
    const validParents: string[] = [];
    const seen = new Set<string>();
    for (const dep of draft.dependencies) {
      if (dep === draft.stepKey || seen.has(dep) || !draftByKey.has(dep)) {
        continue;
      }
      seen.add(dep);
      validParents.push(dep);
      childrenByKey.get(dep)!.push(draft.stepKey);
    }
    parentsByKey.set(draft.stepKey, validParents);
    inDegree.set(draft.stepKey, validParents.length);
  }

  // Kahn's topological sort + longest-path layering
  const queue: string[] = [];
  for (const draft of drafts) {
    if (inDegree.get(draft.stepKey) === 0) {
      queue.push(draft.stepKey);
    }
  }

  const layerByKey = new Map<string, number>();
  const topoOrder: string[] = [];
  let qIdx = 0;

  while (qIdx < queue.length) {
    const key = queue[qIdx++];
    topoOrder.push(key);
    const currentLayer = layerByKey.get(key) ?? 0;
    const children = childrenByKey.get(key) ?? [];
    for (const childKey of children) {
      const prevLayer = layerByKey.get(childKey) ?? 0;
      if (currentLayer + 1 > prevLayer) {
        layerByKey.set(childKey, currentLayer + 1);
      }
      const nextDeg = (inDegree.get(childKey) ?? 0) - 1;
      inDegree.set(childKey, nextDeg);
      if (nextDeg === 0) {
        queue.push(childKey);
      }
    }
  }

  const hasCycle = topoOrder.length < drafts.length;
  if (hasCycle) {
    // Defensive placement so cycled nodes are still visible without infinite loops.
    const maxLayer = Array.from(layerByKey.values()).reduce((m, v) => Math.max(m, v), 0);
    for (const draft of drafts) {
      if (!layerByKey.has(draft.stepKey)) {
        layerByKey.set(draft.stepKey, maxLayer + 1);
        topoOrder.push(draft.stepKey);
      }
    }
  }

  // Group nodes by topological layer
  const layers: string[][] = [];
  for (const draft of drafts) {
    const layer = layerByKey.get(draft.stepKey) ?? 0;
    while (layers.length <= layer) layers.push([]);
    layers[layer].push(draft.stepKey);
  }

  // Initial order within each layer by stepOrder for stability
  for (const layer of layers) {
    layer.sort((a, b) => draftByKey.get(a)!.stepOrder - draftByKey.get(b)!.stepOrder);
  }

  // Barycenter edge-crossing minimization (forward + backward pass)
  const indexInLayer = (key: string): number => {
    const layer = layers[layerByKey.get(key) ?? 0] ?? [];
    return layer.indexOf(key);
  };

  for (let pass = 0; pass < 2; pass += 1) {
    for (let l = 1; l < layers.length; l += 1) {
      layers[l].sort((a, b) => {
        const pA = parentsByKey.get(a) ?? [];
        const pB = parentsByKey.get(b) ?? [];
        const avgA =
          pA.length > 0
            ? pA.reduce((s, k) => s + indexInLayer(k), 0) / pA.length
            : indexInLayer(a);
        const avgB =
          pB.length > 0
            ? pB.reduce((s, k) => s + indexInLayer(k), 0) / pB.length
            : indexInLayer(b);
        if (avgA !== avgB) return avgA - avgB;
        return draftByKey.get(a)!.stepOrder - draftByKey.get(b)!.stepOrder;
      });
    }
    for (let l = layers.length - 2; l >= 0; l -= 1) {
      layers[l].sort((a, b) => {
        const cA = childrenByKey.get(a) ?? [];
        const cB = childrenByKey.get(b) ?? [];
        const avgA =
          cA.length > 0
            ? cA.reduce((s, k) => s + indexInLayer(k), 0) / cA.length
            : indexInLayer(a);
        const avgB =
          cB.length > 0
            ? cB.reduce((s, k) => s + indexInLayer(k), 0) / cB.length
            : indexInLayer(b);
        if (avgA !== avgB) return avgA - avgB;
        return draftByKey.get(a)!.stepOrder - draftByKey.get(b)!.stepOrder;
      });
    }
  }

  // Derive blocked & approval-waiting ancestors in topological order (live mode only)
  const failedOrCancelledAncestors = new Map<string, Set<string>>();
  const awaitingApprovalAncestors = new Map<string, Set<string>>();
  const blockedByMap = new Map<string, string[]>();

  if (!useHistorical) {
    for (const key of topoOrder) {
      const parents = parentsByKey.get(key) ?? [];
      const failAnc = new Set<string>();
      const waitAnc = new Set<string>();

      for (const pKey of parents) {
        const pStatus = draftByKey.get(pKey)!.backendStatus;
        if (pStatus === "failed" || pStatus === "cancelled") {
          failAnc.add(pKey);
        } else if (pStatus === "awaiting_approval") {
          waitAnc.add(pKey);
        }
        const upFail = failedOrCancelledAncestors.get(pKey);
        if (upFail) upFail.forEach((k) => failAnc.add(k));
        const upWait = awaitingApprovalAncestors.get(pKey);
        if (upWait) upWait.forEach((k) => waitAnc.add(k));
      }

      failedOrCancelledAncestors.set(key, failAnc);
      awaitingApprovalAncestors.set(key, waitAnc);
    }
  }

  // Compute coordinates with vertically centered layers
  const maxRows = layers.reduce((max, arr) => Math.max(max, arr.length), 1);
  const innerHeight =
    maxRows * DAG_NODE_HEIGHT + Math.max(0, maxRows - 1) * DAG_ROW_GAP;
  const totalWidth =
    DAG_PADDING * 2 +
    layers.length * DAG_NODE_WIDTH +
    Math.max(0, layers.length - 1) * DAG_COL_GAP;
  const totalHeight = DAG_PADDING * 2 + innerHeight;

  const nodes: MissionDagNode[] = [];
  const nodeByKey = new Map<string, MissionDagNode>();

  layers.forEach((layerKeys, layerIdx) => {
    const layerHeight =
      layerKeys.length * DAG_NODE_HEIGHT +
      Math.max(0, layerKeys.length - 1) * DAG_ROW_GAP;
    const startY = DAG_PADDING + Math.round((innerHeight - layerHeight) / 2);
    const x = DAG_PADDING + layerIdx * (DAG_NODE_WIDTH + DAG_COL_GAP);

    layerKeys.forEach((key, rowIdx) => {
      const draft = draftByKey.get(key)!;
      const y = startY + rowIdx * (DAG_NODE_HEIGHT + DAG_ROW_GAP);

      const failAnc = failedOrCancelledAncestors.get(key);
      const waitAnc = awaitingApprovalAncestors.get(key);
      const blockedBy =
        !useHistorical && draft.backendStatus === "pending" && failAnc && failAnc.size > 0
          ? Array.from(failAnc)
          : [];
      const waitingOnApprovalBy =
        !useHistorical &&
        draft.backendStatus === "pending" &&
        blockedBy.length === 0 &&
        waitAnc &&
        waitAnc.size > 0
          ? Array.from(waitAnc)
          : [];

      const visualStatus: MissionDagVisualStatus = useHistorical
        ? "archived"
        : blockedBy.length > 0
          ? "blocked"
          : normalizeVisualStatus(draft.backendStatus);

      if (blockedBy.length > 0) {
        blockedByMap.set(key, blockedBy);
      }

      const node: MissionDagNode = {
        id: draft.id,
        stepKey: draft.stepKey,
        stepOrder: draft.stepOrder,
        title: draft.title,
        description: draft.description,
        agentSlug: draft.agentSlug,
        agentVersion: draft.agentVersion,
        agentVersionId: draft.agentVersionId,
        toolName: draft.toolName,
        toolVersion: draft.toolVersion,
        executionTarget: draft.executionTarget,
        dependencies: parentsByKey.get(key) ?? [],
        backendStatus: draft.backendStatus,
        visualStatus,
        blockedBy,
        waitingOnApprovalBy,
        isHistorical: draft.isHistorical,
        step: draft.step,
        layer: layerIdx,
        row: rowIdx,
        x,
        y,
        width: DAG_NODE_WIDTH,
        height: DAG_NODE_HEIGHT,
      };
      nodes.push(node);
      nodeByKey.set(key, node);
    });
  });

  // Build smooth horizontal cubic-Bezier edges from exact validated dependencies
  const edges: MissionDagEdge[] = [];
  for (const node of nodes) {
    for (const parentKey of node.dependencies) {
      const parent = nodeByKey.get(parentKey);
      if (!parent) continue;
      const sourceX = parent.x + parent.width;
      const sourceY = parent.y + parent.height / 2;
      const targetX = node.x;
      const targetY = node.y + node.height / 2;
      const dx = Math.max(40, Math.abs(targetX - sourceX) * 0.5);
      const path = `M ${sourceX} ${sourceY} C ${sourceX + dx} ${sourceY}, ${targetX - dx} ${targetY}, ${targetX} ${targetY}`;

      let tone: MissionDagEdgeTone = "default";
      if (!useHistorical) {
        if (
          node.visualStatus === "blocked" &&
          (parent.visualStatus === "failed" ||
            parent.visualStatus === "cancelled" ||
            parent.visualStatus === "blocked")
        ) {
          tone = "blocked";
        } else if (
          parent.visualStatus === "awaiting_approval" ||
          node.visualStatus === "awaiting_approval"
        ) {
          tone = "warning";
        } else if (node.visualStatus === "running" || parent.visualStatus === "running") {
          tone = "active";
        } else if (
          parent.visualStatus === "completed" &&
          (node.visualStatus === "completed" || node.visualStatus === "ready")
        ) {
          tone = "completed";
        }
      }

      edges.push({
        id: `${parent.stepKey}->${node.stepKey}`,
        from: parent.stepKey,
        to: node.stepKey,
        sourceX,
        sourceY,
        targetX,
        targetY,
        path,
        tone,
      });
    }
  }

  let progress: MissionDagProgress | null = null;
  if (!useHistorical) {
    const counts: MissionDagProgress = {
      total: nodes.length,
      completed: 0,
      running: 0,
      awaitingApproval: 0,
      failed: 0,
      blocked: 0,
      ready: 0,
      pending: 0,
      skipped: 0,
      cancelled: 0,
      percentComplete: 0,
    };
    for (const node of nodes) {
      switch (node.visualStatus) {
        case "completed":
          counts.completed += 1;
          break;
        case "running":
          counts.running += 1;
          break;
        case "awaiting_approval":
          counts.awaitingApproval += 1;
          break;
        case "failed":
          counts.failed += 1;
          break;
        case "blocked":
          counts.blocked += 1;
          break;
        case "ready":
          counts.ready += 1;
          break;
        case "skipped":
          counts.skipped += 1;
          break;
        case "cancelled":
          counts.cancelled += 1;
          break;
        default:
          counts.pending += 1;
          break;
      }
    }
    counts.percentComplete =
      counts.total > 0 ? Math.round((counts.completed / counts.total) * 100) : 0;
    progress = counts;
  }

  return {
    nodes,
    edges,
    layerCount: layers.length,
    width: totalWidth,
    height: totalHeight,
    isHistorical: useHistorical,
    hasCycle,
    progress,
    nodeByKey,
    parentsByKey,
    childrenByKey,
    blockedByMap,
  };
}
