"use client";

import { useMemo, useState } from "react";
import type {
  AgentItem,
  TaskStepItem,
  ToolDefinitionItem,
} from "@atlas/shared-types";
import { buildMissionDag } from "@/lib/mission-dag";
import { MissionDagCanvas } from "./MissionDagCanvas";
import { MissionNodeInspector } from "./MissionNodeInspector";

export function StepDependencyView({
  steps,
  graphJson,
  isHistorical = false,
  selectedStepKey: controlledSelectedKey,
  onSelectStep: controlledOnSelect,
  agentsByVersionId,
  toolsByName,
}: {
  steps: readonly TaskStepItem[];
  graphJson?: Record<string, unknown> | null;
  isHistorical?: boolean;
  selectedStepKey?: string | null;
  onSelectStep?: (stepKey: string) => void;
  agentsByVersionId?: ReadonlyMap<string, { agent: AgentItem; version: number }>;
  toolsByName?: ReadonlyMap<string, ToolDefinitionItem>;
}) {
  const dag = useMemo(
    () => buildMissionDag(steps, graphJson, { isHistorical }),
    [graphJson, isHistorical, steps],
  );

  const [internalSelectedKey, setInternalSelectedKey] = useState<string | null>(
    null,
  );
  const effectiveSelectedKey =
    controlledSelectedKey !== undefined
      ? controlledSelectedKey
      : internalSelectedKey;

  const handleSelect = (stepKey: string) => {
    if (controlledOnSelect) {
      controlledOnSelect(stepKey);
    } else {
      setInternalSelectedKey(stepKey);
    }
  };

  const resolvedSelectedNode = useMemo(() => {
    if (effectiveSelectedKey) {
      const found = dag.nodeByKey.get(effectiveSelectedKey);
      if (found) return found;
    }
    return (
      dag.nodes.find((n) => n.visualStatus === "failed") ??
      dag.nodes.find((n) => n.visualStatus === "awaiting_approval") ??
      dag.nodes.find((n) => n.visualStatus === "running") ??
      dag.nodes.find((n) => n.visualStatus === "ready") ??
      dag.nodes[0] ??
      null
    );
  }, [dag.nodeByKey, dag.nodes, effectiveSelectedKey]);

  if (dag.nodes.length === 0) {
    return null;
  }

  return (
    <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
      <div className="min-w-0 xl:col-span-8">
        <MissionDagCanvas
          dag={dag}
          selectedStepKey={resolvedSelectedNode?.stepKey ?? null}
          onSelectStep={handleSelect}
          agentsByVersionId={agentsByVersionId}
          toolsByName={toolsByName}
        />
      </div>
      <div className="min-w-0 xl:col-span-4">
        <MissionNodeInspector
          dag={dag}
          node={resolvedSelectedNode}
          onSelectStep={handleSelect}
          agentsByVersionId={agentsByVersionId}
          toolsByName={toolsByName}
        />
      </div>
    </div>
  );
}
