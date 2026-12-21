// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import type { ReactNode } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AgentItem,
  ApprovalItem,
  DashboardSummary,
  ExecutionDetailResponse,
  ExecutionSummary,
  TaskDetailResponse,
  TaskEventItem,
  TaskSummary,
} from "@atlas/shared-types";
import ApprovalsPage from "../../src/app/approvals/page";
import ExecutionsPage from "../../src/app/executions/page";
import {
  describePolicyReasonCode,
  describeRiskClass,
} from "../../src/components/approvals/policy-reasons";
import {
  ExecutionDetailView,
  ExecutionFilters,
  ExecutionOverview,
  ExecutionTable,
} from "../../src/components/executions";
import { TaskDetailView } from "../../src/components/tasks";

const mockUseAuth = vi.fn();
const mockReplace = vi.fn();
const mockUseTaskStream = vi.fn();
let mockSearchParamsString = "";

vi.mock("@/lib/auth-context", () => ({
  useAuth: () => mockUseAuth(),
}));

vi.mock("@/lib/realtime/use-task-stream", () => ({
  useTaskStream: (opts: unknown) => mockUseTaskStream(opts),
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
  usePathname: () => "/executions",
  useRouter: () => ({
    push: vi.fn(),
    replace: mockReplace,
  }),
  useSearchParams: () => new URLSearchParams(mockSearchParamsString),
}));

const TASK_UUID = "11111111-2222-4333-8444-555555555555";
const HASH_64 = "a".repeat(64);
const FUTURE_ISO = new Date(Date.now() + 5 * 60 * 1000).toISOString();
const LATER_ISO = new Date(Date.now() + 45 * 60 * 1000).toISOString();

function makeApproval(overrides: Partial<ApprovalItem> = {}): ApprovalItem {
  return {
    id: "appr-1",
    execution_id: "exec-1",
    user_id: "user-owner",
    request_sequence: 1,
    action_hash: HASH_64,
    action_summary_json: {
      tool_name: "terminal.execute",
      tool_version: "1.0.0",
      resolved_target: "sandbox",
      data_classification: "internal",
      redacted_input: { command: "echo secret-check" },
    },
    risk_class: "medium",
    status: "pending",
    requested_at: "2026-12-20T06:00:00Z",
    expires_at: FUTURE_ISO,
    decided_at: null,
    decided_by: null,
    decision_reason: null,
    consumed_at: null,
    consumed_by_attempt: null,
    ...overrides,
  };
}

function makeExecution(
  overrides: Partial<ExecutionSummary> = {},
): ExecutionSummary {
  return {
    id: "exec-1",
    user_id: "user-owner",
    task_id: TASK_UUID,
    step_id: "step-1",
    agent_version_id: "agv-1",
    tool_name: "python.execute",
    tool_version: "1.0.0",
    execution_location: "sandbox",
    device_id: null,
    workspace_id: null,
    status: "running",
    autonomy_level: "assisted",
    data_classification: "internal",
    risk_class: "medium",
    attempt: 1,
    idempotency_key: null,
    input_hash: "b".repeat(64),
    input_redacted_json: { code: "print('sensitive-input')" },
    output_json: null,
    error_json: null,
    timeout_seconds: 60,
    started_at: "2026-12-20T06:00:00Z",
    finished_at: null,
    created_at: "2026-12-20T05:59:58Z",
    updated_at: "2026-12-20T06:00:01Z",
    ...overrides,
  };
}

function makeTaskDetail(): TaskDetailResponse {
  return {
    task: {
      id: TASK_UUID,
      user_id: "user-owner",
      conversation_id: null,
      title: "Analyze Revenue Variance",
      objective: "Run Python analysis on Q4 variance.",
      status: "running",
      priority: 1,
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
      max_replans: 1,
      idempotency_key: null,
      started_at: "2026-12-20T05:56:00Z",
      finished_at: null,
      created_at: "2026-12-20T05:55:00Z",
      updated_at: "2026-12-20T06:00:01Z",
    },
    plans: [
      {
        id: "plan-1",
        task_id: TASK_UUID,
        user_id: "user-owner",
        revision: 1,
        status: "validated",
        planner_provider: "test-provider",
        planner_model: "test-model",
        graph_json: {
          nodes: [
            { step_key: "fetch_data", title: "Fetch Data", dependencies: [] },
            {
              step_key: "compute_variance",
              title: "Compute Variance",
              dependencies: ["fetch_data"],
            },
          ],
        },
        plan_hash: "e".repeat(64),
        validation_errors_json: null,
        created_at: "2026-12-20T05:55:10Z",
      },
    ],
    steps: [
      {
        id: "step-0",
        plan_id: "plan-1",
        task_id: TASK_UUID,
        user_id: "user-owner",
        step_key: "fetch_data",
        step_order: 1,
        title: "Fetch Data",
        description: "Load CSV source",
        agent_version_id: "agv-1",
        tool_name: "data.csv_analyze",
        tool_version: "1.0.0",
        execution_target: "sandbox",
        dependencies: [],
        expected_output: "Rows loaded",
        verification_criteria: {},
        constraints_json: {},
        input_hash: "c".repeat(64),
        input_redacted_json: {},
        input_purged_at: null,
        output_json: null,
        error_json: null,
        status: "completed",
        latest_execution_id: "exec-0",
        attempt: 1,
        max_retries: 1,
        started_at: "2026-12-20T05:56:00Z",
        finished_at: "2026-12-20T05:57:00Z",
        created_at: "2026-12-20T05:55:20Z",
        updated_at: "2026-12-20T05:57:00Z",
      },
      {
        id: "step-1",
        plan_id: "plan-1",
        task_id: TASK_UUID,
        user_id: "user-owner",
        step_key: "compute_variance",
        step_order: 2,
        title: "Compute Variance",
        description: "Calculate Q4 delta",
        agent_version_id: "agv-1",
        tool_name: "python.execute",
        tool_version: "1.0.0",
        execution_target: "sandbox",
        dependencies: ["fetch_data"],
        expected_output: "Variance report",
        verification_criteria: {},
        constraints_json: {},
        input_hash: "d".repeat(64),
        input_redacted_json: {},
        input_purged_at: null,
        output_json: null,
        error_json: null,
        status: "running",
        latest_execution_id: "exec-1",
        attempt: 1,
        max_retries: 1,
        started_at: "2026-12-20T06:00:00Z",
        finished_at: null,
        created_at: "2026-12-20T05:55:20Z",
        updated_at: "2026-12-20T06:00:01Z",
      },
    ],
  };
}

function makeAgent(): AgentItem {
  const version = {
    id: "agv-1",
    agent_id: "agent-1",
    version: 2,
    instructions: "Analyze carefully",
    capabilities: ["analysis"],
    allowed_tools: ["python.execute"],
    model_policy: {},
    memory_policy: {},
    execution_limits: {},
    output_schema: {},
    definition_hash: "f".repeat(64),
    is_active: true,
    created_at: "2026-12-01T00:00:00Z",
  };
  return {
    id: "agent-1",
    owner_id: "user-owner",
    slug: "analyst-agent",
    name: "Revenue Analyst",
    description: "Financial analysis agent",
    agent_type: "specialist",
    status: "active",
    is_task_scoped: false,
    scoped_task_id: null,
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    latest_version: version,
    versions: [version],
  };
}

function makeDashboardSummary(): DashboardSummary {
  return {
    generated_at: "2026-12-20T06:00:05Z",
    tasks: { active_total: 1, by_status: { running: 1, completed: 3 } },
    approvals: { pending_total: 7, next_expires_at: FUTURE_ISO },
    executions: {
      active_total: 2,
      last_24h_by_status: {
        completed: 11,
        failed: 3,
        denied: 1,
        timed_out: 2,
      },
    },
  };
}

beforeEach(() => {
  mockUseAuth.mockReset();
  mockReplace.mockReset();
  mockUseTaskStream.mockReset();
  mockUseTaskStream.mockReturnValue({
    connectionState: "connected",
    connectionDetail: null,
    authError: null,
    reconnect: vi.fn(),
  });
  mockSearchParamsString = "";
});

afterEach(() => {
  cleanup();
});

describe("Wave 4 policy-reasons helper", () => {
  it("translates real backend policy reason codes and falls back cleanly", () => {
    const destructive = describePolicyReasonCode("DESTRUCTIVE_COMMAND_PATTERN");
    expect(destructive.label).toBe("Destructive Command Detected");
    expect(destructive.tone).toBe("danger");
    expect(destructive.code).toBe("DESTRUCTIVE_COMMAND_PATTERN");

    const autonomous = describePolicyReasonCode("AUTONOMOUS_POLICY_ALLOW");
    expect(autonomous.tone).toBe("success");

    const fallback = describePolicyReasonCode("CUSTOM_FUTURE_CONFIRM_GATE");
    expect(fallback.label).toBe("Custom Future Confirm Gate");
    expect(fallback.tone).toBe("warning");
    expect(fallback.code).toBe("CUSTOM_FUTURE_CONFIRM_GATE");

    const highRisk = describeRiskClass("high");
    expect(highRisk.title).toBe("High Risk");
    expect(highRisk.guidance).toMatch(/SHA-256/i);
  });
});

describe("Wave 4 Approval Center", () => {
  it("renders real overview metrics, honest current-page triage, never leaks redacted_input in rows, and uses authoritative DecisionPanel in split-pane", async () => {
    const lowApproval = makeApproval({
      id: "appr-low",
      risk_class: "low",
      expires_at: LATER_ISO,
      action_summary_json: {
        tool_name: "notes.read",
        tool_version: "1.0.0",
        resolved_target: "sandbox",
        redacted_input: { secret: "DO_NOT_LEAK_IN_TABLE" },
      },
    });
    const highApproval = makeApproval({
      id: "appr-high",
      risk_class: "high",
      expires_at: FUTURE_ISO,
      action_summary_json: {
        tool_name: "terminal.execute",
        tool_version: "1.2.0",
        resolved_target: "sandbox",
        redacted_input: { command: "SHOULD_STAY_HIDDEN" },
      },
    });

    const approveAction = vi.fn().mockResolvedValue(highApproval);
    const listApprovals = vi.fn().mockResolvedValue({
      items: [lowApproval, highApproval],
      total: 2,
      limit: 20,
      offset: 0,
    });
    const getDashboardSummary = vi
      .fn()
      .mockResolvedValue(makeDashboardSummary());

    mockUseAuth.mockReturnValue({
      api: {
        listApprovals,
        getDashboardSummary,
        getExecutionDetail: vi.fn().mockRejectedValue(new Error("boom")),
        getTaskDetail: vi.fn(),
        approveAction,
        rejectAction: vi.fn(),
        cancelApproval: vi.fn(),
      },
      accessToken: "test-token",
      user: { id: "user-owner", roles: ["USER"] },
      profile: {
        permissions: [
          "approvals:read:own",
          "approvals:decide:own",
          "tasks:read:own",
          "executions:read:own",
        ],
      },
      authedRequest: vi.fn((fn: (t: string) => Promise<unknown>) =>
        fn("test-token"),
      ),
    });

    render(<ApprovalsPage />);

    const table = await screen.findByRole("table");
    expect(within(table).getByText("terminal.execute")).toBeInTheDocument();
    // Never expose redacted_input in Approval Center list rows.
    expect(screen.queryByText(/DO_NOT_LEAK_IN_TABLE/)).not.toBeInTheDocument();
    expect(screen.queryByText(/SHOULD_STAY_HIDDEN/)).not.toBeInTheDocument();

    // Real overview strip from dashboard/summary + honest current-page labels.
    const overview = screen.getByLabelText("Approval overview metrics");
    expect(within(overview).getByText("7")).toBeInTheDocument();
    expect(within(overview).getByText(/High \/ Critical \(page\)/i)).toBeInTheDocument();
    expect(screen.getByText("Current page triage")).toBeInTheDocument();
    expect(screen.getByText("Polling (15s)")).toBeInTheDocument();

    // Current-page risk filter hides low row honestly.
    fireEvent.click(screen.getByRole("button", { name: "High" }));
    expect(within(table).queryByText("notes.read")).not.toBeInTheDocument();
    expect(within(table).getByText("terminal.execute")).toBeInTheDocument();

    // Split-pane quick inspect embeds authoritative DecisionPanel even when secondary execution fetch fails.
    fireEvent.click(screen.getByRole("button", { name: "Quick Inspect" }));
    const inspector = await screen.findByLabelText("Quick approval inspector");
    expect(inspector).toHaveTextContent("Execution context unavailable.");

    // High-risk approval still requires ConfirmDialog from authoritative DecisionPanel.
    fireEvent.click(
      within(inspector).getByRole("button", { name: "Approve Action" }),
    );
    expect(approveAction).not.toHaveBeenCalled();
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("Confirm High-Risk Approval");
    expect(dialog).toHaveTextContent(HASH_64);
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Confirm Approval" }),
    );
    await waitFor(() => {
      expect(approveAction).toHaveBeenCalledWith("test-token", "appr-high", {
        expected_action_hash: HASH_64,
      });
    });
  });
});

describe("Wave 4 Execution Explorer & Detail", () => {
  it("renders real 24h KPIs, Mission quick-pick, and human-readable mission/agent names on /executions", async () => {
    const task: TaskSummary = {
      id: TASK_UUID,
      user_id: "user-owner",
      conversation_id: null,
      title: "Analyze Revenue Variance",
      objective: "Q4 variance",
      status: "running",
      priority: 1,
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
      max_replans: 1,
      idempotency_key: null,
      started_at: "2026-12-20T05:56:00Z",
      finished_at: null,
      created_at: "2026-12-20T05:55:00Z",
      updated_at: "2026-12-20T06:00:01Z",
    };

    mockUseAuth.mockReturnValue({
      api: {
        listExecutions: vi.fn().mockResolvedValue({
          items: [makeExecution()],
          total: 1,
          limit: 20,
          offset: 0,
        }),
        getDashboardSummary: vi
          .fn()
          .mockResolvedValue(makeDashboardSummary()),
        listTasks: vi.fn().mockResolvedValue({
          items: [task],
          total: 1,
          limit: 50,
          offset: 0,
        }),
        listAgents: vi.fn().mockResolvedValue([makeAgent()]),
      },
      accessToken: "test-token",
      user: { id: "user-owner", roles: ["USER"] },
      profile: {
        permissions: [
          "executions:read:own",
          "dashboard:read:own",
          "tasks:read:own",
          "agents:read",
        ],
      },
      authedRequest: vi.fn((fn: (t: string) => Promise<unknown>) =>
        fn("test-token"),
      ),
    });

    render(<ExecutionsPage />);

    const table = await screen.findByRole("table");
    expect(within(table).getByText("python.execute")).toBeInTheDocument();
    const overview = screen.getByLabelText("Execution overview metrics");
    expect(within(overview).getByText("11")).toBeInTheDocument();
    expect(within(overview).getAllByText("3").length).toBeGreaterThanOrEqual(1); // failed 24h & denied+timed_out=3
    expect(within(table).getByText("Revenue Analyst v2")).toBeInTheDocument();
    expect(
      within(table).getByRole("link", { name: "Analyze Revenue Variance" }),
    ).toHaveAttribute("href", `/tasks/${TASK_UUID}`);

    fireEvent.change(screen.getByLabelText("Mission quick-pick:"), {
      target: { value: TASK_UUID },
    });
    expect(screen.getByLabelText("Task ID")).toHaveValue(TASK_UUID);
  });

  it("keeps Redacted Execution Input collapsed by default (T12/T13)", () => {
    render(
      <ExecutionOverview
        execution={makeExecution()}
        currentUserId="user-owner"
        permissions={["executions:read:own"]}
        onCancel={vi.fn()}
        onRetry={vi.fn()}
        onRequestReapproval={vi.fn()}
        onRefresh={vi.fn()}
      />,
    );

    expect(screen.queryByText(/sensitive-input/)).not.toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: /Show Redacted Execution Input/i }),
    );
    expect(screen.getByText(/sensitive-input/)).toBeInTheDocument();
  });

  it("uses real useTaskStream for active task-linked execution with DAG ?step= link and sibling executions", async () => {
    const detail: ExecutionDetailResponse = {
      execution: makeExecution({ status: "running", task_id: TASK_UUID }),
      invocations: [],
      artifacts: [],
      policy_decisions: [
        {
          id: "pd-1",
          execution_id: "exec-1",
          user_id: "user-owner",
          policy_version: "m3-v1",
          decision: "allow",
          risk_class: "medium",
          resolved_target: "sandbox",
          action_hash: HASH_64,
          reason_codes: ["AUTONOMOUS_POLICY_ALLOW"],
          context_snapshot_json: {},
          created_at: "2026-12-20T05:59:59Z",
        },
      ],
      approvals: [],
    };
    const event1: TaskEventItem = {
      id: "ev-1",
      task_id: TASK_UUID,
      sequence: 1,
      event_type: "task.running",
      payload: { step_key: "compute_variance" },
      created_at: "2026-12-20T06:00:00Z",
    };

    mockUseAuth.mockReturnValue({
      api: {
        getExecutionDetail: vi.fn().mockResolvedValue(detail),
        getTaskDetail: vi.fn().mockResolvedValue(makeTaskDetail()),
        listTaskEvents: vi.fn().mockResolvedValue({ items: [event1] }),
        listExecutions: vi.fn().mockResolvedValue({
          items: [
            makeExecution({ id: "exec-1" }),
            makeExecution({
              id: "exec-0",
              tool_name: "data.csv_analyze",
              status: "completed",
            }),
          ],
          total: 2,
          limit: 20,
          offset: 0,
        }),
        listAgents: vi.fn().mockResolvedValue([makeAgent()]),
        issueRealtimeTicket: vi.fn(),
      },
      accessToken: "test-token",
      user: { id: "user-owner", roles: ["USER"] },
      profile: {
        permissions: [
          "executions:read:own",
          "tasks:read:own",
          "agents:read",
        ],
      },
      authedRequest: vi.fn((fn: (t: string) => Promise<unknown>) =>
        fn("test-token"),
      ),
    });

    render(<ExecutionDetailView executionId="exec-1" />);

    expect(await screen.findByText("Analyze Revenue Variance")).toBeInTheDocument();
    expect(screen.getByText("Revenue Analyst v2")).toBeInTheDocument();
    expect(screen.getByText("Autonomous Policy Allow")).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Inspect DAG Node" }),
    ).toHaveAttribute("href", `/tasks/${TASK_UUID}?step=compute_variance`);
    expect(screen.getByText("data.csv_analyze")).toBeInTheDocument();
    expect(screen.getAllByText("Live").length).toBeGreaterThanOrEqual(1);
    expect(mockUseTaskStream).toHaveBeenCalledWith(
      expect.objectContaining({
        taskId: TASK_UUID,
        enabled: true,
        initialSequence: 1,
      }),
    );
  });

  it("shows explicit Polling (5s) badge (never Live) for active direct execution", async () => {
    const directDetail: ExecutionDetailResponse = {
      execution: makeExecution({
        status: "running",
        task_id: null,
        step_id: null,
      }),
      invocations: [],
      artifacts: [],
      policy_decisions: [],
      approvals: [],
    };

    mockUseAuth.mockReturnValue({
      api: {
        getExecutionDetail: vi.fn().mockResolvedValue(directDetail),
        issueRealtimeTicket: vi.fn(),
      },
      accessToken: "test-token",
      user: { id: "user-owner", roles: ["USER"] },
      profile: { permissions: ["executions:read:own"] },
      authedRequest: vi.fn((fn: (t: string) => Promise<unknown>) =>
        fn("test-token"),
      ),
    });

    render(<ExecutionDetailView executionId="exec-1" />);

    expect((await screen.findAllByText("Polling (5s)")).length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText("Live")).not.toBeInTheDocument();
    expect(mockUseTaskStream).toHaveBeenCalledWith(
      expect.objectContaining({ enabled: false }),
    );
  });

  it("supports initialStepKey deep-link selection in TaskDetailView", async () => {
    mockUseAuth.mockReturnValue({
      api: {
        getTaskDetail: vi.fn().mockResolvedValue(makeTaskDetail()),
        listTaskEvents: vi.fn().mockResolvedValue({ items: [] }),
        listExecutions: vi.fn().mockResolvedValue({
          items: [],
          total: 0,
          limit: 50,
          offset: 0,
        }),
        listApprovals: vi.fn().mockResolvedValue({
          items: [],
          total: 0,
          limit: 50,
          offset: 0,
        }),
        listAgents: vi.fn().mockResolvedValue([makeAgent()]),
        listTools: vi.fn().mockResolvedValue({ items: [] }),
      },
      accessToken: "test-token",
      user: { id: "user-owner", roles: ["USER"] },
      profile: {
        permissions: [
          "tasks:read:own",
          "executions:read:own",
          "approvals:read:own",
          "agents:read",
          "tools:read",
        ],
      },
      authedRequest: vi.fn((fn: (t: string) => Promise<unknown>) =>
        fn("test-token"),
      ),
    });

    render(<TaskDetailView taskId={TASK_UUID} initialStepKey="compute_variance" />);

    expect(await screen.findByText("Analyze Revenue Variance")).toBeInTheDocument();
    const inspector = await screen.findByLabelText("Node Inspector");
    expect(inspector).toHaveTextContent("Compute Variance");
  });

  it("ExecutionFilters and ExecutionTable keep exact test contracts with optional enrichment", () => {
    const onApply = vi.fn();
    render(
      <ExecutionFilters
        values={{ status: "", toolName: "", taskId: "" }}
        onApply={onApply}
        onClear={vi.fn()}
      />,
    );
    expect(screen.queryByLabelText("Mission quick-pick:")).not.toBeInTheDocument();

    const titles = new Map([[TASK_UUID, "Revenue Mission"]]);
    const agents = new Map([["agv-1", "Revenue Analyst v2"]]);
    render(
      <ExecutionTable
        items={[makeExecution()]}
        hasActiveFilters={false}
        taskTitleById={titles}
        agentNameByVersionId={agents}
      />,
    );
    const table = screen.getByRole("table");
    expect(within(table).getByTitle(TASK_UUID)).toHaveTextContent("Revenue Mission");
    expect(within(table).getByText("Revenue Analyst v2")).toBeInTheDocument();
  });
});
