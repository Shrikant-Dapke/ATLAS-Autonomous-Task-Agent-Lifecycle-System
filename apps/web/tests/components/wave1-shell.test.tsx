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
import { AppShell } from "../../src/components/AppShell";
import {
  CommandPalette,
  ShellStatusProvider,
  SystemStatusPill,
  ToastProvider,
  useToast,
} from "../../src/components/shell";
import { ConfirmDialog } from "../../src/components/ui";
import { ThemeProvider, useTheme } from "../../src/lib/theme-context";

const mockUseAuth = vi.fn();
const mockPush = vi.fn();
let mockPathname = "/dashboard";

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
  useRouter: () => ({
    push: mockPush,
    replace: vi.fn(),
  }),
}));

function buildMockAuth({
  user = {
    id: "user-1",
    email: "ada@atlas.dev",
    full_name: "Ada Lovelace",
    roles: ["USER"],
  },
  permissions = [
    "tasks:read:own",
    "tasks:create",
    "approvals:read:own",
    "executions:read:own",
    "agents:read",
    "devices:manage:own",
  ],
  apiOverrides = {},
}: {
  user?: Record<string, unknown> | null;
  permissions?: string[];
  apiOverrides?: Record<string, unknown>;
} = {}) {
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
      theme: "light",
      email_notifications: true,
      security_alerts_email: true,
      product_updates_email: false,
      default_autonomy_level: "assisted",
      default_execution_location: "hybrid",
      data_sharing_opt_in: false,
      updated_at: "2026-12-21T00:00:00Z",
    }),
    updatePreferences: vi.fn().mockImplementation((_t: string, p: { theme: string }) =>
      Promise.resolve({
        theme: p.theme,
        email_notifications: true,
        security_alerts_email: true,
        product_updates_email: false,
        default_autonomy_level: "assisted",
        default_execution_location: "hybrid",
        data_sharing_opt_in: false,
        updated_at: "2026-12-21T00:01:00Z",
      }),
    ),
    getDashboardSummary: vi.fn().mockResolvedValue({
      generated_at: "2026-12-21T00:00:00Z",
      tasks: { by_status: {}, active_total: 1 },
      approvals: { pending_total: 3, next_expires_at: null },
      executions: { active_total: 0, last_24h_by_status: {} },
    }),
    listDevices: vi.fn().mockResolvedValue([
      {
        id: "dev-1",
        user_id: "user-1",
        name: "Workstation",
        platform: "windows",
        key_fingerprint: "abc",
        status: "online",
        last_seen_at: "2026-12-21T00:00:00Z",
        revoked_at: null,
        created_at: "2026-12-21T00:00:00Z",
      },
    ]),
    ...apiOverrides,
  };

  return {
    api,
    user,
    profile: user ? { permissions } : null,
    accessToken: user ? "mem-token" : null,
    isBootstrapping: false,
    isLoggingOut: false,
    logout: vi.fn().mockResolvedValue(null),
    authedRequest: vi.fn((fn: (token: string) => Promise<unknown>) =>
      fn("mem-token"),
    ),
  };
}

function ThemeProbe() {
  const { preference, resolvedTheme, setThemePreference } = useTheme();
  return (
    <div>
      <span data-testid="theme-pref">{preference}</span>
      <span data-testid="theme-resolved">{resolvedTheme}</span>
      <button type="button" onClick={() => void setThemePreference("dark")}>
        Set Dark
      </button>
      <button type="button" onClick={() => void setThemePreference("light")}>
        Set Light
      </button>
    </div>
  );
}

function ToastProbe() {
  const { pushToast } = useToast();
  return (
    <div>
      <button
        type="button"
        onClick={() =>
          pushToast({ tone: "success", title: "Saved successfully" })
        }
      >
        Push Toast
      </button>
      <button
        type="button"
        onClick={() => pushToast({ tone: "error", title: "Action failed" })}
      >
        Push Error
      </button>
    </div>
  );
}

beforeEach(() => {
  mockUseAuth.mockReset();
  mockPush.mockReset();
  mockPathname = "/dashboard";
  window.localStorage.clear();
  window.sessionStorage.clear();
  document.documentElement.dataset.theme = "dark";
});

afterEach(() => {
  cleanup();
});

describe("Wave 1 — ThemeProvider", () => {
  it("hydrates theme from UserPreferences, persists changes, and writes zero browser storage", async () => {
    const auth = buildMockAuth();
    mockUseAuth.mockReturnValue(auth);

    render(
      <ThemeProvider>
        <ThemeProbe />
      </ThemeProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("theme-pref")).toHaveTextContent("light");
    });
    expect(screen.getByTestId("theme-resolved")).toHaveTextContent("light");
    expect(document.documentElement.dataset.theme).toBe("light");

    fireEvent.click(screen.getByRole("button", { name: "Set Dark" }));
    await waitFor(() => {
      expect(auth.api.updatePreferences).toHaveBeenCalledWith("mem-token", {
        theme: "dark",
      });
    });
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
  });

  it("reverts theme when backend persistence fails", async () => {
    const auth = buildMockAuth({
      apiOverrides: {
        updatePreferences: vi.fn().mockRejectedValue(new Error("Network down")),
      },
    });
    mockUseAuth.mockReturnValue(auth);

    function SafeProbe() {
      const { preference, setThemePreference } = useTheme();
      return (
        <div>
          <span data-testid="pref">{preference}</span>
          <button
            type="button"
            onClick={() => {
              void setThemePreference("dark").catch(() => {});
            }}
          >
            Try Dark
          </button>
        </div>
      );
    }

    render(
      <ThemeProvider>
        <SafeProbe />
      </ThemeProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("pref")).toHaveTextContent("light");
    });

    fireEvent.click(screen.getByRole("button", { name: "Try Dark" }));
    await waitFor(() => {
      expect(screen.getByTestId("pref")).toHaveTextContent("light");
    });
    expect(document.documentElement.dataset.theme).toBe("light");
  });
});

describe("Wave 1 — ToastProvider", () => {
  it("renders accessible status and alert toasts, stays below modal/drawer z-50, and supports manual dismiss", () => {
    render(
      <ToastProvider>
        <ToastProbe />
      </ToastProvider>,
    );

    const toastRegion = screen.getByLabelText("Notifications");
    expect(toastRegion).toHaveAttribute("aria-live", "polite");
    expect(toastRegion.className).toContain("z-40");
    expect(toastRegion.className).not.toContain("z-[60]");

    fireEvent.click(screen.getByRole("button", { name: "Push Toast" }));
    expect(screen.getByRole("status")).toHaveTextContent("Saved successfully");

    fireEvent.click(screen.getByRole("button", { name: "Push Error" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Action failed");

    const dismissButtons = screen.getAllByRole("button", {
      name: "Dismiss notification",
    });
    fireEvent.click(dismissButtons[0]);
    expect(screen.queryByText("Saved successfully")).not.toBeInTheDocument();
    expect(screen.getByText("Action failed")).toBeInTheDocument();
  });
});

describe("Wave 1 — SystemStatusPill", () => {
  it("shows Operational state, opens popover with DB/Redis/device details, and re-checks", async () => {
    const auth = buildMockAuth();
    mockUseAuth.mockReturnValue(auth);

    render(
      <ShellStatusProvider>
        <SystemStatusPill />
      </ShellStatusProvider>,
    );

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /Platform health — Operational/i }),
      ).toBeInTheDocument();
    });

    fireEvent.click(
      screen.getByRole("button", { name: /Platform health — Operational/i }),
    );
    expect(
      screen.getByRole("region", { name: "Platform health details" }),
    ).toBeInTheDocument();
    expect(screen.getByText("PostgreSQL")).toBeInTheDocument();
    expect(screen.getByText("Redis")).toBeInTheDocument();
    expect(screen.getByText("1 of 1 enrolled device online")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Re-check" }));
    await waitFor(() => {
      expect(auth.api.health).toHaveBeenCalledTimes(2);
    });
  });

  it("shows Degraded when /ready is degraded and Offline when /health fails", async () => {
    const degradedAuth = buildMockAuth({
      apiOverrides: {
        ready: vi.fn().mockResolvedValue({
          status: "degraded",
          components: {
            database: { status: "ok" },
            redis: { status: "error", detail: "unreachable" },
          },
        }),
      },
    });
    mockUseAuth.mockReturnValue(degradedAuth);

    const { unmount } = render(
      <ShellStatusProvider>
        <SystemStatusPill />
      </ShellStatusProvider>,
    );

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /Platform health — Degraded/i }),
      ).toBeInTheDocument();
    });
    unmount();

    const offlineAuth = buildMockAuth({
      apiOverrides: {
        health: vi.fn().mockRejectedValue(new Error("ECONNREFUSED")),
      },
    });
    mockUseAuth.mockReturnValue(offlineAuth);

    render(
      <ShellStatusProvider>
        <SystemStatusPill />
      </ShellStatusProvider>,
    );

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /Platform health — Offline/i }),
      ).toBeInTheDocument();
    });
  });
});

describe("Wave 1 — CommandPalette & AppShell", () => {
  it("opens on Ctrl+K, filters commands, hides unauthorized routes, delegates goals, and closes on Escape", async () => {
    const auth = buildMockAuth({
      permissions: ["tasks:read:own", "tasks:create"],
    });
    mockUseAuth.mockReturnValue(auth);

    function Harness() {
      return (
        <ThemeProvider>
          <ToastProvider>
            <ShellStatusProvider>
              <AppShell title="Command Center">
                <p>Workspace body</p>
              </AppShell>
            </ShellStatusProvider>
          </ToastProvider>
        </ThemeProvider>
      );
    }

    render(<Harness />);

    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    expect(
      screen.getByRole("dialog", { name: "Command palette" }),
    ).toBeInTheDocument();

    // Admin Console must not appear without users:list
    expect(screen.queryByText("Admin Console")).not.toBeInTheDocument();

    const search = screen.getByRole("textbox", { name: "Search commands" });
    fireEvent.change(search, { target: { value: "Analyze quarterly revenue" } });
    expect(
      screen.getByText('Delegate goal: "Analyze quarterly revenue"'),
    ).toBeInTheDocument();

    fireEvent.keyDown(search, { key: "Enter" });
    expect(mockPush).toHaveBeenCalledWith(
      "/tasks/new?objective=Analyze%20quarterly%20revenue",
    );

    // Re-open and dismiss with Escape
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    expect(
      screen.getByRole("dialog", { name: "Command palette" }),
    ).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Search commands" }), {
      key: "Escape",
    });
    expect(
      screen.queryByRole("dialog", { name: "Command palette" }),
    ).not.toBeInTheDocument();
  });

  it("renders skip link, pending approvals badge, collapsible rail, account popover, direct Sign Out, and mobile drawer", async () => {
    const auth = buildMockAuth();
    mockUseAuth.mockReturnValue(auth);

    render(
      <ThemeProvider>
        <ToastProvider>
          <ShellStatusProvider>
            <AppShell title="Dashboard">
              <div>Content</div>
            </AppShell>
          </ShellStatusProvider>
        </ToastProvider>
      </ThemeProvider>,
    );

    expect(
      screen.getByRole("link", { name: "Skip to main content" }),
    ).toHaveAttribute("href", "#atlas-main-content");

    // Live pending approvals badge from ShellStatusProvider
    await waitFor(() => {
      expect(screen.getByLabelText("3 pending")).toBeInTheDocument();
    });

    // Direct Sign Out button always visible
    expect(
      screen.getByRole("button", { name: "Sign Out" }),
    ).toBeInTheDocument();

    // New Mission CTA gated on tasks:create and placed outside <main>
    const mainEl = screen.getByRole("main");
    const newMissionLink = screen.getByRole("link", { name: /New Mission/i });
    expect(newMissionLink).toHaveAttribute("href", "/tasks/new");
    expect(mainEl.contains(newMissionLink)).toBe(false);

    // Collapse & expand rail
    fireEvent.click(
      screen.getByRole("button", { name: "Collapse navigation rail" }),
    );
    expect(
      screen.getByRole("button", { name: "Expand navigation rail" }),
    ).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "Expand navigation rail" }),
    );

    // Open Account popover
    fireEvent.click(
      screen.getByRole("button", { name: "Toggle account menu" }),
    );
    expect(
      screen.getByRole("region", { name: "Account menu" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Settings" })).toBeInTheDocument();

    // Open and close mobile drawer
    fireEvent.click(
      screen.getByRole("button", { name: "Open navigation menu" }),
    );
    expect(
      screen.getByRole("dialog", { name: "Mobile navigation" }),
    ).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "Close navigation menu" }),
    );
    expect(
      screen.queryByRole("dialog", { name: "Mobile navigation" }),
    ).not.toBeInTheDocument();

    // Controlled CommandPalette smoke check
    const onOpenChange = vi.fn();
    render(<CommandPalette open={true} onOpenChange={onOpenChange} />);
    await act(async () => {
      fireEvent.click(screen.getByText("Re-check System Health"));
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});

describe("Wave 1 — ConfirmDialog focus trap", () => {
  it("traps Tab and Shift+Tab focus cleanly within the open dialog", () => {
    render(
      <div>
        <button type="button">Outside Button</button>
        <ConfirmDialog
          open={true}
          title="Confirm Action"
          description="Verify before proceeding."
          confirmLabel="Proceed"
          cancelLabel="Stay"
          onConfirm={vi.fn()}
          onCancel={vi.fn()}
        />
      </div>,
    );

    const stayBtn = screen.getByRole("button", { name: "Stay" });
    const proceedBtn = screen.getByRole("button", { name: "Proceed" });

    expect(document.activeElement).toBe(stayBtn);

    // Shift+Tab from first element wraps to last
    fireEvent.keyDown(window, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(proceedBtn);

    // Tab from last element wraps to first
    fireEvent.keyDown(window, { key: "Tab" });
    expect(document.activeElement).toBe(stayBtn);
  });
});
