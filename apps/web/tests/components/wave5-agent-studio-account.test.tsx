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
  AgentItem,
  AgentVersionItem,
  ToolDefinitionItem,
} from "@atlas/shared-types";
import { AtlasApiError } from "../../src/lib/api-client";
import {
  AgentCreateDrawer,
  AgentDetailView,
  canCreateAgentVersion,
  canManageAgent,
  canonicalAgentConfigKey,
  diffAgentVersions,
  validateAgentConfigClient,
  validateAgentMetadataClient,
} from "../../src/components/agents";
import ProfilePage from "../../src/app/profile/page";
import SettingsPage from "../../src/app/settings/page";
import SessionsPage from "../../src/app/sessions/page";

const mockUseAuth = vi.fn();
const mockApplyTheme = vi.fn();

vi.mock("@/lib/auth-context", () => ({
  useAuth: () => mockUseAuth(),
}));

vi.mock("@/lib/theme-context", () => ({
  useTheme: () => ({
    preference: "dark",
    resolvedTheme: "dark",
    isSaving: false,
    applyTheme: mockApplyTheme,
    setThemePreference: vi.fn(),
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
  usePathname: () => "/agents/ag-custom",
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
  }),
}));

const HASH_1 = "1".repeat(64);
const HASH_2 = "2".repeat(64);
const HASH_3 = "3".repeat(64);

function makeVersion(
  version: number,
  overrides: Partial<AgentVersionItem> = {},
): AgentVersionItem {
  return {
    id: `agv-${version}`,
    agent_id: "ag-custom",
    version,
    instructions: `Instructions for version ${version}.`,
    capabilities: ["analysis"],
    allowed_tools: ["fs.read"],
    model_policy: { allow_cloud: true },
    memory_policy: {},
    execution_limits: {
      max_steps: 10,
      max_timeout_seconds: 60,
      max_retries: 2,
    },
    output_schema: { type: "object" },
    definition_hash: version === 1 ? HASH_1 : version === 2 ? HASH_2 : HASH_3,
    is_active: true,
    created_at: `2026-12-2${version}T05:00:00Z`,
    ...overrides,
  };
}

function makeCustomAgent(overrides: Partial<AgentItem> = {}): AgentItem {
  const v1 = makeVersion(1, { allowed_tools: ["fs.read"] });
  const v2 = makeVersion(2, {
    instructions: "Instructions for version 2 updated.",
    allowed_tools: ["fs.read", "git.inspect"],
    capabilities: ["analysis", "git"],
  });
  return {
    id: "ag-custom",
    owner_id: "user-owner",
    slug: "custom-analyst",
    name: "Custom Analyst",
    description: "Analyzes repository and workspace files.",
    agent_type: "custom",
    status: "active",
    is_task_scoped: false,
    scoped_task_id: null,
    created_at: "2026-12-20T05:00:00Z",
    updated_at: "2026-12-21T05:00:00Z",
    latest_version: v2,
    versions: [v2, v1],
    ...overrides,
  };
}

function makeBuiltinAgent(): AgentItem {
  const v1 = makeVersion(1, { agent_id: "ag-builtin" });
  return {
    id: "ag-builtin",
    owner_id: null,
    slug: "developer",
    name: "Developer Agent",
    description: "Built-in platform developer agent.",
    agent_type: "builtin",
    status: "active",
    is_task_scoped: false,
    scoped_task_id: null,
    created_at: "2026-12-20T05:00:00Z",
    updated_at: "2026-12-20T05:00:00Z",
    latest_version: v1,
    versions: [v1],
  };
}

const SAMPLE_TOOLS: ToolDefinitionItem[] = [
  {
    id: "tool-1",
    name: "fs.read",
    version: "1.0.0",
    display_name: "Read File",
    category: "filesystem",
    description: "Read workspace file",
    input_schema: { type: "object" },
    output_schema: { type: "object" },
    schema_hash: HASH_1,
    default_risk_class: "low",
    default_target: "local_desktop",
    allowed_targets: ["local_desktop"],
    required_permissions: ["tools:execute"],
    timeout_seconds: 15,
    max_timeout_seconds: 30,
    max_output_bytes: 65536,
    requires_workspace: true,
    supports_cancellation: false,
    network_access: false,
    is_prohibited_autonomous: false,
    is_enabled: true,
    updated_at: "2026-12-20T05:00:00Z",
  },
  {
    id: "tool-2",
    name: "git.inspect",
    version: "1.0.0",
    display_name: "Inspect Git",
    category: "git",
    description: "Inspect repository status and diff",
    input_schema: { type: "object" },
    output_schema: { type: "object" },
    schema_hash: HASH_2,
    default_risk_class: "low",
    default_target: "local_desktop",
    allowed_targets: ["local_desktop"],
    required_permissions: ["tools:execute"],
    timeout_seconds: 15,
    max_timeout_seconds: 30,
    max_output_bytes: 65536,
    requires_workspace: true,
    supports_cancellation: false,
    network_access: false,
    is_prohibited_autonomous: false,
    is_enabled: true,
    updated_at: "2026-12-20T05:00:00Z",
  },
];

beforeEach(() => {
  mockUseAuth.mockReset();
  mockApplyTheme.mockReset();
});

afterEach(() => {
  cleanup();
});

describe("Wave 5 agent-validation & RBAC helpers", () => {
  it("validates metadata, limits, output schema, canonical keys, and version diffs", () => {
    expect(
      validateAgentMetadataClient({
        slug: "Bad Slug!",
        name: "A",
        description: "no",
        requireSlug: true,
      }).length,
    ).toBe(3);

    expect(
      validateAgentConfigClient({
        instructions: "hi",
        capabilities: [],
        allowed_tools: [],
        model_policy: {},
        memory_policy: {},
        execution_limits: { max_steps: 99, max_timeout_seconds: 0 },
        output_schema: {},
      }).length,
    ).toBeGreaterThanOrEqual(5);

    const k1 = canonicalAgentConfigKey({
      instructions: "Test instructions",
      capabilities: ["a"],
      allowed_tools: ["fs.read"],
      model_policy: { b: 2, a: 1 },
    });
    const k2 = canonicalAgentConfigKey({
      instructions: "  Test instructions  ",
      capabilities: ["a"],
      allowed_tools: ["fs.read", "fs.read"],
      model_policy: { a: 1, b: 2 },
    });
    expect(k1).toBe(k2);

    const v1 = makeVersion(1, { allowed_tools: ["fs.read"], capabilities: ["a"] });
    const v2 = makeVersion(2, {
      allowed_tools: ["fs.read", "git.inspect"],
      capabilities: ["a", "b"],
    });
    const diff = diffAgentVersions(v1, v2);
    expect(diff.addedTools).toEqual(["git.inspect"]);
    expect(diff.removedTools).toEqual([]);
    expect(diff.addedCapabilities).toEqual(["b"]);
    expect(diff.hashChanged).toBe(true);
  });

  it("enforces strict RBAC for built-in, custom, foreign, and dynamic agents", () => {
    const builtin = makeBuiltinAgent();
    const custom = makeCustomAgent();
    const dynamic = makeCustomAgent({ agent_type: "dynamic" });

    expect(canManageAgent(builtin, "u1", ["agents:manage:own"])).toBe(false);
    expect(canManageAgent(builtin, "u1", ["agents:manage:system"])).toBe(true);
    expect(canManageAgent(custom, "user-owner", ["agents:manage:own"])).toBe(
      true,
    );
    expect(canManageAgent(custom, "other-user", ["agents:manage:own"])).toBe(
      false,
    );
    expect(
      canCreateAgentVersion(dynamic, "user-owner", ["agents:manage:own"]),
    ).toBe(false);
  });
});

describe("Wave 5 Validation Integrity & Immutable Versioning", () => {
  it("prevents publishing when config changes after validation, and submits exact validated payload", async () => {
    const agent = makeCustomAgent();
    const validateAgent = vi.fn().mockResolvedValue({
      valid: true,
      errors: [],
      normalized_tools: ["fs.read", "git.inspect"],
      definition_hash: HASH_3,
    });
    const createAgentVersion = vi
      .fn()
      .mockResolvedValue(makeVersion(3, { definition_hash: HASH_3 }));

    mockUseAuth.mockReturnValue({
      api: {
        getAgent: vi.fn().mockResolvedValue(agent),
        listTools: vi
          .fn()
          .mockResolvedValue({ items: SAMPLE_TOOLS, total: 2 }),
        validateAgent,
        createAgentVersion,
        updateAgent: vi.fn(),
      },
      accessToken: "test-token",
      user: { id: "user-owner", roles: ["USER"] },
      profile: {
        permissions: ["agents:read", "agents:manage:own", "tools:read"],
      },
      authedRequest: vi.fn((fn: (t: string) => Promise<unknown>) =>
        fn("test-token"),
      ),
    });

    render(<AgentDetailView agentId="ag-custom" />);
    expect(await screen.findByText("Custom Analyst")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: /Edit & Validate/i }));
    const publishBtn = screen.getByRole("button", {
      name: "Publish Version v3",
    });
    expect(publishBtn).toBeDisabled();

    // Validate current config -> enables publish
    fireEvent.click(
      screen.getByRole("button", { name: "Validate Definition" }),
    );
    await waitFor(() => expect(publishBtn).toBeEnabled());
    expect(screen.getByText(/Definition Validated/i)).toBeInTheDocument();

    // Any single edit invalidates previous validation & disables Publish immediately
    const instructionsBox = screen.getByLabelText("System Instructions");
    fireEvent.change(instructionsBox, {
      target: { value: "Instructions for version 2 updated with extra rule." },
    });
    expect(
      screen.getByText(/Validation Stale — Re-validate Required/i),
    ).toBeInTheDocument();
    expect(publishBtn).toBeDisabled();

    // Re-validate and publish exact validated snapshot
    fireEvent.click(
      screen.getByRole("button", { name: "Validate Definition" }),
    );
    await waitFor(() => expect(publishBtn).toBeEnabled());
    fireEvent.click(publishBtn);

    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("Publish Immutable Version v3");
    expect(dialog).toHaveTextContent(HASH_3);
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Confirm Publish v3" }),
    );

    await waitFor(() => {
      expect(createAgentVersion).toHaveBeenCalledTimes(1);
      expect(createAgentVersion).toHaveBeenCalledWith(
        "test-token",
        "ag-custom",
        expect.objectContaining({
          instructions: "Instructions for version 2 updated with extra rule.",
        }),
      );
    });
  });

  it("clones an immutable historical version (v1) into editor as new draft targeting v3", async () => {
    const agent = makeCustomAgent();
    mockUseAuth.mockReturnValue({
      api: {
        getAgent: vi.fn().mockResolvedValue(agent),
        listTools: vi
          .fn()
          .mockResolvedValue({ items: SAMPLE_TOOLS, total: 2 }),
        validateAgent: vi.fn(),
        createAgentVersion: vi.fn(),
      },
      accessToken: "test-token",
      user: { id: "user-owner", roles: ["USER"] },
      profile: {
        permissions: ["agents:read", "agents:manage:own", "tools:read"],
      },
      authedRequest: vi.fn((fn: (t: string) => Promise<unknown>) =>
        fn("test-token"),
      ),
    });

    render(<AgentDetailView agentId="ag-custom" />);
    expect(await screen.findByText("Custom Analyst")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: /Versions & Compare/i }));
    fireEvent.click(
      screen.getByRole("button", { name: "Clone v1 to Editor" }),
    );

    expect(
      screen.getByText(/Draft cloned from immutable v1 — will publish as v3/i),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("System Instructions")).toHaveValue(
      "Instructions for version 1.",
    );
    expect(
      screen.getByRole("button", { name: "Publish Version v3" }),
    ).toBeDisabled();
  });

  it("hides mutation controls on built-in agents for standard users, enables for SUPER_ADMIN", async () => {
    const builtin = makeBuiltinAgent();
    mockUseAuth.mockReturnValue({
      api: {
        getAgent: vi.fn().mockResolvedValue(builtin),
        listTools: vi
          .fn()
          .mockResolvedValue({ items: SAMPLE_TOOLS, total: 2 }),
      },
      accessToken: "test-token",
      user: { id: "user-1", roles: ["USER"] },
      profile: { permissions: ["agents:read", "agents:manage:own"] },
      authedRequest: vi.fn((fn: (t: string) => Promise<unknown>) =>
        fn("test-token"),
      ),
    });

    const { unmount } = render(<AgentDetailView agentId="ag-builtin" />);
    expect(await screen.findByText("Developer Agent")).toBeInTheDocument();
    expect(
      screen.getByText("System Built-in (Read-Only)"),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("tab", { name: /Edit & Validate/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Archive Agent" }),
    ).not.toBeInTheDocument();
    unmount();

    mockUseAuth.mockReturnValue({
      api: {
        getAgent: vi.fn().mockResolvedValue(builtin),
        listTools: vi
          .fn()
          .mockResolvedValue({ items: SAMPLE_TOOLS, total: 2 }),
      },
      accessToken: "test-token",
      user: { id: "super-1", roles: ["SUPER_ADMIN"] },
      profile: {
        permissions: ["agents:read", "agents:manage:system", "tools:read"],
      },
      authedRequest: vi.fn((fn: (t: string) => Promise<unknown>) =>
        fn("test-token"),
      ),
    });

    render(<AgentDetailView agentId="ag-builtin" />);
    expect(await screen.findByText("Developer Agent")).toBeInTheDocument();
    expect(
      screen.getByRole("tab", { name: /Edit & Validate/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Archive Agent" }),
    ).toBeInTheDocument();
  });

  it("renders identical non-disclosing UI for 403 and 404 agent errors (F6)", async () => {
    mockUseAuth.mockReturnValue({
      api: {
        getAgent: vi
          .fn()
          .mockRejectedValue(
            new AtlasApiError(403, "RESOURCE_ACCESS_DENIED", "Secret", "r1"),
          ),
      },
      accessToken: "t",
      user: { id: "u1", roles: ["USER"] },
      profile: { permissions: ["agents:read"] },
      authedRequest: vi.fn((fn: (t: string) => Promise<unknown>) => fn("t")),
    });
    const { unmount } = render(<AgentDetailView agentId="foreign" />);
    const text403 = (await screen.findByRole("alert")).textContent;
    expect(text403).toContain("Agent Not Available");
    expect(text403).not.toContain("403");
    unmount();

    mockUseAuth.mockReturnValue({
      api: {
        getAgent: vi
          .fn()
          .mockRejectedValue(
            new AtlasApiError(404, "AGENT_NOT_FOUND", "Missing", "r2"),
          ),
      },
      accessToken: "t",
      user: { id: "u1", roles: ["USER"] },
      profile: { permissions: ["agents:read"] },
      authedRequest: vi.fn((fn: (t: string) => Promise<unknown>) => fn("t")),
    });
    render(<AgentDetailView agentId="missing" />);
    expect((await screen.findByRole("alert")).textContent).toBe(text403);
  });

  it("prevents duplicate submission and confirms discarding dirty create drawer", async () => {
    let resolveCreate!: (value: AgentItem) => void;
    const onCreate = vi.fn().mockImplementation(
      () =>
        new Promise<AgentItem>((resolve) => {
          resolveCreate = resolve;
        }),
    );
    const onClose = vi.fn();

    render(
      <AgentCreateDrawer
        open={true}
        tools={SAMPLE_TOOLS}
        onClose={onClose}
        onCreate={onCreate}
      />,
    );

    fireEvent.change(screen.getByLabelText("Agent Name"), {
      target: { value: "QA Auditor" },
    });
    fireEvent.change(screen.getByLabelText("Description"), {
      target: { value: "Checks code quality thoroughly" },
    });
    fireEvent.change(screen.getByLabelText("System Instructions"), {
      target: { value: "Inspect tests and report regressions accurately." },
    });
    fireEvent.change(screen.getByLabelText(/Capabilities/i), {
      target: { value: "qa" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    fireEvent.click(screen.getByLabelText(/fs\.read/i));

    const submitBtn = screen.getByRole("button", { name: "Create Agent (v1)" });
    fireEvent.click(submitBtn);
    fireEvent.click(submitBtn);
    expect(onCreate).toHaveBeenCalledTimes(1);

    resolveCreate(makeCustomAgent());
    await waitFor(() => expect(onCreate).toHaveBeenCalledTimes(1));

    // Close dirty drawer -> triggers discard confirmation
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.getByRole("dialog", { name: /Discard Unsaved/i })).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("Wave 5 Account Suite Polish", () => {
  it("Profile collapses raw RBAC codes and discloses unverified Google OAuth status", async () => {
    mockUseAuth.mockReturnValue({
      api: {
        listSecurityEvents: vi.fn().mockResolvedValue({ items: [], total: 0 }),
        updateProfile: vi.fn(),
        resendVerification: vi.fn(),
        unlinkOAuthIdentity: vi.fn(),
      },
      accessToken: "test-token",
      user: { id: "u1", roles: ["USER"], email_verified: true },
      profile: {
        id: "u1",
        email: "ada@example.com",
        full_name: "Ada Lovelace",
        bio: null,
        avatar_url: null,
        timezone: "UTC",
        locale: "en-US",
        account_status: "active",
        email_verified: true,
        roles: ["USER"],
        permissions: ["tasks:read:own", "agents:read"],
      },
      identities: [],
      refreshUserData: vi.fn(),
      startGoogleOAuth: vi.fn(),
      authedRequest: vi.fn((fn: (t: string) => Promise<unknown>) =>
        fn("test-token"),
      ),
    });

    render(<ProfilePage />);
    expect(await screen.findByText("Ada Lovelace")).toBeInTheDocument();
    expect(
      screen.getByText(/have not been verified against live Google servers/i),
    ).toBeInTheDocument();
    const details = screen
      .getByText(/Technical Access & Permissions \(2\)/i)
      .closest("details");
    expect(details).not.toHaveAttribute("open");
  });

  it("Settings syncs theme radio group with ThemeProvider and requires ConfirmDialog on delete", async () => {
    const deleteAccount = vi.fn();
    mockUseAuth.mockReturnValue({
      api: {
        getPreferences: vi.fn().mockResolvedValue({
          theme: "dark",
          email_notifications: true,
          security_alerts_email: true,
          product_updates_email: false,
          default_autonomy_level: "assisted",
          default_execution_location: "hybrid",
          data_sharing_opt_in: false,
        }),
        updatePreferences: vi.fn().mockResolvedValue({ theme: "light" }),
        changePassword: vi.fn(),
        deactivateAccount: vi.fn(),
        deleteAccount,
      },
      accessToken: "test-token",
      user: { id: "u1", roles: ["USER"], has_password: true },
      profile: { permissions: [] },
      refreshUserData: vi.fn(),
      clearAuthState: vi.fn(),
      authedRequest: vi.fn((fn: (t: string) => Promise<unknown>) =>
        fn("test-token"),
      ),
    });

    render(<SettingsPage />);
    const lightRadio = await screen.findByRole("radio", { name: /Light/i });
    fireEvent.click(lightRadio);
    expect(mockApplyTheme).toHaveBeenCalledWith("light");
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);

    // Delete account opens ConfirmDialog instead of deleting immediately
    fireEvent.change(screen.getByLabelText("Password for account deletion"), {
      target: { value: "MyPassword123!" },
    });
    fireEvent.change(screen.getByLabelText("Deletion confirmation phrase"), {
      target: { value: "DELETE MY ACCOUNT" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Delete Account" }));
    expect(deleteAccount).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toHaveTextContent(
      "Confirm Account Deletion",
    );
  });

  it("Sessions collapses User-Agent and requires ConfirmDialog before revoking", async () => {
    const revokeSession = vi.fn().mockResolvedValue({});
    mockUseAuth.mockReturnValue({
      api: { revokeSession },
      accessToken: "test-token",
      user: { id: "u1", roles: ["USER"] },
      profile: { permissions: [] },
      sessions: [
        {
          id: "s-other",
          device_name: "Work Laptop",
          auth_method: "password",
          ip_address: "10.0.0.2",
          user_agent: "Mozilla/5.0 SecretUA",
          is_current: false,
          revoked_at: null,
          revoke_reason: null,
          created_at: "2026-12-20T05:00:00Z",
          expires_at: "2026-12-27T05:00:00Z",
        },
      ],
      refreshUserData: vi.fn(),
      logout: vi.fn(),
      isLoggingOut: false,
      authedRequest: vi.fn((fn: (t: string) => Promise<unknown>) =>
        fn("test-token"),
      ),
    });

    render(<SessionsPage />);
    expect(screen.getByText("Work Laptop")).toBeInTheDocument();
    const details = screen.getByText("Technical Details").closest("details");
    expect(details).not.toHaveAttribute("open");

    fireEvent.click(screen.getByRole("button", { name: "Revoke Session" }));
    expect(revokeSession).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Confirm Revoke" }));
    await waitFor(() =>
      expect(revokeSession).toHaveBeenCalledWith("test-token", "s-other"),
    );
  });
});
