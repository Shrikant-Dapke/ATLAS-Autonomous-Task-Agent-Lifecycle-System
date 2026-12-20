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
  ExecutionArtifactItem,
  ExecutionSummary,
  ToolInvocationItem,
} from "@atlas/shared-types";
import {
  ArtifactList,
  ExecutionFilters,
  ExecutionOverview,
  ExecutionTable,
  InvocationAttempts,
} from "../../src/components/executions";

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

const VALID_TASK_UUID = "11111111-2222-4333-8444-555555555555";
const HASH_A = "a".repeat(64);
const OWNER_PERMS = [
  "executions:read:own",
  "executions:cancel:own",
  "tools:execute",
  "approvals:decide:own",
  "artifacts:read:own",
];

function makeExecution(
  overrides: Partial<ExecutionSummary> = {},
): ExecutionSummary {
  return {
    id: "exec-1",
    user_id: "user-owner",
    task_id: null,
    step_id: null,
    agent_version_id: null,
    tool_name: "terminal.exec",
    tool_version: "1.0.0",
    execution_location: "sandbox",
    device_id: null,
    workspace_id: null,
    status: "completed",
    autonomy_level: "confirm_risky",
    data_classification: "internal",
    risk_class: "medium",
    attempt: 1,
    idempotency_key: null,
    input_hash: HASH_A,
    input_redacted_json: { command: "echo ok" },
    output_json: { stdout: "ok" },
    error_json: null,
    timeout_seconds: 60,
    started_at: "2026-12-20T06:00:00Z",
    finished_at: "2026-12-20T06:00:05Z",
    created_at: "2026-12-20T05:59:58Z",
    updated_at: "2026-12-20T06:00:05Z",
    ...overrides,
  };
}

function makeInvocation(
  overrides: Partial<ToolInvocationItem> = {},
): ToolInvocationItem {
  return {
    id: "inv-1",
    execution_id: "exec-1",
    attempt: 1,
    tool_name: "terminal.exec",
    tool_version: "1.0.0",
    execution_location: "sandbox",
    input_hash: HASH_A,
    status: "failed",
    exit_code: 2,
    output_bytes: 2048,
    duration_ms: 1450,
    error_code: "NON_ZERO_EXIT",
    created_at: "2026-12-20T06:00:05Z",
    ...overrides,
  };
}

function makeArtifact(
  overrides: Partial<ExecutionArtifactItem> = {},
): ExecutionArtifactItem {
  return {
    id: "art-1",
    execution_id: "exec-1",
    filename: "report.txt",
    media_type: "text/plain",
    sha256: "b".repeat(64),
    size_bytes: 1024,
    created_at: "2026-12-20T06:00:05Z",
    ...overrides,
  };
}

function makeApproval(): ApprovalItem {
  return {
    id: "appr-new-9",
    execution_id: "exec-1",
    user_id: "user-owner",
    request_sequence: 2,
    action_hash: HASH_A,
    action_summary_json: {},
    risk_class: "high",
    status: "pending",
    requested_at: "2026-12-20T06:05:00Z",
    expires_at: "2026-12-20T06:35:00Z",
    decided_at: null,
    decided_by: null,
    decision_reason: null,
    consumed_at: null,
    consumed_by_attempt: null,
  };
}

describe("ExecutionFilters", () => {
  it("applies status, toolName, and valid UUID taskId, and clears active filters", () => {
    const onApply = vi.fn();
    const onClear = vi.fn();

    render(
      <ExecutionFilters
        values={{ status: "", toolName: "", taskId: "" }}
        onApply={onApply}
        onClear={onClear}
      />,
    );

    fireEvent.change(screen.getByLabelText("Status"), {
      target: { value: "failed" },
    });
    fireEvent.change(screen.getByLabelText("Tool Name"), {
      target: { value: "  python.exec  " },
    });
    fireEvent.change(screen.getByLabelText("Task ID"), {
      target: { value: `  ${VALID_TASK_UUID}  ` },
    });
    fireEvent.click(screen.getByRole("button", { name: "Apply Filters" }));

    expect(onApply).toHaveBeenCalledWith({
      status: "failed",
      toolName: "python.exec",
      taskId: VALID_TASK_UUID,
    });

    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(onClear).toHaveBeenCalledTimes(1);
  });

  it("rejects invalid UUID taskId inline without calling onApply", () => {
    const onApply = vi.fn();
    render(
      <ExecutionFilters
        values={{ status: "", toolName: "", taskId: "" }}
        onApply={onApply}
        onClear={vi.fn()}
      />,
    );

    fireEvent.change(screen.getByLabelText("Task ID"), {
      target: { value: "not-a-uuid" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Apply Filters" }));

    expect(onApply).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Task ID must be a valid UUID.",
    );
  });
});

describe("ExecutionTable", () => {
  it("renders default and filtered empty states", () => {
    const onClearFilters = vi.fn();
    const { rerender } = render(
      <ExecutionTable items={[]} hasActiveFilters={false} />,
    );
    expect(screen.getByText("No executions yet")).toBeInTheDocument();

    rerender(
      <ExecutionTable
        items={[]}
        hasActiveFilters={true}
        onClearFilters={onClearFilters}
      />,
    );
    expect(screen.getByText("No matching executions")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear Filters" }));
    expect(onClearFilters).toHaveBeenCalledTimes(1);
  });

  it("renders execution rows with duration, task link, inspect link, and escapes XSS (T12)", () => {
    const xssTool = '<script>window.__t=1</script><img src=x onerror="alert(1)">';
    const { container } = render(
      <ExecutionTable
        hasActiveFilters={false}
        items={[
          makeExecution({
            id: "exec-linked",
            task_id: VALID_TASK_UUID,
            tool_name: xssTool,
          }),
        ]}
      />,
    );

    const table = screen.getByRole("table");
    expect(within(table).getByText("5.00s")).toBeInTheDocument();
    expect(within(table).getByRole("link", { name: "Inspect" })).toHaveAttribute(
      "href",
      "/executions/exec-linked",
    );
    const taskLink = within(table).getByTitle(VALID_TASK_UUID);
    expect(taskLink).toHaveAttribute("href", `/tasks/${VALID_TASK_UUID}`);
    expect(within(table).getByText(new RegExp(xssTool.slice(0, 15)))).toBeInTheDocument();
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
  });
});

describe("ExecutionOverview", () => {
  it("allows owner to retry a direct failed execution after confirmation", async () => {
    const execution = makeExecution({ status: "failed", task_id: null });
    const onRetry = vi.fn().mockResolvedValue(execution);
    const onRefresh = vi.fn().mockResolvedValue(null);

    render(
      <ExecutionOverview
        execution={execution}
        currentUserId="user-owner"
        permissions={OWNER_PERMS}
        onCancel={vi.fn()}
        onRetry={onRetry}
        onRequestReapproval={vi.fn()}
        onRefresh={onRefresh}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Retry Execution" }));
    expect(onRetry).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Confirm Retry" }));

    await waitFor(() => expect(onRetry).toHaveBeenCalledTimes(1));
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("status")).toHaveTextContent(
      "Execution Retry Submitted",
    );
  });

  it("allows owner to request re-approval for an expired direct execution and links to new approval", async () => {
    const execution = makeExecution({ status: "expired", task_id: null });
    const onRequestReapproval = vi.fn().mockResolvedValue(makeApproval());
    const onRefresh = vi.fn().mockResolvedValue(null);

    render(
      <ExecutionOverview
        execution={execution}
        currentUserId="user-owner"
        permissions={OWNER_PERMS}
        onCancel={vi.fn()}
        onRetry={vi.fn()}
        onRequestReapproval={onRequestReapproval}
        onRefresh={onRefresh}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Request Re-approval" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Confirm Request" }));

    await waitFor(() => expect(onRequestReapproval).toHaveBeenCalledTimes(1));
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole("link", { name: "Review Approval" }),
    ).toHaveAttribute("href", "/approvals/appr-new-9");
  });

  it("allows owner to cancel an active execution with optional reason", async () => {
    const execution = makeExecution({ status: "running", task_id: null });
    const onCancel = vi.fn().mockResolvedValue(execution);
    const onRefresh = vi.fn().mockResolvedValue(null);

    render(
      <ExecutionOverview
        execution={execution}
        currentUserId="user-owner"
        permissions={OWNER_PERMS}
        onCancel={onCancel}
        onRetry={vi.fn()}
        onRequestReapproval={vi.fn()}
        onRefresh={onRefresh}
      />,
    );

    expect(
      screen.getByText("Tool output is persisted and displayed upon completion."),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Cancel Execution" }));
    fireEvent.change(screen.getByLabelText(/Cancellation reason/i), {
      target: { value: "  Stop run  " },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Confirm Cancellation" }),
    );

    await waitFor(() =>
      expect(onCancel).toHaveBeenCalledWith({ reason: "Stop run" }),
    );
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it("hides direct retry and re-approval for task-linked executions (R6)", () => {
    const execution = makeExecution({
      status: "failed",
      task_id: VALID_TASK_UUID,
    });
    render(
      <ExecutionOverview
        execution={execution}
        currentUserId="user-owner"
        permissions={OWNER_PERMS}
        onCancel={vi.fn()}
        onRetry={vi.fn()}
        onRequestReapproval={vi.fn()}
        onRefresh={vi.fn()}
      />,
    );

    expect(
      screen.queryByRole("button", { name: "Retry Execution" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Request Re-approval" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Manage via Parent Task" }),
    ).toHaveAttribute("href", `/tasks/${VALID_TASK_UUID}`);
  });

  it("hides all lifecycle controls for foreign executions (F17)", () => {
    const execution = makeExecution({ status: "running", task_id: null });
    render(
      <ExecutionOverview
        execution={execution}
        currentUserId="user-admin"
        permissions={["executions:read:any", "executions:cancel:own", "tools:execute"]}
        onCancel={vi.fn()}
        onRetry={vi.fn()}
        onRequestReapproval={vi.fn()}
        onRefresh={vi.fn()}
      />,
    );

    expect(screen.getByText(/Read-only view/i)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Cancel Execution" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Retry Execution" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Request Re-approval" }),
    ).not.toBeInTheDocument();
  });

  it("keeps output_json and error_json collapsed by default and escapes XSS when expanded (F7/T12/T13)", () => {
    const xss = '<script>window.__o=1</script><img src=x onerror="alert(1)">';
    const { container } = render(
      <ExecutionOverview
        execution={makeExecution({
          output_json: { raw: xss },
          error_json: { detail: xss },
        })}
        currentUserId="user-owner"
        permissions={OWNER_PERMS}
        onCancel={vi.fn()}
        onRetry={vi.fn()}
        onRequestReapproval={vi.fn()}
        onRefresh={vi.fn()}
      />,
    );

    expect(
      screen.getAllByText(/May contain sensitive data/i).length,
    ).toBeGreaterThanOrEqual(2);
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(screen.queryByText(new RegExp(xss))).not.toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", { name: /Show Execution Output/i }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: /Show Execution Error/i }),
    );
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(
      screen.getAllByText(/<script>window\.__o=1<\/script>/).length,
    ).toBe(2);
  });
});

describe("InvocationAttempts", () => {
  it("renders empty state and populated invocation telemetry", () => {
    const { rerender } = render(<InvocationAttempts invocations={[]} />);
    expect(
      screen.getByText("No tool invocation attempts recorded yet."),
    ).toBeInTheDocument();

    rerender(<InvocationAttempts invocations={[makeInvocation()]} />);
    expect(screen.getByText("Attempt #1")).toBeInTheDocument();
    expect(screen.getByText("2")).toBeInTheDocument();
    expect(screen.getByText("1.45s")).toBeInTheDocument();
    expect(screen.getByText("2.0 KB")).toBeInTheDocument();
    expect(screen.getByText("NON_ZERO_EXIT")).toBeInTheDocument();
  });
});

describe("ArtifactList", () => {
  it("handles empty state, owner download, foreign restriction, missing permission, and XSS filename (F17/T12)", async () => {
    const onDownload = vi.fn().mockResolvedValue(undefined);
    const { rerender, container } = render(
      <ArtifactList
        artifacts={[]}
        canDownload={true}
        isForeign={false}
        onDownload={onDownload}
      />,
    );
    expect(
      screen.getByText("No artifacts produced by this execution."),
    ).toBeInTheDocument();

    const xssFilename = '<img src=x onerror="alert(9)">report.txt';
    const artifact = makeArtifact({ filename: xssFilename });

    rerender(
      <ArtifactList
        artifacts={[artifact]}
        canDownload={true}
        isForeign={false}
        onDownload={onDownload}
      />,
    );
    expect(screen.getByText(xssFilename)).toBeInTheDocument();
    expect(container.querySelector("img")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Download" }));
    await waitFor(() => expect(onDownload).toHaveBeenCalledWith(artifact));

    rerender(
      <ArtifactList
        artifacts={[artifact]}
        canDownload={false}
        isForeign={true}
        onDownload={onDownload}
      />,
    );
    expect(
      screen.getByText("Artifact downloads are restricted to the execution owner."),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Download" }),
    ).not.toBeInTheDocument();

    rerender(
      <ArtifactList
        artifacts={[artifact]}
        canDownload={false}
        isForeign={false}
        onDownload={onDownload}
      />,
    );
    expect(
      screen.getByText(/lacks artifacts:read:own permission/i),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Download" }),
    ).not.toBeInTheDocument();
  });
});
