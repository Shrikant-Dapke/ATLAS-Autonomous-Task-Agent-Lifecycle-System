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
  ExecutionDetailResponse,
  PaginatedExecutionsResponse,
} from "@atlas/shared-types";
import { AtlasApiError } from "../../src/lib/api-client";
import ExecutionsPage from "../../src/app/executions/page";
import ExecutionDetailPage from "../../src/app/executions/[executionId]/page";
import { ExecutionDetailView } from "../../src/components/executions";

const mockUseAuth = vi.fn();
const mockReplace = vi.fn();
let mockSearchParamsString = "";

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
  usePathname: () => "/executions",
  useRouter: () => ({
    push: vi.fn(),
    replace: mockReplace,
  }),
  useSearchParams: () => new URLSearchParams(mockSearchParamsString),
}));

const VALID_TASK_UUID = "11111111-2222-4333-8444-555555555555";
const HASH_A = "c".repeat(64);
const FUTURE_ISO = new Date(Date.now() + 30 * 60 * 1000).toISOString();

function makeDetail(
  executionOverrides: Partial<ExecutionDetailResponse["execution"]> = {},
): ExecutionDetailResponse {
  return {
    execution: {
      id: "exec-1",
      user_id: "user-owner",
      task_id: null,
      step_id: null,
      agent_version_id: null,
      tool_name: "python.exec",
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
      input_redacted_json: { code: "print(1)" },
      output_json: { stdout: "1" },
      error_json: null,
      timeout_seconds: 60,
      started_at: "2026-12-20T06:00:00Z",
      finished_at: "2026-12-20T06:00:02Z",
      created_at: "2026-12-20T05:59:59Z",
      updated_at: "2026-12-20T06:00:02Z",
      ...executionOverrides,
    },
    invocations: [
      {
        id: "inv-1",
        execution_id: "exec-1",
        attempt: 1,
        tool_name: "python.exec",
        tool_version: "1.0.0",
        execution_location: "sandbox",
        input_hash: HASH_A,
        status: "completed",
        exit_code: 0,
        output_bytes: 512,
        duration_ms: 820,
        error_code: null,
        created_at: "2026-12-20T06:00:02Z",
      },
    ],
    artifacts: [
      {
        id: "art-1",
        execution_id: "exec-1",
        filename: "output.json",
        media_type: "application/json",
        sha256: "d".repeat(64),
        size_bytes: 256,
        created_at: "2026-12-20T06:00:02Z",
      },
    ],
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
        reason_codes: ["RISK_MEDIUM_CONFIRM", "PYTHON_SANDBOX"],
        context_snapshot_json: { mode: "confirm_risky" },
        created_at: "2026-12-20T05:59:59Z",
      },
    ],
    approvals: [
      {
        id: "appr-1",
        execution_id: "exec-1",
        user_id: "user-owner",
        request_sequence: 1,
        action_hash: HASH_A,
        action_summary_json: {},
        risk_class: "medium",
        status: "approved",
        requested_at: "2026-12-20T05:59:59Z",
        expires_at: FUTURE_ISO,
        decided_at: "2026-12-20T06:00:00Z",
        decided_by: "user-owner",
        decision_reason: "Approved in test",
        consumed_at: "2026-12-20T06:00:01Z",
        consumed_by_attempt: 1,
      },
    ],
  };
}

function buildAuth(
  apiOverrides: Record<string, unknown>,
  permissions: string[] = [
    "executions:read:own",
    "executions:cancel:own",
    "tools:execute",
    "approvals:decide:own",
    "artifacts:read:own",
  ],
) {
  return {
    api: {
      listExecutions: vi.fn(),
      getExecutionDetail: vi.fn(),
      cancelExecution: vi.fn(),
      retryExecution: vi.fn(),
      requestReapproval: vi.fn(),
      downloadExecutionArtifact: vi.fn(),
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
  mockReplace.mockReset();
  mockSearchParamsString = "";
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("ExecutionsPage", () => {
  it("reads URL query params, enforces own-scope user_id (F5), and updates URL on filter apply", async () => {
    mockSearchParamsString = `status=failed&tool_name=python.exec&task_id=${VALID_TASK_UUID}&offset=20`;
    const res: PaginatedExecutionsResponse = {
      items: [makeDetail().execution],
      total: 21,
      limit: 20,
      offset: 20,
    };
    const listExecutions = vi.fn().mockResolvedValue(res);
    mockUseAuth.mockReturnValue(buildAuth({ listExecutions }));

    render(<ExecutionsPage />);

    await waitFor(() => {
      expect(listExecutions).toHaveBeenCalledWith("test-token", {
        user_id: "user-owner",
        status: "failed",
        tool_name: "python.exec",
        task_id: VALID_TASK_UUID,
        limit: 20,
        offset: 20,
      });
    });

    fireEvent.change(screen.getByLabelText("Status"), {
      target: { value: "completed" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Apply Filters" }));

    expect(mockReplace).toHaveBeenCalledWith(
      `/executions?status=completed&tool_name=python.exec&task_id=${VALID_TASK_UUID}`,
    );
  });

  it("skips API call and shows validation alert when URL task_id is invalid UUID", async () => {
    mockSearchParamsString = "task_id=invalid-uuid";
    const listExecutions = vi.fn();
    mockUseAuth.mockReturnValue(buildAuth({ listExecutions }));

    render(<ExecutionsPage />);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /not a valid UUID/i,
    );
    expect(listExecutions).not.toHaveBeenCalled();
  });

  it("renders ErrorState and retries on click", async () => {
    const listExecutions = vi
      .fn()
      .mockRejectedValueOnce(
        new AtlasApiError(500, "SERVER_ERR", "Query failed", "req-ex-1"),
      )
      .mockResolvedValueOnce({
        items: [],
        total: 0,
        limit: 20,
        offset: 0,
      });
    mockUseAuth.mockReturnValue(buildAuth({ listExecutions }));

    render(<ExecutionsPage />);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Query failed");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    await waitFor(() => {
      expect(screen.getByText("No executions yet")).toBeInTheDocument();
    });
    expect(listExecutions).toHaveBeenCalledTimes(2);
  });
});

describe("ExecutionDetailPage and ExecutionDetailView", () => {
  it("awaits Next.js 15 async params, renders policy/approval/invocation/artifact sections, and downloads artifact via Blob URL", async () => {
    const detail = makeDetail();
    const getExecutionDetail = vi.fn().mockResolvedValue(detail);
    const downloadExecutionArtifact = vi.fn().mockResolvedValue({
      blob: new Blob(["hello"], { type: "application/json" }),
      filename: "output.json",
      mediaType: "application/json",
    });

    const originalCreateObjectUrl = Object.getOwnPropertyDescriptor(
      URL,
      "createObjectURL",
    );
    const originalRevokeObjectUrl = Object.getOwnPropertyDescriptor(
      URL,
      "revokeObjectURL",
    );
    const createObjectUrl = vi.fn().mockReturnValue("blob:mock-url");
    const revokeObjectUrl = vi.fn();
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      writable: true,
      value: createObjectUrl,
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      writable: true,
      value: revokeObjectUrl,
    });
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});

    try {
      const auth = buildAuth({ getExecutionDetail, downloadExecutionArtifact });
      mockUseAuth.mockReturnValue(auth);

      const pageElement = await ExecutionDetailPage({
        params: Promise.resolve({ executionId: "exec-1" }),
      });
      render(pageElement);

      expect(await screen.findByText("RISK_MEDIUM_CONFIRM")).toBeInTheDocument();
      expect(screen.getByText("PYTHON_SANDBOX")).toBeInTheDocument();
      expect(
        screen.getByRole("link", { name: "Inspect Approval" }),
      ).toHaveAttribute("href", "/approvals/appr-1");
      expect(screen.getByText("820ms")).toBeInTheDocument();
      expect(screen.getByText("output.json")).toBeInTheDocument();

      fireEvent.click(screen.getByRole("button", { name: "Download" }));

      await waitFor(() => {
        expect(downloadExecutionArtifact).toHaveBeenCalledWith(
          "test-token",
          "exec-1",
          "art-1",
          "output.json",
        );
      });
      expect(auth.authedRequest).toHaveBeenCalled();
      expect(createObjectUrl).toHaveBeenCalledTimes(1);
      expect(clickSpy).toHaveBeenCalledTimes(1);
      expect(revokeObjectUrl).toHaveBeenCalledWith("blob:mock-url");
    } finally {
      if (originalCreateObjectUrl) {
        Object.defineProperty(URL, "createObjectURL", originalCreateObjectUrl);
      } else {
        delete (URL as { createObjectURL?: unknown }).createObjectURL;
      }
      if (originalRevokeObjectUrl) {
        Object.defineProperty(URL, "revokeObjectURL", originalRevokeObjectUrl);
      } else {
        delete (URL as { revokeObjectURL?: unknown }).revokeObjectURL;
      }
    }
  });

  it("renders identical non-disclosing UI for 403 and 404 execution errors (F6)", async () => {
    mockUseAuth.mockReturnValue(
      buildAuth({
        getExecutionDetail: vi
          .fn()
          .mockRejectedValue(
            new AtlasApiError(
              403,
              "RESOURCE_ACCESS_DENIED",
              "Foreign execution secret",
              "req-403",
            ),
          ),
      }),
    );
    const { unmount } = render(
      <ExecutionDetailView executionId="foreign-exec" />,
    );
    const alert403 = await screen.findByRole("alert");
    const text403 = alert403.textContent;
    expect(text403).toContain("Execution Not Available");
    expect(text403).toContain(
      "This execution could not be found or you do not have access to view it.",
    );
    expect(text403).not.toContain("403");
    expect(text403).not.toContain("RESOURCE_ACCESS_DENIED");
    expect(text403).not.toContain("Foreign execution secret");
    unmount();

    mockUseAuth.mockReturnValue(
      buildAuth({
        getExecutionDetail: vi
          .fn()
          .mockRejectedValue(
            new AtlasApiError(
              404,
              "EXECUTION_NOT_FOUND",
              "Execution row missing",
              "req-404",
            ),
          ),
      }),
    );
    render(<ExecutionDetailView executionId="missing-exec" />);
    const alert404 = await screen.findByRole("alert");
    const text404 = alert404.textContent;
    expect(text404).toBe(text403);
    expect(text404).not.toContain("404");
    expect(text404).not.toContain("EXECUTION_NOT_FOUND");
    expect(text404).not.toContain("Execution row missing");
  });

  it("displays parent task link and hides direct retry/reapproval for task-managed execution (R6)", async () => {
    mockUseAuth.mockReturnValue(
      buildAuth({
        getExecutionDetail: vi.fn().mockResolvedValue(
          makeDetail({
            status: "failed",
            task_id: VALID_TASK_UUID,
          }),
        ),
      }),
    );

    render(<ExecutionDetailView executionId="exec-1" />);

    expect(
      await screen.findByRole("link", { name: "Manage via Parent Task" }),
    ).toHaveAttribute("href", `/tasks/${VALID_TASK_UUID}`);
    expect(
      screen.queryByRole("button", { name: "Retry Execution" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Request Re-approval" }),
    ).not.toBeInTheDocument();
  });
});
