// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import type { ReactNode } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ApprovalItem,
  TaskEventItem,
  TaskStepItem,
  TaskSummary,
} from "@atlas/shared-types";
import { buildMissionDag } from "../../src/lib/mission-dag";
import { formatTaskEvent } from "../../src/lib/task-events-format";
import {
  FailureRecoveryCard,
  InlineApprovalGate,
  IntentBriefCard,
  MissionDagCanvas,
  StepDependencyView,
  TaskBuilderForm,
  TaskTimeline,
} from "../../src/components/tasks";

const mockUseAuth = vi.fn();

vi.mock("@/lib/auth-context", () => ({
  useAuth: () => mockUseAuth(),
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    prefetch: _prefetch,
    ...rest
  }: {
    href: string;
    children: ReactNode;
    prefetch?: boolean;
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
  }),
  useSearchParams: () => new URLSearchParams(),
}));

function makeStep(
  stepKey: string,
  stepOrder: number,
  dependencies: string[] = [],
  overrides: Partial<TaskStepItem> = {},
): TaskStepItem {
  return {
    id: `step-id-${stepKey}`,
    plan_id: "plan-1",
    task_id: "task-1",
    user_id: "user-owner",
    step_key: stepKey,
    step_order: stepOrder,
    title: `Title ${stepKey}`,
    description: `Description for ${stepKey}`,
    agent_version_id: "agv-1",
    tool_name: "data.csv_analyze",
    tool_version: "1.0.0",
    execution_target: "sandbox_python",
    dependencies,
    expected_output: "Structured summary",
    verification_criteria: {},
    constraints_json: {},
    input_hash: "a".repeat(64),
    input_redacted_json: { sample: true },
    input_purged_at: null,
    output_json: null,
    error_json: null,
    status: "pending",
    latest_execution_id: null,
    attempt: 0,
    max_retries: 2,
    started_at: null,
    finished_at: null,
    created_at: "2026-12-21T06:00:00Z",
    updated_at: "2026-12-21T06:00:00Z",
    ...overrides,
  };
}

function makeTask(overrides: Partial<TaskSummary> = {}): TaskSummary {
  return {
    id: "task-1",
    user_id: "user-owner",
    conversation_id: null,
    title: "Diamond Pipeline",
    objective: "Run parallel branches and merge",
    status: "running",
    priority: 0,
    autonomy_level: "assisted",
    data_classification: "internal",
    execution_preferences_json: {},
    intent_json: null,
    current_plan_id: "plan-1",
    result_json: null,
    error_json: null,
    retry_count: 0,
    max_retries: 2,
    replan_count: 0,
    max_replans: 2,
    idempotency_key: null,
    started_at: "2026-12-21T06:00:00Z",
    finished_at: null,
    created_at: "2026-12-21T06:00:00Z",
    updated_at: "2026-12-21T06:01:00Z",
    ...overrides,
  };
}

function makeApproval(overrides: Partial<ApprovalItem> = {}): ApprovalItem {
  return {
    id: "appr-1",
    execution_id: "exec-1",
    user_id: "user-owner",
    request_sequence: 1,
    action_hash: "f".repeat(64),
    action_summary_json: {
      tool_name: "terminal.execute",
      tool_version: "1.0.0",
      resolved_target: "sandbox_terminal",
      data_classification: "internal",
    },
    risk_class: "medium",
    status: "pending",
    requested_at: "2026-12-21T06:00:00Z",
    expires_at: new Date(Date.now() + 20 * 60 * 1000).toISOString(),
    decided_at: null,
    decided_by: null,
    decision_reason: null,
    consumed_at: null,
    consumed_by_attempt: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

describe("buildMissionDag (pure topological engine)", () => {
  it("lays out multi-root parallel and diamond fan-out/fan-in graphs accurately with zero fake edges", () => {
    const steps = [
      makeStep("root_a", 1, [], { status: "completed" }),
      makeStep("root_b", 2, [], { status: "completed" }),
      makeStep("branch_a", 3, ["root_a"], { status: "running" }),
      makeStep("branch_b", 4, ["root_a", "root_b"], { status: "ready" }),
      makeStep("merge", 5, ["branch_a", "branch_b"], { status: "pending" }),
    ];

    const dag = buildMissionDag(steps);

    expect(dag.isHistorical).toBe(false);
    expect(dag.hasCycle).toBe(false);
    expect(dag.layerCount).toBe(3);

    expect(dag.nodeByKey.get("root_a")?.layer).toBe(0);
    expect(dag.nodeByKey.get("root_b")?.layer).toBe(0);
    expect(dag.nodeByKey.get("branch_a")?.layer).toBe(1);
    expect(dag.nodeByKey.get("branch_b")?.layer).toBe(1);
    expect(dag.nodeByKey.get("merge")?.layer).toBe(2);

    // Exact edges only (no fake root_a -> root_b or branch_a -> branch_b edges!)
    const edgeIds = dag.edges.map((e) => e.id).sort();
    expect(edgeIds).toEqual([
      "branch_a->merge",
      "branch_b->merge",
      "root_a->branch_a",
      "root_a->branch_b",
      "root_b->branch_b",
    ]);
    expect(dag.progress).toMatchObject({
      total: 5,
      completed: 2,
      running: 1,
      ready: 1,
      pending: 1,
      blocked: 0,
      percentComplete: 40,
    });
  });

  it("derives transitive blocked state on downstream nodes without blocking unrelated parallel branches", () => {
    const steps = [
      makeStep("start", 1, [], { status: "completed" }),
      makeStep("branch_fail", 2, ["start"], { status: "failed" }),
      makeStep("branch_ok", 3, ["start"], { status: "running" }),
      makeStep("merge", 4, ["branch_fail", "branch_ok"], { status: "pending" }),
      makeStep("finalize", 5, ["merge"], { status: "pending" }),
    ];

    const dag = buildMissionDag(steps);

    expect(dag.nodeByKey.get("branch_fail")?.visualStatus).toBe("failed");
    expect(dag.nodeByKey.get("branch_ok")?.visualStatus).toBe("running");
    expect(dag.nodeByKey.get("merge")?.visualStatus).toBe("blocked");
    expect(dag.nodeByKey.get("merge")?.blockedBy).toEqual(["branch_fail"]);
    expect(dag.nodeByKey.get("finalize")?.visualStatus).toBe("blocked");
    expect(dag.nodeByKey.get("finalize")?.blockedBy).toEqual(["branch_fail"]);

    const failEdge = dag.edges.find((e) => e.id === "branch_fail->merge");
    const okEdge = dag.edges.find((e) => e.id === "branch_ok->merge");
    expect(failEdge?.tone).toBe("blocked");
    expect(okEdge?.tone).toBe("active");
    expect(dag.progress?.failed).toBe(1);
    expect(dag.progress?.blocked).toBe(2);
  });

  it("renders historical plan revisions strictly read-only from graph_json with zero fabricated live status", () => {
    const graphJson = {
      nodes: [
        { step_key: "fetch", step_order: 1, agent_slug: "research", tool_name: "web.search", tool_version: "1.0.0", dependencies: [] },
        { step_key: "analyze", step_order: 2, agent_slug: "data-analyst", tool_name: "data.csv_analyze", tool_version: "1.0.0", dependencies: ["fetch"] },
      ],
      edges: [{ from: "fetch", to: "analyze" }],
    };

    const dag = buildMissionDag([], graphJson, { isHistorical: true });

    expect(dag.isHistorical).toBe(true);
    expect(dag.progress).toBeNull();
    expect(dag.nodes).toHaveLength(2);
    expect(dag.nodes.every((n) => n.visualStatus === "archived")).toBe(true);
    expect(dag.nodes.every((n) => n.backendStatus === "archived")).toBe(true);
    expect(dag.edges.map((e) => e.id)).toEqual(["fetch->analyze"]);
  });

  it("handles a 60-node branching DAG quickly with zero silent truncation", () => {
    const steps: TaskStepItem[] = [];
    const expectedEdges = [];
    // 6 layers × 10 nodes = 60 nodes, each non-root node depends on 2 upstream nodes -> 100 edges
    for (let layer = 0; layer < 6; layer += 1) {
      for (let i = 0; i < 10; i += 1) {
        const key = `l${layer}_n${i}`;
        const deps: string[] = [];
        if (layer > 0) {
          deps.push(`l${layer - 1}_n${i}`);
          deps.push(`l${layer - 1}_n${(i + 1) % 10}`);
          expectedEdges.push(...deps);
        }
        steps.push(makeStep(key, layer * 10 + i + 1, deps));
      }
    }

    const start = performance.now();
    const dag = buildMissionDag(steps);
    const elapsedMs = performance.now() - start;

    expect(elapsedMs).toBeLessThan(250);
    expect(dag.nodes).toHaveLength(60);
    expect(dag.edges).toHaveLength(expectedEdges.length);
    expect(dag.layerCount).toBe(6);

    const { container } = render(
      <MissionDagCanvas
        dag={dag}
        selectedStepKey={null}
        onSelectStep={vi.fn()}
      />,
    );
    expect(container.querySelectorAll("button[data-node-key]")).toHaveLength(60);
    expect(screen.getByText(/60 nodes · 100 edges · 6 layers/i)).toBeInTheDocument();
  });
});

describe("Mission DAG UI, Inspector, IntentBriefCard & FailureRecoveryCard", () => {
  it("supports zoom controls, node selection, dependency jumps, and T12 XSS escaping", () => {
    const xss = "<script>alert(1)</script><img src=x onerror=alert(1)>";
    const steps = [
      makeStep("fetch", 1, [], { title: `Fetch ${xss}`, status: "completed" }),
      makeStep("branch_a", 2, ["fetch"], { status: "failed", error_json: { msg: xss } }),
      makeStep("branch_b", 3, ["fetch"], { status: "completed" }),
      makeStep("merge", 4, ["branch_a", "branch_b"], { status: "pending" }),
    ];

    const { container } = render(<StepDependencyView steps={steps} />);

    // Zoom controls update readout
    expect(screen.getByText(/100%|9\d%|[3-9]\d%/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    expect(screen.getByText("100%")).toBeInTheDocument();

    // Failed step auto-selected in inspector; blocked downstream jump link works
    const inspector = screen.getByLabelText("Node Inspector");
    expect(inspector).toHaveTextContent("branch_a");
    fireEvent.click(screen.getByRole("button", { name: /merge →/i }));
    expect(screen.getByLabelText("Node Inspector")).toHaveTextContent(/Blocked by upstream step/i);
    expect(screen.getByLabelText("Node Inspector")).toHaveTextContent("branch_a");

    // XSS strictly escaped
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
  });

  it("renders structured IntentBriefCard from real task.intent_json", () => {
    render(
      <IntentBriefCard
        intent={{
          goal_summary: "Audit repository and prepare risk brief",
          task_category: "coding",
          complexity: "complex",
          recommended_agent_slug: "developer",
          preferred_location: "local_desktop",
          requires_workspace: true,
          required_capabilities: ["code_analysis", "git_inspection"],
          constraints: ["Read-only access only"],
          planning_notes: "Use workspace binding before dispatch.",
        }}
      />,
    );

    expect(screen.getByText("Audit repository and prepare risk brief")).toBeInTheDocument();
    expect(screen.getByText("coding")).toBeInTheDocument();
    expect(screen.getByText("complex")).toBeInTheDocument();
    expect(screen.getByText("developer")).toBeInTheDocument();
    expect(screen.getByText("Local workspace required")).toBeInTheDocument();
    expect(screen.getByText("Read-only access only")).toBeInTheDocument();
  });

  it("renders FailureRecoveryCard with failed steps, blocked count, and budget state", () => {
    const steps = [
      makeStep("prep", 1, [], { status: "completed" }),
      makeStep("build", 2, ["prep"], { status: "failed" }),
      makeStep("deploy", 3, ["build"], { status: "pending" }),
    ];
    const dag = buildMissionDag(steps);
    const onSelectStep = vi.fn();

    render(
      <FailureRecoveryCard
        task={makeTask({ status: "failed", retry_count: 1, max_retries: 2, replan_count: 0, max_replans: 1 })}
        dag={dag}
        activePlan={null}
        currentUserId="user-owner"
        permissions={["tasks:update:own", "tools:execute"]}
        onSelectStep={onSelectStep}
      />,
    );

    expect(screen.getByText(/1 downstream step is blocked/i)).toBeInTheDocument();
    expect(screen.getByText(/Retries left: 1\/2/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /build: Title build/i }));
    expect(onSelectStep).toHaveBeenCalledWith("build");
  });
});

describe("InlineApprovalGate (authoritative DecisionPanel integration)", () => {
  it("opens DecisionPanel inline and submits exact 64-hex expected_action_hash", async () => {
    const onApprove = vi.fn().mockResolvedValue(makeApproval({ status: "approved" }));
    const onRefresh = vi.fn().mockResolvedValue(undefined);
    const hash = "f".repeat(64);

    render(
      <InlineApprovalGate
        approvals={[makeApproval({ action_hash: hash })]}
        currentUserId="user-owner"
        permissions={["approvals:read:own", "approvals:decide:own"]}
        canDecideInline={true}
        onApprove={onApprove}
        onReject={vi.fn()}
        onCancel={vi.fn()}
        onRefresh={onRefresh}
      />,
    );

    expect(screen.getByText("Pending Approvals Required (1)")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Decide Inline" }));
    expect(screen.getByText("Decision Controls")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Approve Action" }));
    await waitFor(() => {
      expect(onApprove).toHaveBeenCalledWith("appr-1", {
        expected_action_hash: hash,
      });
    });
  });

  it("enforces D4 read-only inside inline DecisionPanel for foreign approvals", () => {
    render(
      <InlineApprovalGate
        approvals={[makeApproval({ user_id: "other-user" })]}
        currentUserId="user-admin"
        permissions={["approvals:read:own", "approvals:read:any", "approvals:decide:own"]}
        canDecideInline={true}
        onApprove={vi.fn()}
        onReject={vi.fn()}
        onCancel={vi.fn()}
        onRefresh={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Decide Inline" }));
    expect(screen.getByText(/This approval belongs to another user/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Approve Action" })).not.toBeInTheDocument();
  });
});

describe("TaskBuilderForm progressive disclosure & narrative TaskTimeline", () => {
  it("hydrates UserPreferences autonomy, accepts initialObjective, and toggles Advanced Configuration", async () => {
    const getPreferences = vi.fn().mockResolvedValue({
      default_autonomy_level: "supervised",
      default_execution_location: "hybrid",
    });

    mockUseAuth.mockReturnValue({
      api: {
        getPreferences,
        listAgents: vi.fn().mockResolvedValue([]),
        listTools: vi.fn().mockResolvedValue({ items: [], total: 0 }),
        listDevices: vi.fn().mockResolvedValue([]),
        listWorkspaces: vi.fn().mockResolvedValue([]),
      },
      accessToken: "tok",
      profile: { permissions: ["tasks:create"] },
      authedRequest: (fn: (t: string) => Promise<unknown>) => fn("tok"),
    });

    render(<TaskBuilderForm initialObjective="Prefilled mission goal" />);

    expect(screen.getByLabelText(/Task Objective/i)).toHaveValue("Prefilled mission goal");
    await waitFor(() => {
      expect(screen.getByLabelText("Autonomy Level")).toHaveValue("supervised");
    });

    // Advanced fields hidden by default
    expect(screen.queryByLabelText("Priority (0-100)")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Advanced Configuration/i }));
    expect(screen.getByLabelText("Priority (0-100)")).toBeInTheDocument();
  });

  it("formats narrative TaskTimeline labels while preserving #sequence badges", () => {
    const events: TaskEventItem[] = [
      {
        id: "e1",
        task_id: "t1",
        sequence: 1,
        event_type: "plan.validated",
        payload: { revision: 2, step_count: 4 },
        created_at: "2026-12-21T06:00:00Z",
      },
      {
        id: "e2",
        task_id: "t1",
        sequence: 2,
        event_type: "step.awaiting_approval",
        payload: { step_key: "verify", tool_name: "terminal.execute" },
        created_at: "2026-12-21T06:00:10Z",
      },
    ];

    expect(formatTaskEvent(events[0]).label).toBe("Plan v2 Validated");
    render(<TaskTimeline events={events} />);

    expect(screen.getByText("#1")).toBeInTheDocument();
    expect(screen.getByText("#2")).toBeInTheDocument();
    expect(screen.getByText("Plan v2 Validated")).toBeInTheDocument();
    expect(screen.getByText("Approval Required (verify)")).toBeInTheDocument();
    expect(screen.getByText(/DAG validated with 4 steps/i)).toBeInTheDocument();
  });
});
