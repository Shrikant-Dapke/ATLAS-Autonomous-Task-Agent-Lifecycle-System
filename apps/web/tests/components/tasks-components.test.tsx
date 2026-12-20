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
  AgentItem,
  TaskDetailResponse,
  TaskEventItem,
  TaskStepItem,
  TaskSummary,
} from "@atlas/shared-types";
import { AtlasApiError } from "../../src/lib/api-client";
import {
  StepList,
  TaskBuilderForm,
  TaskControls,
  TaskTimeline,
} from "../../src/components/tasks";

const mockUseAuth = vi.fn();
const mockPush = vi.fn();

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
    push: mockPush,
    replace: vi.fn(),
  }),
}));

function makeAgent(id = "ag-1", slug = "coder"): AgentItem {
  return {
    id,
    owner_id: null,
    slug,
    name: "Developer Agent",
    description: "Writes and inspects code",
    agent_type: "builtin",
    status: "active",
    is_task_scoped: false,
    scoped_task_id: null,
    created_at: "2026-12-20T05:00:00Z",
    updated_at: "2026-12-20T05:00:00Z",
    latest_version: {
      id: "agv-1",
      agent_id: id,
      version: 1,
      instructions: "Help with coding",
      capabilities: ["coding"],
      allowed_tools: ["python.exec"],
      model_policy: {},
      memory_policy: {},
      execution_limits: { max_timeout_seconds: 60 },
      output_schema: { type: "object" },
      definition_hash: "a".repeat(64),
      is_active: true,
      created_at: "2026-12-20T05:00:00Z",
    },
    versions: [],
  };
}

function makeTask(overrides: Partial<TaskSummary> = {}): TaskSummary {
  return {
    id: "task-1",
    user_id: "user-owner",
    conversation_id: null,
    title: "Test Task",
    objective: "Run a test objective",
    status: "ready",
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
    max_replans: 1,
    idempotency_key: "key-1",
    started_at: null,
    finished_at: null,
    created_at: "2026-12-20T06:00:00Z",
    updated_at: "2026-12-20T06:00:00Z",
    ...overrides,
  };
}

function makeStep(overrides: Partial<TaskStepItem> = {}): TaskStepItem {
  return {
    id: "step-1",
    plan_id: "plan-1",
    task_id: "task-1",
    user_id: "user-owner",
    step_key: "step_one",
    step_order: 1,
    title: "Execute snippet",
    description: "Run Python code",
    agent_version_id: "unknown-dynamic-ver-1234567890",
    tool_name: "python.exec",
    tool_version: "1.0.0",
    execution_target: "sandbox_python",
    dependencies: [],
    expected_output: "stdout",
    verification_criteria: {},
    constraints_json: {},
    input_hash: "b".repeat(64),
    input_redacted_json: { code: "print(1)" },
    input_purged_at: null,
    output_json: null,
    error_json: null,
    status: "ready",
    latest_execution_id: "exec-1",
    attempt: 0,
    max_retries: 2,
    started_at: null,
    finished_at: null,
    created_at: "2026-12-20T06:00:00Z",
    updated_at: "2026-12-20T06:00:00Z",
    ...overrides,
  };
}

function makeDetail(taskOverrides: Partial<TaskSummary> = {}): TaskDetailResponse {
  return {
    task: makeTask(taskOverrides),
    plans: [
      {
        id: "plan-1",
        task_id: "task-1",
        user_id: "user-owner",
        revision: 1,
        status: "validated",
        planner_provider: "mock",
        planner_model: "mock-v1",
        graph_json: {
          summary: "Execute python check",
          verification_strategy: "Verify stdout",
        },
        plan_hash: "c".repeat(64),
        validation_errors_json: null,
        created_at: "2026-12-20T06:00:00Z",
      },
    ],
    steps: [makeStep()],
  };
}

function buildAuth(apiOverrides: Record<string, unknown> = {}) {
  return {
    api: {
      listAgents: vi.fn().mockResolvedValue([makeAgent()]),
      listTools: vi.fn().mockResolvedValue({ items: [], total: 0 }),
      listDevices: vi.fn().mockResolvedValue([]),
      listWorkspaces: vi.fn().mockResolvedValue([]),
      createTask: vi.fn(),
      planTask: vi.fn(),
      executeTask: vi.fn(),
      getTaskDetail: vi.fn(),
      ...apiOverrides,
    },
    accessToken: "test-token",
    user: { id: "user-owner", roles: ["USER"] },
    profile: {
      permissions: [
        "tasks:create",
        "tasks:read:own",
        "tasks:update:own",
        "tasks:cancel:own",
        "tools:execute",
        "agents:read",
        "tools:read",
        "devices:manage:own",
        "workspaces:manage:own",
      ],
    },
    isBootstrapping: false,
    authedRequest: vi.fn((fn: (token: string) => Promise<unknown>) =>
      fn("test-token"),
    ),
  };
}

beforeEach(() => {
  mockUseAuth.mockReset();
  mockPush.mockReset();
});

afterEach(() => {
  cleanup();
});

describe("TaskBuilderForm", () => {
  it("validates objective, locks local_only on local_private, sends allowed_agent_ids, prevents double-submit, and completes create -> plan -> execute", async () => {
    let resolveCreate!: (t: TaskSummary) => void;
    const createTask = vi.fn().mockReturnValue(
      new Promise<TaskSummary>((resolve) => {
        resolveCreate = resolve;
      }),
    );
    const planTask = vi.fn().mockResolvedValue(makeDetail({ status: "ready" }));
    const executeTask = vi.fn().mockResolvedValue(makeDetail({ status: "running" }));

    mockUseAuth.mockReturnValue(buildAuth({ createTask, planTask, executeTask }));

    render(<TaskBuilderForm />);

    // Objective too short
    fireEvent.change(screen.getByLabelText(/Task Objective/i), {
      target: { value: "hi" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create & Plan Task" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /between 4 and 4000 characters/i,
    );
    expect(createTask).not.toHaveBeenCalled();

    // Select local_private -> locks local_only checked & disabled
    fireEvent.change(screen.getByLabelText("Data Classification"), {
      target: { value: "local_private" },
    });
    const localOnlyCheckbox = screen.getByLabelText(/Local only/i);
    expect(localOnlyCheckbox).toBeChecked();
    expect(localOnlyCheckbox).toBeDisabled();

    // Wait for agent checkbox and select it
    const agentCheckbox = await screen.findByLabelText(/Developer Agent/i);
    fireEvent.click(agentCheckbox);

    fireEvent.change(screen.getByLabelText(/Task Objective/i), {
      target: { value: "  Run safe local script  " },
    });

    const submitBtn = screen.getByRole("button", { name: "Create & Plan Task" });
    fireEvent.click(submitBtn);
    fireEvent.click(submitBtn);
    expect(createTask).toHaveBeenCalledTimes(1);

    const payload = createTask.mock.calls[0][1];
    expect(payload.objective).toBe("Run safe local script");
    expect(payload.data_classification).toBe("local_private");
    expect(payload.execution_preferences).toEqual({
      local_only: true,
      allowed_agent_ids: ["ag-1"],
    });
    expect(typeof payload.idempotency_key).toBe("string");

    resolveCreate(makeTask({ status: "created" }));

    expect(await screen.findByText("Plan Revision #1")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Execute Task" }));
    await waitFor(() => {
      expect(executeTask).toHaveBeenCalledWith("test-token", "task-1");
      expect(mockPush).toHaveBeenCalledWith("/tasks/task-1");
    });
  });

  it("rotates idempotency_key when editing a field after a failed attempt (T5/F18)", async () => {
    const createTask = vi
      .fn()
      .mockRejectedValueOnce(
        new AtlasApiError(500, "SERVER_ERR", "Temp failure", "req-1"),
      )
      .mockResolvedValueOnce(makeTask({ status: "created" }));
    const planTask = vi.fn().mockResolvedValue(makeDetail({ status: "ready" }));

    mockUseAuth.mockReturnValue(buildAuth({ createTask, planTask }));
    render(<TaskBuilderForm />);

    fireEvent.change(screen.getByLabelText(/Task Objective/i), {
      target: { value: "First attempt objective" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create & Plan Task" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Temp failure");

    const firstKey = createTask.mock.calls[0][1].idempotency_key;

    // Edit objective -> must rotate idempotency key
    fireEvent.change(screen.getByLabelText(/Task Objective/i), {
      target: { value: "Modified objective after failure" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create & Plan Task" }));

    await waitFor(() => expect(createTask).toHaveBeenCalledTimes(2));
    const secondKey = createTask.mock.calls[1][1].idempotency_key;
    expect(secondKey).not.toBe(firstKey);
  });

  it("recovers from 504 plan timeout by polling persisted task status", async () => {
    const createTask = vi.fn().mockResolvedValue(makeTask({ status: "created" }));
    const planTask = vi
      .fn()
      .mockRejectedValue(
        new AtlasApiError(504, "GATEWAY_TIMEOUT", "Timed out", "req-504"),
      );
    const getTaskDetail = vi
      .fn()
      .mockResolvedValueOnce(makeDetail({ status: "planning" }))
      .mockResolvedValueOnce(makeDetail({ status: "ready" }));

    mockUseAuth.mockReturnValue(
      buildAuth({ createTask, planTask, getTaskDetail }),
    );
    render(<TaskBuilderForm planPollIntervalMs={20} />);

    fireEvent.change(screen.getByLabelText(/Task Objective/i), {
      target: { value: "Long running planning goal" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create & Plan Task" }));

    expect(
      await screen.findByText(/Planning in progress - checking persisted status/i),
    ).toBeInTheDocument();

    expect(await screen.findByText("Plan Revision #1")).toBeInTheDocument();
    expect(getTaskDetail).toHaveBeenCalledTimes(2);
  });
});

describe("TaskControls", () => {
  const OWNER_PERMS = [
    "tasks:read:own",
    "tasks:update:own",
    "tasks:cancel:own",
    "tools:execute",
  ];

  it("hides all controls for foreign tasks (F17)", () => {
    render(
      <TaskControls
        task={makeTask({ status: "ready" })}
        currentUserId="user-admin"
        permissions={[...OWNER_PERMS, "tasks:read:any"]}
        onPlan={vi.fn()}
        onExecute={vi.fn()}
        onRetry={vi.fn()}
        onCancel={vi.fn()}
        onRefresh={vi.fn()}
      />,
    );

    expect(screen.getByText(/Read-only view/i)).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("shows REPLAN_BUDGET_EXCEEDED clearly on replan error (T15)", async () => {
    const onPlan = vi
      .fn()
      .mockRejectedValue(
        new AtlasApiError(
          409,
          "REPLAN_BUDGET_EXCEEDED",
          "Budget exhausted",
          "req-rb",
        ),
      );
    const onRefresh = vi.fn().mockResolvedValue(null);

    render(
      <TaskControls
        task={makeTask({ status: "ready", replan_count: 0, max_replans: 1 })}
        currentUserId="user-owner"
        permissions={OWNER_PERMS}
        onPlan={onPlan}
        onExecute={vi.fn()}
        onRetry={vi.fn()}
        onCancel={vi.fn()}
        onRefresh={onRefresh}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Replan" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm Replan" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Replan Budget Exceeded");
    expect(alert).toHaveTextContent("REPLAN_BUDGET_EXCEEDED");
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });
});

describe("StepList and TaskTimeline", () => {
  it("falls back to Task-scoped agent (F16) and escapes XSS in step output and event payload (T12)", () => {
    const xss = '<script>window.__s=1</script><img src=x onerror="alert(1)">';
    const events: TaskEventItem[] = [
      {
        id: "ev-1",
        task_id: "task-1",
        sequence: 1,
        event_type: "task.created",
        payload: { note: xss },
        created_at: "2026-12-20T06:00:00Z",
      },
    ];

    const { container } = render(
      <div>
        <StepList
          steps={[makeStep({ output_json: { out: xss } })]}
          agentsByVersionId={new Map()}
        />
        <TaskTimeline events={events} />
      </div>,
    );

    expect(screen.getByText(/Task-scoped agent/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /exec-1/i })).toHaveAttribute(
      "href",
      "/executions/exec-1",
    );
    expect(screen.getByText("task.created")).toBeInTheDocument();
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("img")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /Show Step Output/i }));
    fireEvent.click(screen.getByRole("button", { name: /Show Event Payload/i }));
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
  });
});
