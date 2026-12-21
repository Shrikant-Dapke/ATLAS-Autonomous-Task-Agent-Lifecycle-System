// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import type { ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ApprovalItem,
  DashboardSummary,
  ExecutionSummary,
  PaginatedApprovalsResponse,
  PaginatedExecutionsResponse,
  PaginatedTasksResponse,
  TaskSummary,
} from "@atlas/shared-types";
import { AtlasApiError } from "../../src/lib/api-client";
import DashboardPage from "../../src/app/dashboard/page";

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
  usePathname: () => "/dashboard",
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
  }),
}));

const FUTURE_ISO = new Date(Date.now() + 25 * 60 * 1000).toISOString();
const PAST_ISO = new Date(Date.now() - 10 * 60 * 1000).toISOString();

function makeSummary(
  overrides: Partial<DashboardSummary> = {},
): DashboardSummary {
  return {
    generated_at: "2026-12-20T08:00:00Z",
    tasks: {
      by_status: {
        created: 0,
        understanding: 0,
        planning: 1,
        ready: 0,
        running: 2,
        awaiting_approval: 1,
        replanning: 0,
        verifying: 0,
        completed: 7,
        failed: 2,
        cancelled: 1,
        expired: 0,
      },
      active_total: 4,
    },
    approvals: {
      pending_total: 1,
      next_expires_at: FUTURE_ISO,
    },
    executions: {
      active_total: 2,
      last_24h_by_status: {
        completed: 9,
        failed: 1,
        denied: 2,
        timed_out: 1,
      },
    },
    ...overrides,
  };
}

function makeTask(overrides: Partial<TaskSummary> = {}): TaskSummary {
  return {
    id: "task-1",
    user_id: "user-owner",
    conversation_id: null,
    title: "Weekly Metrics Report",
    objective: "Generate summary metrics for leadership",
    status: "running",
    priority: 1,
    autonomy_level: "assisted",
    data_classification: "internal",
    execution_preferences_json: {},
    intent_json: null,
    current_plan_id: "plan-1",
    result_json: { secret: "SECRET_TASK_RESULT" },
    error_json: { secret: "SECRET_TASK_ERROR" },
    retry_count: 0,
    max_retries: 2,
    replan_count: 0,
    max_replans: 2,
    idempotency_key: null,
    started_at: "2026-12-20T07:50:00Z",
    finished_at: null,
    created_at: "2026-12-20T07:45:00Z",
    updated_at: "2026-12-20T07:55:00Z",
    ...overrides,
  };
}

function makeApproval(overrides: Partial<ApprovalItem> = {}): ApprovalItem {
  return {
    id: "appr-1",
    execution_id: "exec-1",
    user_id: "user-owner",
    request_sequence: 1,
    action_hash: "a".repeat(64),
    action_summary_json: {
      tool_name: "shell.exec",
      tool_version: "1.0.0",
      resolved_target: "cloud_sandbox",
      data_classification: "internal",
      redacted_input: { cmd: "SECRET_INPUT_VALUE" },
    },
    risk_class: "high",
    status: "pending",
    requested_at: "2026-12-20T07:50:00Z",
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
    task_id: "task-1",
    step_id: "step-1",
    agent_version_id: null,
    tool_name: "python.execute",
    tool_version: "2.1.0",
    execution_location: "cloud_sandbox",
    device_id: null,
    workspace_id: null,
    status: "completed",
    autonomy_level: "assisted",
    data_classification: "internal",
    risk_class: "medium",
    attempt: 1,
    idempotency_key: null,
    input_hash: "b".repeat(64),
    input_redacted_json: { code: "SECRET_EXEC_INPUT" },
    output_json: { stdout: "TOP_SECRET_STDOUT_VALUE" },
    error_json: { stderr: "TOP_SECRET_STDERR_VALUE" },
    timeout_seconds: 60,
    started_at: "2026-12-20T07:51:00Z",
    finished_at: "2026-12-20T07:51:12Z",
    created_at: "2026-12-20T07:50:55Z",
    updated_at: "2026-12-20T07:51:12Z",
    ...overrides,
  };
}

function setupAuth({
  permissions = [
    "tasks:read:own",
    "tasks:create",
    "approvals:read:own",
    "executions:read:own",
    "agents:read",
  ],
  apiOverrides = {},
}: {
  permissions?: string[];
  apiOverrides?: Record<string, unknown>;
} = {}) {
  const getDashboardSummary = vi.fn().mockResolvedValue(makeSummary());
  const listTasks = vi.fn().mockResolvedValue({
    items: [makeTask()],
    total: 1,
    limit: 5,
    offset: 0,
  } satisfies PaginatedTasksResponse);
  const listApprovals = vi.fn().mockResolvedValue({
    items: [
      makeApproval({ id: "appr-1", expires_at: FUTURE_ISO }),
      makeApproval({
        id: "appr-overdue",
        action_summary_json: {
          tool_name: "fs.delete",
          tool_version: "1.0.0",
          resolved_target: "local_device",
        },
        expires_at: PAST_ISO,
      }),
    ],
    total: 2,
    limit: 5,
    offset: 0,
  } satisfies PaginatedApprovalsResponse);
  const listExecutions = vi.fn().mockResolvedValue({
    items: [makeExecution()],
    total: 1,
    limit: 5,
    offset: 0,
  } satisfies PaginatedExecutionsResponse);

  const api = {
    getDashboardSummary,
    listTasks,
    listApprovals,
    listExecutions,
    ...apiOverrides,
  };

  mockUseAuth.mockReturnValue({
    user: { id: "user-owner", email: "owner@example.com", roles: ["USER"] },
    profile: { permissions },
    accessToken: "mem-access-token",
    isBootstrapping: false,
    isLoggingOut: false,
    logout: vi.fn(),
    api,
    authedRequest: (fn: (token: string) => Promise<unknown>) =>
      fn("mem-access-token"),
  });

  return api;
}

describe("DashboardPage (Wave 6)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "visible",
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  it("renders loading then populated dashboard with own-scope F5 filters and F19 overdue badge", async () => {
    let resolveSummary!: (val: DashboardSummary) => void;
    const api = setupAuth({
      apiOverrides: {
        getDashboardSummary: vi.fn(
          () =>
            new Promise<DashboardSummary>((resolve) => {
              resolveSummary = resolve;
            }),
        ),
      },
    });

    render(<DashboardPage />);

    expect(screen.getByText("Loading dashboard...")).toBeInTheDocument();

    await act(async () => {
      resolveSummary(makeSummary());
    });

    await waitFor(() => {
      expect(screen.getByText("Weekly Metrics Report")).toBeInTheDocument();
    });

    // F5 own-scope assertions
    expect(api.getDashboardSummary).toHaveBeenCalledWith("mem-access-token");
    expect(api.listTasks).toHaveBeenCalledWith("mem-access-token", {
      user_id: "user-owner",
      limit: 5,
      offset: 0,
    });
    expect(api.listApprovals).toHaveBeenCalledWith("mem-access-token", {
      user_id: "user-owner",
      status: "pending",
      limit: 5,
      offset: 0,
    });
    expect(api.listExecutions).toHaveBeenCalledWith("mem-access-token", {
      user_id: "user-owner",
      limit: 5,
      offset: 0,
    });

    // KPI counts & System Intelligence 24h summary
    const summarySection = screen.getByLabelText("Dashboard summary");
    expect(summarySection).toHaveTextContent("4");
    expect(summarySection).toHaveTextContent("7");
    expect(summarySection).toHaveTextContent("2");
    const intelSection = screen.getByLabelText("System intelligence");
    expect(intelSection).toHaveTextContent("2 active");
    expect(intelSection).toHaveTextContent("9 ok");
    expect(intelSection).toHaveTextContent("2 denied");
    expect(intelSection).toHaveTextContent("1 timed out");

    // F19 overdue pending approval label
    expect(
      screen.getAllByText("Expired (awaiting sweep)").length,
    ).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("Review & Decide")).toHaveAttribute(
      "href",
      "/approvals/appr-1",
    );
    expect(screen.getByText("Inspect")).toHaveAttribute(
      "href",
      "/approvals/appr-overdue",
    );

    // Navigation links
    expect(screen.getByRole("link", { name: /Weekly Metrics Report/i })).toHaveAttribute(
      "href",
      "/tasks/task-1",
    );
    expect(screen.getByRole("link", { name: /python\.execute/i })).toHaveAttribute(
      "href",
      "/executions/exec-1",
    );
    expect(screen.getByRole("link", { name: "New Mission" })).toHaveAttribute(
      "href",
      "/tasks/new",
    );
  });

  it("hides approvals, executions, and New Task when user only has tasks:read:own", async () => {
    const api = setupAuth({
      permissions: ["tasks:read:own"],
      apiOverrides: {
        getDashboardSummary: vi.fn().mockResolvedValue(
          makeSummary({
            approvals: null,
            executions: null,
          }),
        ),
      },
    });

    render(<DashboardPage />);

    await waitFor(() => {
      expect(screen.getByText("Weekly Metrics Report")).toBeInTheDocument();
    });

    expect(api.listApprovals).not.toHaveBeenCalled();
    expect(api.listExecutions).not.toHaveBeenCalled();
    expect(screen.queryByLabelText("Pending approvals")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Recent executions")).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "New Mission" })).not.toBeInTheDocument();
    expect(screen.queryByText("Executions (24h)")).not.toBeInTheDocument();
  });

  it("renders clean empty states and Create your first task CTA", async () => {
    setupAuth({
      apiOverrides: {
        getDashboardSummary: vi.fn().mockResolvedValue(
          makeSummary({
            tasks: { by_status: {}, active_total: 0 },
            approvals: { pending_total: 0, next_expires_at: null },
            executions: { active_total: 0, last_24h_by_status: {} },
          }),
        ),
        listTasks: vi.fn().mockResolvedValue({
          items: [],
          total: 0,
          limit: 5,
          offset: 0,
        }),
        listApprovals: vi.fn().mockResolvedValue({
          items: [],
          total: 0,
          limit: 5,
          offset: 0,
        }),
        listExecutions: vi.fn().mockResolvedValue({
          items: [],
          total: 0,
          limit: 5,
          offset: 0,
        }),
      },
    });

    render(<DashboardPage />);

    await waitFor(() => {
      expect(screen.getByText("No tasks yet")).toBeInTheDocument();
    });

    expect(screen.getByText("No pending approvals", { selector: "p" })).toBeInTheDocument();
    expect(screen.getByText("No recent executions")).toBeInTheDocument();
    expect(
      screen.getByText(/No missions recorded yet/i),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Mission readiness checklist")).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Create your first task" }),
    ).toHaveAttribute("href", "/tasks/new");
  });

  it("renders error state on primary failure and recovers on Retry", async () => {
    const getDashboardSummary = vi
      .fn()
      .mockRejectedValueOnce(
        new AtlasApiError(
          503,
          "SERVICE_UNAVAILABLE",
          "Dashboard temporarily unavailable",
          "req-dash-1",
        ),
      )
      .mockResolvedValueOnce(makeSummary());

    setupAuth({ apiOverrides: { getDashboardSummary } });

    render(<DashboardPage />);

    await waitFor(() => {
      expect(screen.getByText("Failed to load dashboard")).toBeInTheDocument();
    });
    expect(
      screen.getByText("Dashboard temporarily unavailable"),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    await waitFor(() => {
      expect(screen.getByText("Weekly Metrics Report")).toBeInTheDocument();
    });
    expect(getDashboardSummary).toHaveBeenCalledTimes(2);
  });

  it("keeps summary visible with partial-load notice when secondary executions list fails", async () => {
    setupAuth({
      apiOverrides: {
        listExecutions: vi.fn().mockRejectedValue(
          new AtlasApiError(
            500,
            "INTERNAL_ERROR",
            "Database timeout",
            "req-exec-500",
          ),
        ),
      },
    });

    render(<DashboardPage />);

    await waitFor(() => {
      expect(screen.getByText("Weekly Metrics Report")).toBeInTheDocument();
    });

    expect(screen.getByLabelText("Dashboard summary")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(
      "Could not load recent executions.",
    );
  });

  it("supports manual refresh and visibility-aware 15s polling", async () => {
    vi.useFakeTimers();
    const api = setupAuth();

    render(<DashboardPage />);

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(api.getDashboardSummary).toHaveBeenCalledTimes(1);

    // Manual refresh
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(api.getDashboardSummary).toHaveBeenCalledTimes(2);

    // Pause polling when tab is hidden
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "hidden",
    });
    await act(async () => {
      vi.advanceTimersByTime(30_000);
      await Promise.resolve();
    });
    expect(api.getDashboardSummary).toHaveBeenCalledTimes(2);

    // Refresh immediately when tab becomes visible again
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "visible",
    });
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(api.getDashboardSummary).toHaveBeenCalledTimes(3);
  });

  it("escapes XSS payloads (T12) and never renders sensitive execution/task output JSON", async () => {
    const xssTitle = '<img src=x onerror=alert(1)>';
    const xssTool = "<script>alert(1)</script>";

    setupAuth({
      apiOverrides: {
        listTasks: vi.fn().mockResolvedValue({
          items: [makeTask({ title: xssTitle })],
          total: 1,
          limit: 5,
          offset: 0,
        }),
        listApprovals: vi.fn().mockResolvedValue({
          items: [
            makeApproval({
              action_summary_json: {
                tool_name: xssTool,
                tool_version: "1.0.0",
                resolved_target: "cloud_sandbox",
                redacted_input: { secret: "SECRET_APPROVAL_INPUT" },
              },
            }),
          ],
          total: 1,
          limit: 5,
          offset: 0,
        }),
        listExecutions: vi.fn().mockResolvedValue({
          items: [makeExecution({ tool_name: xssTool })],
          total: 1,
          limit: 5,
          offset: 0,
        }),
      },
    });

    const { container } = render(<DashboardPage />);

    await waitFor(() => {
      expect(screen.getByText(xssTitle)).toBeInTheDocument();
    });

    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getAllByText(xssTool).length).toBeGreaterThanOrEqual(2);

    // Ensure raw outputs/inputs are never rendered on the dashboard
    const bodyText = container.textContent ?? "";
    expect(bodyText).not.toContain("TOP_SECRET_STDOUT_VALUE");
    expect(bodyText).not.toContain("TOP_SECRET_STDERR_VALUE");
    expect(bodyText).not.toContain("SECRET_TASK_RESULT");
    expect(bodyText).not.toContain("SECRET_TASK_ERROR");
    expect(bodyText).not.toContain("SECRET_EXEC_INPUT");
    expect(bodyText).not.toContain("SECRET_APPROVAL_INPUT");
  });
});
