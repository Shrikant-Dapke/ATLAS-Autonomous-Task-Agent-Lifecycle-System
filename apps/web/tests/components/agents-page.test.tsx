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
import type { AgentItem } from "@atlas/shared-types";
import { AtlasApiError } from "../../src/lib/api-client";
import AgentsPage from "../../src/app/agents/page";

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
  usePathname: () => "/agents",
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
  }),
}));

function makeAgents(): AgentItem[] {
  return [
    {
      id: "ag-1",
      owner_id: null,
      slug: "researcher",
      name: "Research Agent",
      description: "Gathers structured research summaries",
      agent_type: "builtin",
      status: "active",
      is_task_scoped: false,
      scoped_task_id: null,
      created_at: "2026-12-20T05:00:00Z",
      updated_at: "2026-12-20T05:00:00Z",
      latest_version: {
        id: "agv-1",
        agent_id: "ag-1",
        version: 1,
        instructions: "Research safely",
        capabilities: ["research"],
        allowed_tools: ["web.search", "url.read"],
        model_policy: {},
        memory_policy: {},
        execution_limits: { max_timeout_seconds: 60 },
        output_schema: { type: "object" },
        definition_hash: "a".repeat(64),
        is_active: true,
        created_at: "2026-12-20T05:00:00Z",
      },
      versions: [
        {
          id: "agv-1",
          agent_id: "ag-1",
          version: 1,
          instructions: "Research safely",
          capabilities: ["research"],
          allowed_tools: ["web.search", "url.read"],
          model_policy: {},
          memory_policy: {},
          execution_limits: { max_timeout_seconds: 60 },
          output_schema: { type: "object" },
          definition_hash: "a".repeat(64),
          is_active: true,
          created_at: "2026-12-20T05:00:00Z",
        },
      ],
    },
  ];
}

function buildAuth(listAgents: ReturnType<typeof vi.fn>) {
  return {
    api: { listAgents },
    accessToken: "test-token",
    user: { id: "user-owner", roles: ["USER"] },
    profile: { permissions: ["agents:read", "agents:manage:own"] },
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

describe("AgentsPage (read-only catalog)", () => {
  it("renders loading, populated agent metadata, version history, and exposes zero mutation controls", async () => {
    const listAgents = vi.fn().mockResolvedValue(makeAgents());
    mockUseAuth.mockReturnValue(buildAuth(listAgents));

    render(<AgentsPage />);
    expect(screen.getByText("Loading agent catalog...")).toBeInTheDocument();

    expect(await screen.findByText("Research Agent")).toBeInTheDocument();
    expect(screen.getByText("researcher")).toBeInTheDocument();
    expect(screen.getByText("builtin")).toBeInTheDocument();
    expect(screen.getByText("web.search")).toBeInTheDocument();
    expect(screen.getByText("url.read")).toBeInTheDocument();
    expect(screen.getByText("research")).toBeInTheDocument();

    // Expand read-only version history
    fireEvent.click(
      screen.getByRole("button", { name: /Show version history \(1\)/i }),
    );
    expect(screen.getByText("v1")).toBeInTheDocument();

    // Strictly read-only: no create, edit, delete, or archive controls
    expect(
      screen.queryByRole("button", { name: /create|new|edit|delete|archive/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: /create|new|edit|delete|archive/i }),
    ).not.toBeInTheDocument();
  });

  it("renders empty state and handles error with Retry", async () => {
    const listAgents = vi
      .fn()
      .mockRejectedValueOnce(
        new AtlasApiError(500, "SERVER_ERR", "Registry offline", "req-ag-1"),
      )
      .mockResolvedValueOnce([]);
    mockUseAuth.mockReturnValue(buildAuth(listAgents));

    render(<AgentsPage />);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Registry offline");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    await waitFor(() => {
      expect(screen.getByText("No agents available")).toBeInTheDocument();
    });
    expect(listAgents).toHaveBeenCalledTimes(2);
  });
});
