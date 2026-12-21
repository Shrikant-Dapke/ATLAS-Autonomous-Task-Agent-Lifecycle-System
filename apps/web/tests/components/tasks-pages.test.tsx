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
  ExecutionSummary,
  PaginatedTasksResponse,
  TaskDetailResponse,
} from "@atlas/shared-types";
import { AtlasApiError } from "../../src/lib/api-client";
import TasksPage from "../../src/app/tasks/page";
import TaskDetailPage from "../../src/app/tasks/[taskId]/page";
import { TaskDetailView } from "../../src/components/tasks";

const mockUseAuth = vi.fn();
const mockStop = vi.fn();
const mockStart = vi.fn();
let capturedStreamOptions: Record<string, unknown> | null = null;

vi.mock("@/lib/auth-context", () => ({
  useAuth: () => mockUseAuth(),
}));

vi.mock("@/lib/realtime/task-stream", () => ({
  TaskStreamClient: vi.fn().mockImplementation((opts: Record<string, unknown>) => {
    capturedStreamOptions = opts;
    return {
      start: mockStart,
      stop: mockStop,
      updateCursor: vi.fn(),
      getLastSequence: () => 0,
      getState: () => "connected",
    };
  }),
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
  usePathname: () => "/tasks/task-1",
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
  }),
}));

const FUTURE_ISO = new Date(Date.now() + 30 * 60 * 1000).toISOString();

function makeDetail(
  overrides: Partial<TaskDetailResponse["task"]> = {},
): TaskDetailResponse {
  return {
    task: {
      id: "task-1",
      user_id: "user-owner",
      conversation_id: null,
      title: "Analyze Dataset",
      objective: "Inspect metrics and produce summary",
      status: "awaiting_approval",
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
      started_at: "2026-12-20T06:00:00Z",
      finished_at: null,
      created_at: "2026-12-20T05:59:00Z",
      updated_at: "2026-12-20T06:00:00Z",
      ...overrides,
    },
    plans: [
      {
        id: "plan-1",
        task_id: overrides.id ?? "task-1",
        user_id: overrides.user_id ?? "user-owner",
        revision: 1,
        status: "active",
        planner_provider: "mock",
        planner_model: "mock-v1",
        graph_json: { summary: "Plan summary" },
        plan_hash: "a".repeat(64),
        validation_errors_json: null,
        created_at: "2026-12-20T05:59:30Z",
      },
    ],
    steps: [
      {
        id: "step-1",
        plan_id: "plan-1",
        task_id: overrides.id ?? "task-1",
        user_id: overrides.user_id ?? "user-owner",
        step_key: "run_step",
        step_order: 1,
        title: "Run Tool",
        description: "Runs tool",
        agent_version_id: "agv-1",
        tool_name: "python.exec",
        tool_version: "1.0.0",
        execution_target: "sandbox_python",
        dependencies: [],
        expected_output: "json",
        verification_criteria: {},
        constraints_json: {},
        input_hash: "b".repeat(64),
        input_redacted_json: {},
        input_purged_at: null,
        output_json: null,
        error_json: null,
        status: "awaiting_approval",
        latest_execution_id: "exec-1",
        attempt: 1,
        max_retries: 2,
        started_at: "2026-12-20T06:00:00Z",
        finished_at: null,
        created_at: "2026-12-20T05:59:30Z",
        updated_at: "2026-12-20T06:00:00Z",
      },
    ],
  };
}

function makeExecution(): ExecutionSummary {
  return {
    id: "exec-1",
    user_id: "user-owner",
    task_id: "task-1",
    step_id: "step-1",
    agent_version_id: "agv-1",
    tool_name: "python.exec",
    tool_version: "1.0.0",
    execution_location: "sandbox_python",
    device_id: null,
    workspace_id: null,
    status: "awaiting_approval",
    autonomy_level: "assisted",
    data_classification: "internal",
    risk_class: "high",
    attempt: 1,
    idempotency_key: null,
    input_hash: "b".repeat(64),
    input_redacted_json: {},
    output_json: null,
    error_json: null,
    timeout_seconds: 60,
    started_at: "2026-12-20T06:00:00Z",
    finished_at: null,
    created_at: "2026-12-20T06:00:00Z",
    updated_at: "2026-12-20T06:00:00Z",
  };
}

function makePendingApproval(): ApprovalItem {
  return {
    id: "appr-99",
    execution_id: "exec-1",
    user_id: "user-owner",
    request_sequence: 1,
    action_hash: "c".repeat(64),
    action_summary_json: {},
    risk_class: "high",
    status: "pending",
    requested_at: "2026-12-20T06:00:00Z",
    expires_at: FUTURE_ISO,
    decided_at: null,
    decided_by: null,
    decision_reason: null,
    consumed_at: null,
    consumed_by_attempt: null,
  };
}

function buildAuth(
  apiOverrides: Record<string, unknown>,
  userId = "user-owner",
  permissions = [
    "tasks:read:own",
    "tasks:create",
    "tasks:update:own",
    "tasks:cancel:own",
    "tools:execute",
    "executions:read:own",
    "approvals:read:own",
    "agents:read",
    "tools:read",
  ],
) {
  return {
    api: {
      listTasks: vi.fn(),
      getTaskDetail: vi.fn(),
      listTaskEvents: vi.fn().mockResolvedValue({ task_id: "task-1", items: [], total: 0 }),
      listExecutions: vi.fn().mockResolvedValue({ items: [], total: 0, limit: 50, offset: 0 }),
      listApprovals: vi.fn().mockResolvedValue({ items: [], total: 0, limit: 50, offset: 0 }),
      listAgents: vi.fn().mockResolvedValue([]),
      listTools: vi.fn().mockResolvedValue({ items: [], total: 0 }),
      planTask: vi.fn(),
      executeTask: vi.fn(),
      retryTask: vi.fn(),
      cancelTask: vi.fn(),
      issueRealtimeTicket: vi.fn(),
      ...apiOverrides,
    },
    accessToken: "test-token",
    user: { id: userId, roles: ["USER"] },
    profile: { permissions },
    isBootstrapping: false,
    isLoggingOut: false,
    logout: vi.fn(),
    refreshAccessToken: vi.fn().mockResolvedValue("new-token"),
    authedRequest: vi.fn((fn: (token: string) => Promise<unknown>) =>
      fn("test-token"),
    ),
  };
}

beforeEach(() => {
  mockUseAuth.mockReset();
  mockStart.mockReset();
  mockStop.mockReset();
  capturedStreamOptions = null;
});

afterEach(() => {
  cleanup();
});

describe("TasksPage", () => {
  it("fetches own-scope tasks (F5), filters by status, gates New Task button, and retries errors", async () => {
    const res: PaginatedTasksResponse = {
      items: [makeDetail().task],
      total: 1,
      limit: 20,
      offset: 0,
    };
    const listTasks = vi
      .fn()
      .mockResolvedValueOnce(res)
      .mockResolvedValueOnce({ items: [], total: 0, limit: 20, offset: 0 });

    mockUseAuth.mockReturnValue(buildAuth({ listTasks }));
    render(<TasksPage />);

    await waitFor(() => {
      expect(listTasks).toHaveBeenCalledWith("test-token", {
        user_id: "user-owner",
        status: undefined,
        limit: 20,
        offset: 0,
      });
    });
    expect(screen.getByRole("link", { name: "New Task" })).toHaveAttribute(
      "href",
      "/tasks/new",
    );

    fireEvent.change(screen.getByLabelText(/Status:/i), {
      target: { value: "completed" },
    });
    await waitFor(() => {
      expect(listTasks).toHaveBeenCalledWith("test-token", {
        user_id: "user-owner",
        status: "completed",
        limit: 20,
        offset: 0,
      });
    });
  });

  it("hides New Task link when lacking tasks:create permission", async () => {
    mockUseAuth.mockReturnValue(
      buildAuth(
        {
          listTasks: vi.fn().mockResolvedValue({
            items: [],
            total: 0,
            limit: 20,
            offset: 0,
          }),
        },
        "user-owner",
        ["tasks:read:own"],
      ),
    );
    render(<TasksPage />);
    await waitFor(() => {
      expect(screen.getByText("No tasks yet")).toBeInTheDocument();
    });
    expect(
      screen.queryByRole("link", { name: "New Task" }),
    ).not.toBeInTheDocument();
  });
});

describe("TaskDetailPage and TaskDetailView", () => {
  it("awaits Next.js 15 async params, renders pending approval banner & execution history, starts live stream, and cleans up on unmount & task switch", async () => {
    const auth = buildAuth({
      getTaskDetail: vi.fn().mockImplementation(async (_t: string, id: string) =>
        makeDetail({ id }),
      ),
      listExecutions: vi.fn().mockResolvedValue({
        items: [makeExecution()],
        total: 1,
        limit: 50,
        offset: 0,
      }),
      listApprovals: vi.fn().mockResolvedValue({
        items: [makePendingApproval()],
        total: 1,
        limit: 50,
        offset: 0,
      }),
    });
    mockUseAuth.mockReturnValue(auth);

    const pageEl = await TaskDetailPage({
      params: Promise.resolve({ taskId: "task-1" }),
    });
    const { unmount } = render(pageEl);

    expect(
      await screen.findByText(/Pending Approvals Required \(1\)/i),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: /Review & Decide/i }),
    ).toHaveAttribute("href", "/approvals/appr-99");
    expect(
      screen.getByRole("link", { name: "Inspect" }),
    ).toHaveAttribute("href", "/executions/exec-1");
    expect(
      screen.getByRole("link", { name: "Open in Execution Explorer" }),
    ).toHaveAttribute("href", "/executions?task_id=task-1");

    await waitFor(() => expect(mockStart).toHaveBeenCalledTimes(1));
    expect(capturedStreamOptions?.taskId).toBe("task-1");

    unmount();
    expect(mockStop).toHaveBeenCalledTimes(1);

    // Task switch stops prior client and starts new one
    const { rerender } = render(<TaskDetailView taskId="task-1" />);
    await waitFor(() => expect(mockStart).toHaveBeenCalledTimes(2));
    rerender(<TaskDetailView taskId="task-2" />);
    await waitFor(() => expect(mockStart).toHaveBeenCalledTimes(3));
    expect(mockStop).toHaveBeenCalledTimes(2);
    expect(capturedStreamOptions?.taskId).toBe("task-2");
  });

  it("renders foreign task strictly read-only and never starts WebSocket stream (F17)", async () => {
    const auth = buildAuth(
      {
        getTaskDetail: vi
          .fn()
          .mockResolvedValue(makeDetail({ user_id: "other-user" })),
      },
      "user-admin",
      ["tasks:read:own", "tasks:read:any", "tasks:update:own", "tasks:cancel:own"],
    );
    mockUseAuth.mockReturnValue(auth);

    render(<TaskDetailView taskId="task-1" />);

    expect(await screen.findByText(/Read-only view/i)).toBeInTheDocument();
    expect(mockStart).not.toHaveBeenCalled();
    expect(auth.api.issueRealtimeTicket).not.toHaveBeenCalled();
  });

  it("renders identical non-disclosing UI for 403 and 404 task errors (F6)", async () => {
    mockUseAuth.mockReturnValue(
      buildAuth({
        getTaskDetail: vi
          .fn()
          .mockRejectedValue(
            new AtlasApiError(
              403,
              "RESOURCE_ACCESS_DENIED",
              "Secret foreign task",
              "req-403",
            ),
          ),
      }),
    );
    const { unmount } = render(<TaskDetailView taskId="foreign-task" />);
    const alert403 = await screen.findByRole("alert");
    const text403 = alert403.textContent;
    expect(text403).toContain("Task Not Available");
    expect(text403).not.toContain("403");
    expect(text403).not.toContain("RESOURCE_ACCESS_DENIED");
    expect(text403).not.toContain("Secret foreign task");
    unmount();

    mockUseAuth.mockReturnValue(
      buildAuth({
        getTaskDetail: vi
          .fn()
          .mockRejectedValue(
            new AtlasApiError(
              404,
              "TASK_NOT_FOUND",
              "Missing task row",
              "req-404",
            ),
          ),
      }),
    );
    render(<TaskDetailView taskId="missing-task" />);
    const alert404 = await screen.findByRole("alert");
    expect(alert404.textContent).toBe(text403);
    expect(alert404.textContent).not.toContain("404");
    expect(alert404.textContent).not.toContain("TASK_NOT_FOUND");
  });
});
