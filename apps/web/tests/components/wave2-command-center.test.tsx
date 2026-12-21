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
import { AtlasApiError } from "../../src/lib/api-client";
import {
  buildAuthRouteWithNext,
  consumeOAuthNextPath,
  DEFAULT_POST_AUTH_PATH,
  persistOAuthNextPath,
  resolvePostAuthPath,
} from "../../src/lib/post-auth-redirect";
import { GoalLauncher } from "../../src/components/dashboard/GoalLauncher";
import { TaskLifecycleBar } from "../../src/components/dashboard/TaskLifecycleBar";
import { SystemIntelligencePanel } from "../../src/components/dashboard/SystemIntelligencePanel";
import HomePage from "../../src/app/page";
import LoginPage from "../../src/app/login/page";
import RegisterPage from "../../src/app/register/page";
import GoogleCallbackPage from "../../src/app/auth/callback/google/page";

const mockPush = vi.fn();
const mockReplace = vi.fn();
const mockUseAuth = vi.fn();
const mockUseShellStatus = vi.fn();
const mockPushToast = vi.fn();
let mockSearchParams = new URLSearchParams();

vi.mock("@/lib/auth-context", () => ({
  useAuth: () => mockUseAuth(),
}));

vi.mock("@/components/shell", async () => {
  const actual = await vi.importActual<typeof import("../../src/components/shell")>(
    "../../src/components/shell",
  );
  return {
    ...actual,
    useShellStatus: () => mockUseShellStatus(),
    useToast: () => ({
      toasts: [],
      pushToast: mockPushToast,
      dismissToast: vi.fn(),
    }),
  };
});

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
  useSearchParams: () => mockSearchParams,
  useRouter: () => ({
    push: mockPush,
    replace: mockReplace,
  }),
}));

function clearAllCookies() {
  document.cookie.split(";").forEach((entry) => {
    const eq = entry.indexOf("=");
    const name = eq > -1 ? entry.slice(0, eq).trim() : entry.trim();
    if (name) {
      document.cookie = `${name}=; Path=/; Max-Age=0`;
    }
  });
}

function setupDefaultShellStatus(overrides: Record<string, unknown> = {}) {
  mockUseShellStatus.mockReturnValue({
    health: {
      status: "ok",
      service: "ATLAS",
      version: "0.5.0",
      environment: "development",
    },
    ready: {
      status: "ready",
      components: {
        database: { status: "ok" },
        redis: { status: "ok" },
      },
    },
    healthState: "operational",
    healthError: null,
    isCheckingHealth: false,
    lastHealthCheckAt: "2026-12-21T06:00:00Z",
    devices: [
      { id: "dev-1", status: "online" },
      { id: "dev-2", status: "offline" },
    ],
    onlineDevicesCount: 1,
    pendingApprovalsCount: 0,
    refreshHealth: vi.fn().mockResolvedValue(undefined),
    refreshShellCounts: vi.fn().mockResolvedValue(undefined),
    syncPendingApprovalsCount: vi.fn(),
    ...overrides,
  });
}

function setupDefaultAuth(overrides: Record<string, unknown> = {}) {
  const api = {
    health: vi.fn().mockResolvedValue({
      status: "ok",
      service: "ATLAS",
      version: "0.5.0",
      environment: "development",
    }),
    ready: vi.fn().mockResolvedValue({
      status: "ready",
      components: {
        database: { status: "ok" },
        redis: { status: "ok" },
      },
    }),
    createTask: vi.fn().mockResolvedValue({ id: "task-created-1" }),
    planTask: vi.fn().mockResolvedValue({ task: { id: "task-created-1" } }),
    getPreferences: vi.fn().mockResolvedValue({
      default_autonomy_level: "assisted",
    }),
    completeGoogleOAuth: vi.fn().mockResolvedValue({
      access_token: "oauth-token",
      token_type: "bearer",
      expires_in: 900,
      session_id: "sess-1",
      user: {
        id: "user-1",
        email: "oauth@example.com",
        roles: ["USER"],
      },
    }),
    reportGoogleOAuthError: vi.fn().mockResolvedValue("OAuth cancelled"),
    ...((overrides.api as Record<string, unknown>) ?? {}),
  };

  const value = {
    api,
    accessToken: "mem-access-token",
    user: {
      id: "user-1",
      email: "ada@example.com",
      full_name: "Ada Lovelace",
      email_verified: true,
      roles: ["USER"],
    },
    profile: {
      permissions: ["tasks:read:own", "tasks:create", "tasks:update:own"],
    },
    sessions: [],
    identities: [],
    isBootstrapping: false,
    isLoggingOut: false,
    authNotice: null,
    setAuthNotice: vi.fn(),
    login: vi.fn().mockResolvedValue({}),
    register: vi.fn().mockResolvedValue({}),
    logout: vi.fn().mockResolvedValue(null),
    refreshUserData: vi.fn().mockResolvedValue(undefined),
    applyAuthResponse: vi.fn().mockResolvedValue(undefined),
    startGoogleOAuth: vi.fn().mockResolvedValue(undefined),
    authedRequest: (fn: (token: string) => Promise<unknown>) =>
      fn("mem-access-token"),
    ...overrides,
  };
  value.api = api;
  mockUseAuth.mockReturnValue(value);
  return { api, value };
}

describe("post-auth-redirect utility", () => {
  beforeEach(() => {
    clearAllCookies();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  it("defaults safely to /dashboard and blocks open redirects and auth loops", () => {
    expect(resolvePostAuthPath(null)).toBe(DEFAULT_POST_AUTH_PATH);
    expect(resolvePostAuthPath("")).toBe("/dashboard");
    expect(resolvePostAuthPath("//evil.example")).toBe("/dashboard");
    expect(resolvePostAuthPath("https://evil.example/phish")).toBe("/dashboard");
    expect(resolvePostAuthPath("/login")).toBe("/dashboard");
    expect(resolvePostAuthPath("/login?next=/dashboard")).toBe("/dashboard");
    expect(resolvePostAuthPath("/register")).toBe("/dashboard");
    expect(resolvePostAuthPath("/auth/callback/google?code=1")).toBe("/dashboard");
    expect(resolvePostAuthPath("/tasks/task-42?tab=plan")).toBe("/tasks/task-42?tab=plan");
  });

  it("preserves non-default sanitized ?next= when building auth links", () => {
    expect(buildAuthRouteWithNext("/register", null)).toBe("/register");
    expect(buildAuthRouteWithNext("/register", "/dashboard")).toBe("/register");
    expect(buildAuthRouteWithNext("/register", "//evil.com")).toBe("/register");
    expect(buildAuthRouteWithNext("/register", "/tasks/42")).toBe(
      "/register?next=%2Ftasks%2F42",
    );
    expect(buildAuthRouteWithNext("/login", "/approvals/9")).toBe(
      "/login?next=%2Fapprovals%2F9",
    );
  });

  it("round-trips OAuth next path via short-lived cookie without touching web storage", () => {
    persistOAuthNextPath("/tasks/mission-7");
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
    expect(consumeOAuthNextPath()).toBe("/tasks/mission-7");
    // Consumed once -> cleared immediately
    expect(consumeOAuthNextPath()).toBeNull();
  });
});

describe("GoalLauncher", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSearchParams = new URLSearchParams();
    setupDefaultShellStatus();
  });

  afterEach(() => {
    cleanup();
  });

  it("explains all three autonomy modes and highlights safety guarantees for Autonomous", async () => {
    setupDefaultAuth();
    render(<GoalLauncher canCreateTask={true} canPlanTask={true} />);

    expect(screen.getByText(/Executes low-risk steps after plan review/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("radio", { name: "Supervised" }));
    expect(
      screen.getByText(/Pauses for your approval before executing consequential actions/i),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("radio", { name: "Autonomous" }));
    expect(
      screen.getByText(/Backend safety policies, RBAC, and mandatory high-risk approvals remain strictly enforced/i),
    ).toBeInTheDocument();
    expect(screen.getByText("Safety policies enforced")).toBeInTheDocument();
  });

  it("fills prompt without auto-submitting, then creates, plans, and navigates", async () => {
    const { api } = setupDefaultAuth();
    const onMissionCreated = vi.fn();

    render(
      <GoalLauncher
        canCreateTask={true}
        canPlanTask={true}
        onMissionCreated={onMissionCreated}
      />,
    );

    const chip = screen.getByRole("button", {
      name: /Research competitors and prepare a structured market analysis/i,
    });
    fireEvent.click(chip);

    expect(api.createTask).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Mission objective")).toHaveValue(
      "Research competitors and prepare a structured market analysis",
    );

    fireEvent.click(screen.getByRole("button", { name: "Create & Plan Mission" }));

    await waitFor(() => {
      expect(mockPush).toHaveBeenCalledWith("/tasks/task-created-1");
    });
    expect(api.createTask).toHaveBeenCalledTimes(1);
    expect(api.createTask).toHaveBeenCalledWith(
      "mem-access-token",
      expect.objectContaining({
        objective: "Research competitors and prepare a structured market analysis",
        autonomy_level: "assisted",
        data_classification: "internal",
        idempotency_key: expect.stringMatching(/^goal-/),
      }),
    );
    expect(api.planTask).toHaveBeenCalledWith(
      "mem-access-token",
      "task-created-1",
      { replan: false },
    );
    expect(onMissionCreated).toHaveBeenCalledTimes(1);
  });

  it("prevents duplicate submissions while in flight", async () => {
    let resolveCreate!: (val: { id: string }) => void;
    const createTask = vi.fn(
      () =>
        new Promise<{ id: string }>((resolve) => {
          resolveCreate = resolve;
        }),
    );
    const { api } = setupDefaultAuth({ api: { createTask } });

    render(<GoalLauncher canCreateTask={true} canPlanTask={true} />);

    fireEvent.change(screen.getByLabelText("Mission objective"), {
      target: { value: "Summarize quarterly reliability incidents" },
    });

    const submit = screen.getByRole("button", { name: "Create & Plan Mission" });
    fireEvent.click(submit);
    fireEvent.click(submit);

    expect(api.createTask).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveCreate({ id: "task-once" });
    });
    await waitFor(() => {
      expect(mockPush).toHaveBeenCalledWith("/tasks/task-once");
    });
  });

  it("reuses identical idempotency_key when retrying after createTask network failure", async () => {
    const createTask = vi
      .fn()
      .mockRejectedValueOnce(new Error("Network dropped"))
      .mockResolvedValueOnce({ id: "task-retried" });
    const { api } = setupDefaultAuth({ api: { createTask } });

    render(<GoalLauncher canCreateTask={true} canPlanTask={true} />);

    fireEvent.change(screen.getByLabelText("Mission objective"), {
      target: { value: "Prepare release readiness report" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create & Plan Mission" }));

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent("Network dropped");
    });

    fireEvent.click(screen.getByRole("button", { name: "Retry Launch" }));

    await waitFor(() => {
      expect(mockPush).toHaveBeenCalledWith("/tasks/task-retried");
    });

    expect(api.createTask).toHaveBeenCalledTimes(2);
    const firstKey = api.createTask.mock.calls[0][1].idempotency_key;
    const secondKey = api.createTask.mock.calls[1][1].idempotency_key;
    expect(secondKey).toBe(firstKey);
  });

  it("retries ONLY planTask on persisted task when planning fails (never duplicates createTask)", async () => {
    const planTask = vi
      .fn()
      .mockRejectedValueOnce(new Error("Planner busy"))
      .mockResolvedValueOnce({ task: { id: "task-saved-99" } });
    const createTask = vi.fn().mockResolvedValue({ id: "task-saved-99" });
    setupDefaultAuth({ api: { createTask, planTask } });

    render(<GoalLauncher canCreateTask={true} canPlanTask={true} />);

    fireEvent.change(screen.getByLabelText("Mission objective"), {
      target: { value: "Audit dependency vulnerabilities" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create & Plan Mission" }));

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent("Planner busy");
    });
    expect(
      screen.getByRole("link", { name: /Open Created Mission/i }),
    ).toHaveAttribute("href", "/tasks/task-saved-99");

    fireEvent.click(screen.getByRole("button", { name: "Retry Planning" }));

    await waitFor(() => {
      expect(mockPush).toHaveBeenCalledWith("/tasks/task-saved-99");
    });
    expect(createTask).toHaveBeenCalledTimes(1);
    expect(planTask).toHaveBeenCalledTimes(2);
    expect(planTask).toHaveBeenNthCalledWith(
      2,
      "mem-access-token",
      "task-saved-99",
      { replan: false },
    );
  });

  it("handles 504 planning timeout by routing straight to the persisted mission", async () => {
    const planTask = vi
      .fn()
      .mockRejectedValueOnce(
        new AtlasApiError(504, "GATEWAY_TIMEOUT", "Planner timed out"),
      );
    setupDefaultAuth({ api: { planTask } });

    render(<GoalLauncher canCreateTask={true} canPlanTask={true} />);

    fireEvent.change(screen.getByLabelText("Mission objective"), {
      target: { value: "Map service dependencies across monorepo" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create & Plan Mission" }));

    await waitFor(() => {
      expect(mockPush).toHaveBeenCalledWith("/tasks/task-created-1");
    });
    expect(mockPushToast).toHaveBeenCalledWith(
      expect.objectContaining({
        tone: "info",
        title: "Planning still in progress",
      }),
    );
  });

  it("skips planTask when user has tasks:create without tasks:update:own", async () => {
    const { api } = setupDefaultAuth();
    render(<GoalLauncher canCreateTask={true} canPlanTask={false} />);

    fireEvent.change(screen.getByLabelText("Mission objective"), {
      target: { value: "Collect deployment checklist" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create Mission" }));

    await waitFor(() => {
      expect(mockPush).toHaveBeenCalledWith("/tasks/task-created-1");
    });
    expect(api.createTask).toHaveBeenCalledTimes(1);
    expect(api.planTask).not.toHaveBeenCalled();
  });

  it("renders read-only notice when user lacks tasks:create", () => {
    setupDefaultAuth();
    render(<GoalLauncher canCreateTask={false} canPlanTask={false} />);
    expect(screen.getByText(/read-only mission access/i)).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  });
});

describe("TaskLifecycleBar & SystemIntelligencePanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setupDefaultShellStatus();
  });

  afterEach(() => {
    cleanup();
  });

  it("renders proportional segments and interactive status links", () => {
    render(
      <TaskLifecycleBar
        byStatus={{
          running: 3,
          awaiting_approval: 1,
          completed: 6,
        }}
      />,
    );

    expect(screen.getByText("10 total missions")).toBeInTheDocument();
    expect(
      screen.getByRole("img", { name: /Mission lifecycle distribution/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Running/i })).toHaveAttribute(
      "href",
      "/tasks?status=running",
    );
    expect(
      screen.getByRole("link", { name: /Completed/i }),
    ).toHaveAttribute("href", "/tasks?status=completed");
  });

  it("renders empty state when total tasks is zero", () => {
    render(<TaskLifecycleBar byStatus={{}} />);
    expect(screen.getByText("0 total missions")).toBeInTheDocument();
    expect(screen.getByText(/No missions recorded yet/i)).toBeInTheDocument();
  });

  it("renders SystemIntelligencePanel telemetry and triggers refreshHealth", () => {
    const refreshHealth = vi.fn().mockResolvedValue(undefined);
    setupDefaultShellStatus({ refreshHealth });

    render(
      <SystemIntelligencePanel
        executions={{
          active_total: 2,
          last_24h_by_status: { completed: 8, failed: 1 },
        }}
        canReadDevices={true}
      />,
    );

    expect(screen.getByText("Operational")).toBeInTheDocument();
    expect(screen.getByText("1/2 online")).toBeInTheDocument();
    expect(screen.getByText(/2 active · 8 ok · 1 failed/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Re-check" }));
    expect(refreshHealth).toHaveBeenCalledTimes(1);
  });
});

describe("Post-auth redirect destinations across entry pages", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearAllCookies();
    mockSearchParams = new URLSearchParams();
    setupDefaultShellStatus();
  });

  afterEach(() => {
    cleanup();
  });

  it("redirects authenticated / straight to /dashboard by default", async () => {
    setupDefaultAuth();
    render(<HomePage />);
    await waitFor(() => {
      expect(mockReplace).toHaveBeenCalledWith("/dashboard");
    });
  });

  it("redirects authenticated / to sanitized ?next= target", async () => {
    mockSearchParams = new URLSearchParams("next=%2Ftasks%2Fabc-123");
    setupDefaultAuth();
    render(<HomePage />);
    await waitFor(() => {
      expect(mockReplace).toHaveBeenCalledWith("/tasks/abc-123");
    });
  });

  it("redirects /login and /register to /dashboard or preserved ?next=", async () => {
    mockSearchParams = new URLSearchParams("next=%2Fapprovals");
    const { value } = setupDefaultAuth({ user: null });
    render(<LoginPage />);

    expect(screen.getByRole("link", { name: "Create one" })).toHaveAttribute(
      "href",
      "/register?next=%2Fapprovals",
    );

    fireEvent.change(screen.getByLabelText("Email Address"), {
      target: { value: "ada@example.com" },
    });
    fireEvent.change(screen.getByLabelText("Password"), {
      target: { value: "SecurePass123" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Sign In" }));

    await waitFor(() => {
      expect(value.login).toHaveBeenCalledTimes(1);
      expect(mockReplace).toHaveBeenCalledWith("/approvals");
    });

    cleanup();
    mockReplace.mockClear();
    mockSearchParams = new URLSearchParams();
    const { value: regValue } = setupDefaultAuth({ user: null });
    render(<RegisterPage />);

    fireEvent.change(screen.getByLabelText("Email Address"), {
      target: { value: "new@example.com" },
    });
    fireEvent.change(screen.getByLabelText("Password"), {
      target: { value: "SecurePass123" },
    });
    fireEvent.change(screen.getByLabelText("Confirm Password"), {
      target: { value: "SecurePass123" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Register" }));

    await waitFor(() => {
      expect(regValue.register).toHaveBeenCalledTimes(1);
      expect(mockReplace).toHaveBeenCalledWith("/dashboard");
    });
  });

  it("Google callback consumes atlas_oauth_next cookie and defaults to /dashboard", async () => {
    persistOAuthNextPath("/tasks/from-google");
    mockSearchParams = new URLSearchParams("code=abc&state=xyz");
    setupDefaultAuth({ user: null });
    render(<GoogleCallbackPage />);

    await waitFor(() => {
      expect(mockReplace).toHaveBeenCalledWith("/tasks/from-google");
    });

    cleanup();
    mockReplace.mockClear();
    mockSearchParams = new URLSearchParams("code=def&state=uvw");
    setupDefaultAuth({ user: null });
    render(<GoogleCallbackPage />);

    await waitFor(() => {
      expect(mockReplace).toHaveBeenCalledWith("/dashboard");
    });
  });
});
