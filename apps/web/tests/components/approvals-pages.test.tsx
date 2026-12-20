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
  ExecutionDetailResponse,
  PaginatedApprovalsResponse,
  TaskDetailResponse,
} from "@atlas/shared-types";
import { AtlasApiError } from "../../src/lib/api-client";
import ApprovalsPage from "../../src/app/approvals/page";
import ApprovalDetailPage from "../../src/app/approvals/[approvalId]/page";
import { ApprovalDetailView } from "../../src/components/approvals";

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
  usePathname: () => "/approvals/appr-1",
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
  }),
}));

const HASH_A = "d".repeat(64);
const FUTURE_ISO = new Date(Date.now() + 30 * 60 * 1000).toISOString();

function makeApproval(overrides: Partial<ApprovalItem> = {}): ApprovalItem {
  return {
    id: "appr-1",
    execution_id: "exec-1",
    user_id: "user-owner",
    request_sequence: 1,
    action_hash: HASH_A,
    action_summary_json: {
      tool_name: "python.exec",
      tool_version: "1.0.0",
      resolved_target: "sandbox",
      data_classification: "internal",
      redacted_input: { code: "print(1)" },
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

function makeExecutionDetail(): ExecutionDetailResponse {
  return {
    execution: {
      id: "exec-1",
      user_id: "user-owner",
      task_id: "task-1",
      step_id: "step-1",
      agent_version_id: "agv-1",
      tool_name: "python.exec",
      tool_version: "1.0.0",
      execution_location: "sandbox",
      device_id: null,
      workspace_id: null,
      status: "awaiting_approval",
      autonomy_level: "confirm_risky",
      data_classification: "internal",
      risk_class: "medium",
      attempt: 1,
      idempotency_key: null,
      input_hash: "e".repeat(64),
      input_redacted_json: { code: "print(1)" },
      output_json: null,
      error_json: null,
      timeout_seconds: 60,
      started_at: null,
      finished_at: null,
      created_at: "2026-12-20T06:00:00Z",
      updated_at: "2026-12-20T06:00:00Z",
    },
    invocations: [],
    artifacts: [],
    policy_decisions: [
      {
        id: "pd-1",
        execution_id: "exec-1",
        user_id: "user-owner",
        policy_version: "v1",
        decision: "require_approval",
        risk_class: "medium",
        resolved_target: "sandbox",
        action_hash: HASH_A,
        reason_codes: ["RISK_MEDIUM_CONFIRM", "SANDBOX_TARGET"],
        context_snapshot_json: { mode: "confirm_risky" },
        created_at: "2026-12-20T06:00:00Z",
      },
    ],
    approvals: [],
  };
}

function makeTaskDetail(): TaskDetailResponse {
  return {
    task: {
      id: "task-1",
      user_id: "user-owner",
      conversation_id: null,
      title: "Run diagnostic script",
      objective: "Execute safe Python diagnostic",
      status: "awaiting_approval",
      priority: 1,
      autonomy_level: "confirm_risky",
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
      started_at: null,
      finished_at: null,
      created_at: "2026-12-20T05:55:00Z",
      updated_at: "2026-12-20T06:00:00Z",
    },
    plans: [],
    steps: [
      {
        id: "step-1",
        plan_id: "plan-1",
        task_id: "task-1",
        user_id: "user-owner",
        step_key: "run_py",
        step_order: 1,
        title: "Execute Python",
        description: "Runs print(1)",
        agent_version_id: "agv-1",
        tool_name: "python.exec",
        tool_version: "1.0.0",
        execution_target: "sandbox",
        dependencies: [],
        expected_output: "1",
        verification_criteria: {},
        constraints_json: {},
        input_hash: "f".repeat(64),
        input_redacted_json: { code: "print(1)" },
        input_purged_at: null,
        output_json: null,
        error_json: null,
        status: "awaiting_approval",
        latest_execution_id: "exec-1",
        attempt: 1,
        max_retries: 1,
        started_at: null,
        finished_at: null,
        created_at: "2026-12-20T05:56:00Z",
        updated_at: "2026-12-20T06:00:00Z",
      },
    ],
  };
}

function buildAuth(
  apiOverrides: Record<string, unknown>,
  permissions: string[] = [
    "approvals:read:own",
    "approvals:decide:own",
    "executions:read:own",
    "tasks:read:own",
  ],
) {
  return {
    api: {
      listApprovals: vi.fn(),
      getApproval: vi.fn(),
      approveAction: vi.fn(),
      rejectAction: vi.fn(),
      cancelApproval: vi.fn(),
      getExecutionDetail: vi.fn(),
      getTaskDetail: vi.fn(),
      ...apiOverrides,
    },
    accessToken: "test-token",
    user: { id: "user-owner", roles: ["USER"] },
    profile: { permissions },
    isBootstrapping: false,
    isLoggingOut: false,
    logout: vi.fn(),
    authedRequest: vi.fn((fn: (token: string) => Promise<unknown>) =>
      fn("test-token"),
    ),
  };
}

beforeEach(() => {
  mockUseAuth.mockReset();
});

afterEach(() => {
  cleanup();
});

describe("ApprovalsPage", () => {
  it("fetches own-scope pending approvals, switches to History, filters status, and retries errors (F5)", async () => {
    const pendingRes: PaginatedApprovalsResponse = {
      items: [makeApproval()],
      total: 1,
      limit: 20,
      offset: 0,
    };
    const historyRes: PaginatedApprovalsResponse = {
      items: [makeApproval({ id: "appr-hist", status: "rejected" })],
      total: 1,
      limit: 20,
      offset: 0,
    };

    const listApprovals = vi
      .fn()
      .mockResolvedValueOnce(pendingRes)
      .mockResolvedValueOnce(historyRes)
      .mockResolvedValueOnce(historyRes);

    mockUseAuth.mockReturnValue(buildAuth({ listApprovals }));

    render(<ApprovalsPage />);

    await waitFor(() => {
      expect(listApprovals).toHaveBeenCalledWith("test-token", {
        user_id: "user-owner",
        status: "pending",
        limit: 20,
        offset: 0,
      });
    });

    fireEvent.click(screen.getByRole("tab", { name: "History" }));
    await waitFor(() => {
      expect(listApprovals).toHaveBeenCalledWith("test-token", {
        user_id: "user-owner",
        status: undefined,
        limit: 20,
        offset: 0,
      });
    });

    fireEvent.click(screen.getByRole("button", { name: "Rejected" }));
    await waitFor(() => {
      expect(listApprovals).toHaveBeenCalledWith("test-token", {
        user_id: "user-owner",
        status: "rejected",
        limit: 20,
        offset: 0,
      });
    });
  });

  it("renders ErrorState and retries on click", async () => {
    const listApprovals = vi
      .fn()
      .mockRejectedValueOnce(
        new AtlasApiError(500, "SERVER_ERR", "Database busy", "req-list-1"),
      )
      .mockResolvedValueOnce({
        items: [],
        total: 0,
        limit: 20,
        offset: 0,
      });

    mockUseAuth.mockReturnValue(buildAuth({ listApprovals }));

    render(<ApprovalsPage />);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Database busy");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    await waitFor(() => {
      expect(screen.getByText("No pending approvals")).toBeInTheDocument();
    });
    expect(listApprovals).toHaveBeenCalledTimes(2);
  });
});

describe("ApprovalDetailPage and ApprovalDetailView", () => {
  it("awaits Next.js 15 async params, renders linked policy/task details, and submits exact expected_action_hash", async () => {
    const pendingApproval = makeApproval();
    const approvedApproval = makeApproval({
      status: "approved",
      decided_at: "2026-12-20T06:05:00Z",
      decided_by: "user-owner",
    });

    const getApproval = vi
      .fn()
      .mockResolvedValueOnce(pendingApproval)
      .mockResolvedValueOnce(approvedApproval);
    const getExecutionDetail = vi
      .fn()
      .mockResolvedValue(makeExecutionDetail());
    const getTaskDetail = vi.fn().mockResolvedValue(makeTaskDetail());
    const approveAction = vi.fn().mockResolvedValue(approvedApproval);

    const auth = buildAuth({
      getApproval,
      getExecutionDetail,
      getTaskDetail,
      approveAction,
    });
    mockUseAuth.mockReturnValue(auth);

    const pageElement = await ApprovalDetailPage({
      params: Promise.resolve({ approvalId: "appr-1" }),
    });
    render(pageElement);

    expect(
      await screen.findByText("RISK_MEDIUM_CONFIRM"),
    ).toBeInTheDocument();
    expect(screen.getByText("SANDBOX_TARGET")).toBeInTheDocument();
    expect(screen.getByText("Run diagnostic script")).toBeInTheDocument();
    expect(screen.getByText(/Step 1: Execute Python/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Approve Action" }));

    await waitFor(() => {
      expect(approveAction).toHaveBeenCalledWith("test-token", "appr-1", {
        expected_action_hash: HASH_A,
      });
    });
    expect(auth.authedRequest).toHaveBeenCalled();
    expect(getApproval).toHaveBeenCalledTimes(2);
  });

  it("keeps approval view usable when secondary execution fetch fails (best-effort)", async () => {
    const approval = makeApproval();
    const approveAction = vi.fn().mockResolvedValue(approval);
    const getExecutionDetail = vi
      .fn()
      .mockRejectedValue(
        new AtlasApiError(500, "INTERNAL_ERROR", "Exec service down", "req-e1"),
      );

    mockUseAuth.mockReturnValue(
      buildAuth({
        getApproval: vi.fn().mockResolvedValue(approval),
        getExecutionDetail,
        approveAction,
      }),
    );

    render(<ApprovalDetailView approvalId="appr-1" />);

    expect(
      await screen.findByText(
        /Linked execution and policy decision details could not be loaded/i,
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Policy decisions are unavailable/i),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Approve Action" }));
    await waitFor(() => {
      expect(approveAction).toHaveBeenCalledWith("test-token", "appr-1", {
        expected_action_hash: HASH_A,
      });
    });
  });

  it("skips secondary execution fetch when user lacks executions:read:own", async () => {
    const getExecutionDetail = vi.fn();
    mockUseAuth.mockReturnValue(
      buildAuth(
        {
          getApproval: vi.fn().mockResolvedValue(makeApproval()),
          getExecutionDetail,
        },
        ["approvals:read:own", "approvals:decide:own"],
      ),
    );

    render(<ApprovalDetailView approvalId="appr-1" />);

    expect(
      await screen.findByText(/require executions:read:own permission/i),
    ).toBeInTheDocument();
    expect(getExecutionDetail).not.toHaveBeenCalled();
  });

  it("renders identical non-disclosing UI for 403 and 404 approval errors (F6)", async () => {
    mockUseAuth.mockReturnValue(
      buildAuth({
        getApproval: vi
          .fn()
          .mockRejectedValue(
            new AtlasApiError(
              403,
              "RESOURCE_ACCESS_DENIED",
              "Secret foreign resource",
              "req-403",
            ),
          ),
      }),
    );
    const { unmount } = render(<ApprovalDetailView approvalId="foreign-id" />);
    const alert403 = await screen.findByRole("alert");
    const text403 = alert403.textContent;
    expect(text403).toContain("Approval Not Available");
    expect(text403).toContain(
      "This approval request could not be found or you do not have access to view it.",
    );
    expect(text403).not.toContain("403");
    expect(text403).not.toContain("RESOURCE_ACCESS_DENIED");
    expect(text403).not.toContain("Secret foreign resource");
    unmount();

    mockUseAuth.mockReturnValue(
      buildAuth({
        getApproval: vi
          .fn()
          .mockRejectedValue(
            new AtlasApiError(
              404,
              "APPROVAL_NOT_FOUND",
              "No such approval row",
              "req-404",
            ),
          ),
      }),
    );
    render(<ApprovalDetailView approvalId="missing-id" />);
    const alert404 = await screen.findByRole("alert");
    const text404 = alert404.textContent;
    expect(text404).toBe(text403);
    expect(text404).not.toContain("404");
    expect(text404).not.toContain("APPROVAL_NOT_FOUND");
    expect(text404).not.toContain("No such approval row");
  });
});
