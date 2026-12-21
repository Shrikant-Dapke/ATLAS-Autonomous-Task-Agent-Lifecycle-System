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
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ApprovalItem,
  ExecutionDetailResponse,
  TaskDetailResponse,
} from "@atlas/shared-types";
import { AtlasApiError } from "../../src/lib/api-client";
import {
  ApprovalHistory,
  ApprovalQueue,
  ApprovalSummaryCard,
  DecisionPanel,
} from "../../src/components/approvals";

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

afterEach(() => {
  cleanup();
});

const HASH_A = "a".repeat(64);
const FUTURE_ISO = new Date(Date.now() + 30 * 60 * 1000).toISOString();
const PAST_ISO = "2020-01-01T00:00:00Z";

function makeApproval(overrides: Partial<ApprovalItem> = {}): ApprovalItem {
  return {
    id: "appr-1",
    execution_id: "exec-1",
    user_id: "user-owner",
    request_sequence: 1,
    action_hash: HASH_A,
    action_summary_json: {
      tool_name: "terminal.exec",
      tool_version: "1.0.0",
      resolved_target: "sandbox",
      data_classification: "internal",
      redacted_input: { command: "ls -la" },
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

function makeExecutionDetail(
  overrides: Partial<ExecutionDetailResponse["execution"]> = {},
): ExecutionDetailResponse {
  return {
    execution: {
      id: "exec-1",
      user_id: "user-owner",
      task_id: "task-1",
      step_id: "step-1",
      agent_version_id: "agv-1",
      tool_name: "terminal.exec",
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
      input_hash: "b".repeat(64),
      input_redacted_json: { command: "ls -la" },
      output_json: null,
      error_json: null,
      timeout_seconds: 60,
      started_at: null,
      finished_at: null,
      created_at: "2026-12-20T06:00:00Z",
      updated_at: "2026-12-20T06:00:00Z",
      ...overrides,
    },
    invocations: [],
    artifacts: [],
    policy_decisions: [],
    approvals: [],
  };
}

function makeTaskDetail(objective = "Inspect workspace directory"): TaskDetailResponse {
  return {
    task: {
      id: "task-1",
      user_id: "user-owner",
      conversation_id: null,
      title: "Workspace Check",
      objective,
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
        step_key: "inspect",
        step_order: 1,
        title: "List Files",
        description: "List directory contents",
        agent_version_id: "agv-1",
        tool_name: "terminal.exec",
        tool_version: "1.0.0",
        execution_target: "sandbox",
        dependencies: [],
        expected_output: "Directory listing",
        verification_criteria: {},
        constraints_json: {},
        input_hash: "c".repeat(64),
        input_redacted_json: { command: "ls -la" },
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

describe("ApprovalQueue", () => {
  it("renders empty state when there are no pending approvals", () => {
    render(<ApprovalQueue items={[]} />);
    expect(screen.getByText("No pending approvals")).toBeInTheDocument();
  });

  it("renders pending approval rows with review links and marks overdue rows (F19/T6)", () => {
    render(
      <ApprovalQueue
        items={[
          makeApproval({ id: "appr-active" }),
          makeApproval({
            id: "appr-overdue",
            expires_at: PAST_ISO,
            risk_class: "high",
          }),
        ]}
      />,
    );

    const table = screen.getByRole("table");
    const activeLink = within(table).getByRole("link", {
      name: "Review & Decide",
    });
    expect(activeLink).toHaveAttribute("href", "/approvals/appr-active");

    const overdueLink = within(table).getByRole("link", { name: "Inspect" });
    expect(overdueLink).toHaveAttribute("href", "/approvals/appr-overdue");
    expect(
      within(table).getAllByText("Expired (awaiting sweep)").length,
    ).toBeGreaterThanOrEqual(1);
  });

  it("renders untrusted tool and target strings strictly as escaped text (T12)", () => {
    const xss = '<script>window.__q=1</script><img src=x onerror="alert(1)">';
    const { container } = render(
      <ApprovalQueue
        items={[
          makeApproval({
            action_summary_json: {
              tool_name: xss,
              resolved_target: xss,
            },
          }),
        ]}
      />,
    );

    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getAllByText(xss).length).toBeGreaterThanOrEqual(1);
  });
});

describe("ApprovalHistory", () => {
  it("renders contextual empty states with and without status filter", () => {
    const { rerender } = render(
      <ApprovalHistory items={[]} statusFilter="" />,
    );
    expect(screen.getByText("No matching approvals")).toBeInTheDocument();
    expect(
      screen.getByText(/approval decisions, expirations, and cancellations/i),
    ).toBeInTheDocument();

    rerender(<ApprovalHistory items={[]} statusFilter="rejected" />);
    expect(
      screen.getByText('No approvals found with status "rejected".'),
    ).toBeInTheDocument();
  });

  it("renders decision metadata and escapes XSS payloads in reasons (T12)", () => {
    const xssReason = '<img src=x onerror="alert(2)">denied';
    const { container } = render(
      <ApprovalHistory
        statusFilter=""
        items={[
          makeApproval({
            id: "appr-hist-1",
            status: "approved",
            decided_at: "2026-12-20T06:05:00Z",
            consumed_at: "2026-12-20T06:06:00Z",
            consumed_by_attempt: 1,
            decision_reason: xssReason,
          }),
        ]}
      />,
    );

    const table = screen.getByRole("table");
    expect(within(table).getByText(/attempt 1/i)).toBeInTheDocument();
    expect(within(table).getByText(xssReason)).toBeInTheDocument();
    expect(
      within(table).getByRole("link", { name: "View Details" }),
    ).toHaveAttribute("href", "/approvals/appr-hist-1");
    expect(container.querySelector("img")).toBeNull();
  });
});

describe("ApprovalSummaryCard", () => {
  it("renders summary grid, linked task/step, secondary notice, redacted input, and audit section", () => {
    const xssObjective = '<script>window.__obj=1</script>Check repo';
    const { container } = render(
      <ApprovalSummaryCard
        approval={makeApproval({
          status: "approved",
          decided_at: "2026-12-20T06:05:00Z",
          decided_by: "user-owner",
          decision_reason: "Looks safe",
        })}
        executionDetail={makeExecutionDetail()}
        taskDetail={makeTaskDetail(xssObjective)}
        secondaryNotice="Partial context notice."
        isLocallyExpired={false}
        onExpire={vi.fn()}
      />,
    );

    expect(screen.getByText("Partial context notice.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "exec-1" })).toHaveAttribute(
      "href",
      "/executions/exec-1",
    );
    expect(screen.getByRole("link", { name: "View Task" })).toHaveAttribute(
      "href",
      "/tasks/task-1",
    );
    expect(screen.getByText(/Step 1: List Files/i)).toBeInTheDocument();
    expect(screen.getByText(xssObjective)).toBeInTheDocument();
    expect(screen.getByText("Looks safe")).toBeInTheDocument();
    // Sensitive redacted action input must remain collapsed by default (T12/T13).
    expect(screen.queryByText(/"command": "ls -la"/)).not.toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: /Show Redacted Action Input/i }),
    );
    expect(screen.getByText(/"command": "ls -la"/)).toBeInTheDocument();
    expect(container.querySelector("script")).toBeNull();
  });
});

describe("DecisionPanel", () => {
  const OWNER_PERMS = ["approvals:read:own", "approvals:decide:own"];

  it("submits exact expected_action_hash and trimmed reason for medium-risk approve (T3)", async () => {
    const approval = makeApproval({ risk_class: "medium" });
    const onApprove = vi.fn().mockResolvedValue(approval);
    const onRefresh = vi.fn().mockResolvedValue(null);

    render(
      <DecisionPanel
        approval={approval}
        currentUserId="user-owner"
        permissions={OWNER_PERMS}
        isLocallyExpired={false}
        onApprove={onApprove}
        onReject={vi.fn()}
        onCancel={vi.fn()}
        onRefresh={onRefresh}
      />,
    );

    fireEvent.change(screen.getByLabelText(/Decision reason/i), {
      target: { value: "  Verified command  " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Approve Action" }));

    await waitFor(() => {
      expect(onApprove).toHaveBeenCalledWith({
        expected_action_hash: HASH_A,
        reason: "Verified command",
      });
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("status")).toHaveTextContent("Decision Recorded");
  });

  it("requires confirmation dialog for high/critical risk approve with hash summary (T3)", async () => {
    const approval = makeApproval({ risk_class: "critical" });
    const onApprove = vi.fn().mockResolvedValue(approval);
    const onRefresh = vi.fn().mockResolvedValue(null);

    render(
      <DecisionPanel
        approval={approval}
        currentUserId="user-owner"
        permissions={OWNER_PERMS}
        isLocallyExpired={false}
        onApprove={onApprove}
        onReject={vi.fn()}
        onCancel={vi.fn()}
        onRefresh={onRefresh}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Approve Action" }));
    expect(onApprove).not.toHaveBeenCalled();

    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("Confirm High-Risk Approval");
    expect(dialog).toHaveTextContent("terminal.exec");
    expect(dialog).toHaveTextContent("sandbox");
    expect(dialog).toHaveTextContent("internal");
    expect(dialog).toHaveTextContent(HASH_A);

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Confirm Approval" }),
    );
    await waitFor(() => {
      expect(onApprove).toHaveBeenCalledWith({
        expected_action_hash: HASH_A,
      });
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it("requires confirmation for reject and cancel actions", async () => {
    const approval = makeApproval();
    const onReject = vi.fn().mockResolvedValue(approval);
    const onCancel = vi.fn().mockResolvedValue(approval);
    const onRefresh = vi.fn().mockResolvedValue(null);

    render(
      <DecisionPanel
        approval={approval}
        currentUserId="user-owner"
        permissions={OWNER_PERMS}
        isLocallyExpired={false}
        onApprove={vi.fn()}
        onReject={onReject}
        onCancel={onCancel}
        onRefresh={onRefresh}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Reject Action" }));
    expect(onReject).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Confirm Rejection" }));
    await waitFor(() => expect(onReject).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole("button", { name: "Cancel Request" }));
    expect(onCancel).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole("button", { name: "Confirm Cancellation" }),
    );
    await waitFor(() => expect(onCancel).toHaveBeenCalledTimes(1));
    expect(onRefresh).toHaveBeenCalledTimes(2);
  });

  it("hides decision controls for non-owner ADMIN without cancel:any (D4/T2/F17)", () => {
    render(
      <DecisionPanel
        approval={makeApproval()}
        currentUserId="user-admin"
        permissions={["approvals:read:any", "approvals:decide:own"]}
        isLocallyExpired={false}
        onApprove={vi.fn()}
        onReject={vi.fn()}
        onCancel={vi.fn()}
        onRefresh={vi.fn()}
      />,
    );

    expect(screen.getByText("Read-only view")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Approve Action" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Reject Action" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Cancel/i }),
    ).not.toBeInTheDocument();
  });

  it("shows only Administrative Cancellation for non-owner SUPER_ADMIN on pending approval (D4/T2)", async () => {
    const approval = makeApproval();
    const onCancel = vi.fn().mockResolvedValue(approval);
    const onRefresh = vi.fn().mockResolvedValue(null);

    render(
      <DecisionPanel
        approval={approval}
        currentUserId="user-superadmin"
        permissions={["approvals:read:any", "approvals:cancel:any"]}
        isLocallyExpired={false}
        onApprove={vi.fn()}
        onReject={vi.fn()}
        onCancel={onCancel}
        onRefresh={onRefresh}
      />,
    );

    expect(
      screen.queryByRole("button", { name: "Approve Action" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Reject Action" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText(/Administrative Cancellation/i),
    ).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/Cancellation reason/i), {
      target: { value: "Security hold" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Cancel Pending Approval" }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Confirm Cancellation" }),
    );
    await waitFor(() => {
      expect(onCancel).toHaveBeenCalledWith({ reason: "Security hold" });
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it("shows security warning and refreshes on 409 APPROVAL_HASH_MISMATCH (T3)", async () => {
    const onRefresh = vi.fn().mockResolvedValue(null);
    const onApprove = vi
      .fn()
      .mockRejectedValue(
        new AtlasApiError(
          409,
          "APPROVAL_HASH_MISMATCH",
          "Hash changed",
          "req-hash-1",
        ),
      );

    render(
      <DecisionPanel
        approval={makeApproval()}
        currentUserId="user-owner"
        permissions={OWNER_PERMS}
        isLocallyExpired={false}
        onApprove={onApprove}
        onReject={vi.fn()}
        onCancel={vi.fn()}
        onRefresh={onRefresh}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Approve Action" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Security Warning: Action Hash Mismatch");
    expect(alert).toHaveTextContent("Code: APPROVAL_HASH_MISMATCH");
    expect(alert).toHaveTextContent("Request ID: req-hash-1");
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it("shows conflict alert and refreshes on 409 APPROVAL_ALREADY_DECIDED and APPROVAL_EXPIRED (T4/T6)", async () => {
    const onRefresh = vi.fn().mockResolvedValue(null);
    const onApprove = vi
      .fn()
      .mockRejectedValueOnce(
        new AtlasApiError(
          409,
          "APPROVAL_ALREADY_DECIDED",
          "Already decided",
          "req-c1",
        ),
      )
      .mockRejectedValueOnce(
        new AtlasApiError(409, "APPROVAL_EXPIRED", "Expired", "req-c2"),
      );

    render(
      <DecisionPanel
        approval={makeApproval()}
        currentUserId="user-owner"
        permissions={OWNER_PERMS}
        isLocallyExpired={false}
        onApprove={onApprove}
        onReject={vi.fn()}
        onCancel={vi.fn()}
        onRefresh={onRefresh}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Approve Action" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Code: APPROVAL_ALREADY_DECIDED",
    );

    fireEvent.click(screen.getByRole("button", { name: "Approve Action" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Code: APPROVAL_EXPIRED",
    );
    expect(onRefresh).toHaveBeenCalledTimes(2);
  });

  it("refreshes authoritative state on 5xx server error (T3)", async () => {
    const onRefresh = vi.fn().mockResolvedValue(null);
    const onApprove = vi
      .fn()
      .mockRejectedValue(
        new AtlasApiError(
          503,
          "QUEUE_UNAVAILABLE",
          "Worker queue unavailable",
          "req-503",
        ),
      );

    render(
      <DecisionPanel
        approval={makeApproval()}
        currentUserId="user-owner"
        permissions={OWNER_PERMS}
        isLocallyExpired={false}
        onApprove={onApprove}
        onReject={vi.fn()}
        onCancel={vi.fn()}
        onRefresh={onRefresh}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Approve Action" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Server Error");
    expect(alert).toHaveTextContent("Request ID: req-503");
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it("disables approve and reject when pending approval is locally expired or overdue (T6/F19)", () => {
    render(
      <DecisionPanel
        approval={makeApproval({ expires_at: FUTURE_ISO })}
        currentUserId="user-owner"
        permissions={OWNER_PERMS}
        isLocallyExpired={true}
        onApprove={vi.fn()}
        onReject={vi.fn()}
        onCancel={vi.fn()}
        onRefresh={vi.fn()}
      />,
    );

    expect(screen.getByText("Expired (awaiting sweep)")).toBeInTheDocument();
    expect(
      screen.getByText(/Approve and reject controls are disabled/i),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Approve Action" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Reject Action" }),
    ).not.toBeInTheDocument();
  });
});
