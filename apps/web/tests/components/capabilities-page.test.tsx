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
  DeviceItem,
  ToolDefinitionItem,
  WorkspaceItem,
} from "@atlas/shared-types";
import { AppShell } from "../../src/components/AppShell";
import { CapabilitiesHub } from "../../src/components/capabilities";
import {
  CommandPalette,
  ShellStatusProvider,
  ToastProvider,
} from "../../src/components/shell";
import { ThemeProvider } from "../../src/lib/theme-context";

const mockUseAuth = vi.fn();
const mockPush = vi.fn();
const mockReplace = vi.fn();
let mockSearchParams = new URLSearchParams();
let mockPathname = "/capabilities";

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
  usePathname: () => mockPathname,
  useSearchParams: () => mockSearchParams,
  useRouter: () => ({
    push: mockPush,
    replace: mockReplace,
  }),
}));

function makeTool(
  overrides: Partial<ToolDefinitionItem> = {},
): ToolDefinitionItem {
  return {
    id: "tool-id-1",
    name: "doc.generate",
    version: "1.0.0",
    display_name: "Document Generator",
    description: "Generate structured markdown or PDF documents safely.",
    category: "documents",
    input_schema: { type: "object", properties: { title: { type: "string" } } },
    output_schema: { type: "object", properties: { artifact: { type: "string" } } },
    schema_hash: "a".repeat(64),
    default_risk_class: "low",
    allowed_targets: ["remote"],
    default_target: "remote",
    required_permissions: ["tools:execute"],
    timeout_seconds: 30,
    max_timeout_seconds: 120,
    max_output_bytes: 1_048_576,
    requires_workspace: false,
    supports_cancellation: true,
    network_access: false,
    is_prohibited_autonomous: false,
    is_enabled: true,
    updated_at: "2026-12-25T06:00:00Z",
    ...overrides,
  };
}

function makeDevice(overrides: Partial<DeviceItem> = {}): DeviceItem {
  return {
    id: "dev-1",
    user_id: "user-1",
    name: "Workstation Alpha",
    platform: "windows",
    key_fingerprint: "b".repeat(64),
    status: "online",
    last_seen_at: "2026-12-25T06:00:00Z",
    revoked_at: null,
    created_at: "2026-12-20T06:00:00Z",
    ...overrides,
  };
}

function makeWorkspace(
  overrides: Partial<WorkspaceItem> = {},
): WorkspaceItem {
  return {
    id: "ws-1",
    user_id: "user-1",
    device_id: "dev-1",
    label: "ATLAS Repo",
    root_path_hash: "c".repeat(64),
    display_path: "D:\\work\\atlas",
    access_mode: "read_only",
    is_active: true,
    created_at: "2026-12-21T06:00:00Z",
    ...overrides,
  };
}

function setupAuth({
  permissions = [
    "tools:read",
    "devices:manage:own",
    "workspaces:manage:own",
    "tasks:read:own",
    "tasks:create",
    "agents:read",
  ],
  apiOverrides = {},
}: {
  permissions?: string[];
  apiOverrides?: Record<string, unknown>;
} = {}) {
  const toolOne = makeTool();
  const toolTwo = makeTool({
    id: "tool-id-2",
    name: "terminal.execute",
    display_name: "Terminal Runner",
    description: "Run isolated terminal commands in a workspace.",
    category: "execution",
    default_risk_class: "high",
    default_target: "local_desktop",
    allowed_targets: ["local_desktop", "sandbox_terminal"],
    requires_workspace: true,
    is_prohibited_autonomous: true,
    is_enabled: false,
  });

  const api = {
    health: vi.fn().mockResolvedValue({
      status: "ok",
      service: "ATLAS",
      version: "0.1.0",
      environment: "test",
    }),
    ready: vi.fn().mockResolvedValue({
      status: "ready",
      components: {
        database: { status: "ok" },
        redis: { status: "ok" },
      },
    }),
    getPreferences: vi.fn().mockResolvedValue({
      theme: "dark",
      email_notifications: true,
      security_alerts_email: true,
      product_updates_email: false,
      default_autonomy_level: "assisted",
      default_execution_location: "hybrid",
      data_sharing_opt_in: false,
      updated_at: "2026-12-25T00:00:00Z",
    }),
    getDashboardSummary: vi.fn().mockResolvedValue({
      generated_at: "2026-12-25T00:00:00Z",
      tasks: { by_status: {}, active_total: 0 },
      approvals: { pending_total: 0, next_expires_at: null },
      executions: { active_total: 0, last_24h_by_status: {} },
    }),
    listTools: vi.fn().mockResolvedValue({
      items: [toolOne, toolTwo],
      total: 2,
    }),
    getToolDefinition: vi.fn().mockResolvedValue(toolOne),
    updateToolEnabled: vi
      .fn()
      .mockResolvedValue(makeTool({ is_enabled: false })),
    listDevices: vi.fn().mockResolvedValue([
      makeDevice(),
      makeDevice({
        id: "dev-2",
        name: "Retired Laptop",
        platform: "linux",
        status: "revoked",
        last_seen_at: null,
        revoked_at: "2026-12-22T06:00:00Z",
      }),
    ]),
    revokeDevice: vi
      .fn()
      .mockResolvedValue(
        makeDevice({
          status: "revoked",
          revoked_at: "2026-12-25T07:00:00Z",
        }),
      ),
    listWorkspaces: vi.fn().mockResolvedValue([makeWorkspace()]),
    deactivateWorkspace: vi
      .fn()
      .mockResolvedValue(makeWorkspace({ is_active: false })),
    ...apiOverrides,
  };

  mockUseAuth.mockReturnValue({
    api,
    accessToken: "test-token",
    user: {
      id: "user-1",
      email: "ada@atlas.dev",
      full_name: "Ada",
      roles: ["USER"],
    },
    profile: { permissions },
    isBootstrapping: false,
    isLoggingOut: false,
    logout: vi.fn(),
    authedRequest: vi.fn((fn: (token: string) => Promise<unknown>) =>
      fn("test-token"),
    ),
  });

  return api;
}

function wrap(ui: ReactNode) {
  return (
    <ThemeProvider>
      <ToastProvider>
        <ShellStatusProvider>{ui}</ShellStatusProvider>
      </ToastProvider>
    </ThemeProvider>
  );
}

describe("M7 Wave 5b — Capabilities Hub", () => {
  beforeEach(() => {
    mockPush.mockReset();
    mockReplace.mockReset();
    mockSearchParams = new URLSearchParams();
    mockPathname = "/capabilities";
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("renders tools catalog, filters, opens detail drawer with collapsed schemas, and hides admin toggles without tools:manage", async () => {
    const api = setupAuth();
    render(wrap(<CapabilitiesHub />));

    expect(await screen.findByText("Document Generator")).toBeInTheDocument();
    expect(screen.getByText("Terminal Runner")).toBeInTheDocument();
    expect(screen.getByText("1/2")).toBeInTheDocument(); // 1 enabled / 2 total

    // Standard user must NOT see Enable/Disable mutation controls.
    expect(
      screen.queryByRole("button", { name: /^Disable$/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /^Enable$/i }),
    ).not.toBeInTheDocument();

    // Filter by category and clear.
    fireEvent.change(screen.getByLabelText("Filter by category"), {
      target: { value: "execution" },
    });
    expect(screen.queryByText("Document Generator")).not.toBeInTheDocument();
    expect(screen.getByText("Terminal Runner")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Filter by availability"), {
      target: { value: "enabled" },
    });
    expect(
      screen.getByText("No tools match your filters"),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear Filters" }));
    expect(screen.getByText("Document Generator")).toBeInTheDocument();

    // Open Tool Detail Drawer and verify schemas are collapsed by default.
    const inspectButtons = screen.getAllByRole("button", { name: "Inspect" });
    fireEvent.click(inspectButtons[0]);

    const dialog = await screen.findByRole("dialog");
    expect(dialog).toBeInTheDocument();
    await waitFor(() =>
      expect(api.getToolDefinition).toHaveBeenCalledWith(
        "test-token",
        "doc.generate",
        "1.0.0",
      ),
    );
    expect(
      within(dialog).getByText(/Read-only view/i),
    ).toBeInTheDocument();
    expect(
      within(dialog).queryByText(/"title":/i),
    ).not.toBeInTheDocument();
    expect(
      within(dialog).queryByRole("button", { name: /Disable Tool/i }),
    ).not.toBeInTheDocument();

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Close tool details" }),
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("allows tools:manage users to toggle tool availability after explicit confirmation", async () => {
    const api = setupAuth({
      permissions: [
        "tools:read",
        "tools:manage",
        "devices:manage:own",
        "workspaces:manage:own",
      ],
    });
    render(wrap(<CapabilitiesHub />));

    expect(await screen.findByText("Document Generator")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Disable" }));

    const dialog = screen.getByRole("dialog");
    expect(
      within(dialog).getByText(/Disable Document Generator\?/i),
    ).toBeInTheDocument();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Disable Tool" }),
    );

    await waitFor(() =>
      expect(api.updateToolEnabled).toHaveBeenCalledWith(
        "test-token",
        "doc.generate",
        "1.0.0",
        { is_enabled: false },
      ),
    );
  });

  it("lists paired devices, filters by status, revokes with confirmation, and hides revoke on already-revoked devices", async () => {
    const api = setupAuth();
    mockSearchParams = new URLSearchParams("tab=devices");
    render(wrap(<CapabilitiesHub />));

    expect(await screen.findByText("Workstation Alpha")).toBeInTheDocument();
    expect(screen.getByText("Retired Laptop")).toBeInTheDocument();
    // Only 1 non-revoked device has a Revoke Device button.
    const revokeBtns = screen.getAllByRole("button", { name: "Revoke Device" });
    expect(revokeBtns).toHaveLength(1);

    fireEvent.click(revokeBtns[0]);
    const dialog = screen.getByRole("dialog");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Revoke Device" }),
    );

    await waitFor(() =>
      expect(api.revokeDevice).toHaveBeenCalledWith("test-token", "dev-1"),
    );

    fireEvent.click(screen.getByRole("button", { name: "revoked" }));
    expect(screen.getByText("Retired Laptop")).toBeInTheDocument();
    expect(screen.queryByText("Workstation Alpha")).not.toBeInTheDocument();
  });

  it("lists authorized workspaces with linked device context and removes access after confirmation", async () => {
    const api = setupAuth();
    mockSearchParams = new URLSearchParams("tab=workspaces");
    render(wrap(<CapabilitiesHub />));

    expect(await screen.findByText("ATLAS Repo")).toBeInTheDocument();
    expect(
      screen.getByText(/Workstation Alpha \(windows\)/i),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Remove Access" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Remove Access" }),
    );

    await waitFor(() =>
      expect(api.deactivateWorkspace).toHaveBeenCalledWith(
        "test-token",
        "ws-1",
      ),
    );
  });

  it("handles API errors with retry recovery, empty states, and permission denial", async () => {
    const failingListTools = vi
      .fn()
      .mockRejectedValueOnce(new Error("Registry unavailable"))
      .mockResolvedValue({ items: [], total: 0 });
    setupAuth({
      apiOverrides: {
        listTools: failingListTools,
      },
    });
    const { rerender } = render(wrap(<CapabilitiesHub />));

    expect(
      await screen.findByText("Unable to load tool catalog"),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("No tools registered")).toBeInTheDocument();

    setupAuth({ permissions: ["tasks:read:own"] });
    rerender(wrap(<CapabilitiesHub />));
    expect(
      screen.getByText("Capabilities access restricted"),
    ).toBeInTheDocument();
  });

  it("integrates Capabilities link into AppShell and CommandPalette strictly when permitted", () => {
    setupAuth({ permissions: ["tools:read"] });
    const { rerender } = render(
      wrap(
        <AppShell title="Capabilities Hub">
          <div>Body</div>
        </AppShell>,
      ),
    );

    const navLink = screen.getByRole("link", { name: "Capabilities" });
    expect(navLink).toHaveAttribute("href", "/capabilities");
    expect(navLink).toHaveAttribute("aria-current", "page");

    const { unmount } = render(
      wrap(<CommandPalette open={true} onOpenChange={vi.fn()} />),
    );
    const palette = screen.getByRole("dialog", { name: "Command palette" });
    expect(within(palette).getByText("Capabilities Hub")).toBeInTheDocument();
    unmount();

    setupAuth({ permissions: ["tasks:read:own"] });
    rerender(
      wrap(
        <AppShell title="Tasks">
          <div>Body</div>
        </AppShell>,
      ),
    );
    expect(
      screen.queryByRole("link", { name: "Capabilities" }),
    ).not.toBeInTheDocument();
    const { unmount: unmountDenied } = render(
      wrap(<CommandPalette open={true} onOpenChange={vi.fn()} />),
    );
    const deniedPalette = screen.getByRole("dialog", {
      name: "Command palette",
    });
    expect(
      within(deniedPalette).queryByText("Capabilities Hub"),
    ).not.toBeInTheDocument();
    unmountDenied();
  });
});
