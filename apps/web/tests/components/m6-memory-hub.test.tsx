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
  KnowledgeDocumentItem,
  MemoryItem,
  TaskContextResponse,
} from "@atlas/shared-types";
import { AppShell } from "../../src/components/AppShell";
import { GoalLauncher } from "../../src/components/dashboard";
import { MemoryHubView } from "../../src/components/memory";
import {
  ShellStatusProvider,
  ToastProvider,
} from "../../src/components/shell";
import {
  RetrievedContextPanel,
  TaskBuilderForm,
} from "../../src/components/tasks";
import { ThemeProvider } from "../../src/lib/theme-context";

const mockUseAuth = vi.fn();
const mockPush = vi.fn();
const mockReplace = vi.fn();
let mockSearchParams = new URLSearchParams();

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
  usePathname: () => "/memory",
  useSearchParams: () => mockSearchParams,
  useRouter: () => ({
    push: mockPush,
    replace: mockReplace,
  }),
}));

function makeMemory(overrides: Partial<MemoryItem> = {}): MemoryItem {
  return {
    id: "mem-1",
    memory_type: "semantic",
    status: "active",
    trust_level: "verified",
    data_classification: "internal",
    title: "Release checklist",
    content: "Verify canary metrics before promotion.",
    content_hash: "a".repeat(64),
    tags: ["release"],
    metadata: {},
    source_type: "user",
    source_task_id: null,
    source_conversation_id: null,
    source_document_id: null,
    confidence: 1,
    has_embedding: false,
    embedding_provider: null,
    embedding_model: null,
    embedding_dimensions: null,
    embedding_status: "skipped_policy",
    expires_at: null,
    reviewed_at: null,
    created_at: "2026-12-24T06:00:00Z",
    updated_at: "2026-12-24T06:00:00Z",
    ...overrides,
  };
}

function makeDoc(
  overrides: Partial<KnowledgeDocumentItem> = {},
): KnowledgeDocumentItem {
  return {
    id: "doc-1",
    title: "PG17 Runbook",
    filename: "runbook.md",
    media_type: "text/markdown",
    source_type: "upload",
    source_artifact_id: null,
    data_classification: "internal",
    sha256: "b".repeat(64),
    size_bytes: 512,
    indexing_status: "ready_lexical_only",
    chunk_count: 1,
    error_message: null,
    tags: ["postgres"],
    metadata: {},
    indexed_at: "2026-12-24T06:05:00Z",
    created_at: "2026-12-24T06:00:00Z",
    updated_at: "2026-12-24T06:05:00Z",
    ...overrides,
  };
}

function setupAuth({
  permissions = [
    "memories:read:own",
    "memories:write:own",
    "memories:delete:own",
    "knowledge:read:own",
    "knowledge:write:own",
    "knowledge:delete:own",
    "tasks:read:own",
    "tasks:create",
    "tasks:update:own",
    "agents:read",
  ],
  apiOverrides = {},
}: {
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
      theme: "dark",
      email_notifications: true,
      security_alerts_email: true,
      product_updates_email: false,
      default_autonomy_level: "assisted",
      default_execution_location: "hybrid",
      data_sharing_opt_in: false,
      updated_at: "2026-12-24T00:00:00Z",
    }),
    listMemories: vi.fn().mockImplementation((_t: string, params?: { status?: string }) => {
      if (params?.status === "proposed") {
        return Promise.resolve({
          items: [
            makeMemory({
              id: "prop-1",
              status: "proposed",
              trust_level: "inferred",
              title: "Proposed note",
              content: "Wait 10 minutes on canary.",
              confidence: 0.85,
              source_task_id: "task-99",
            }),
          ],
          total: 1,
          limit: 15,
          offset: 0,
        });
      }
      return Promise.resolve({
        items: [makeMemory()],
        total: 1,
        limit: 15,
        offset: 0,
      });
    }),
    createMemory: vi.fn().mockResolvedValue(makeMemory({ id: "mem-new" })),
    updateMemory: vi.fn().mockResolvedValue(makeMemory({ title: "Updated" })),
    deleteMemory: vi.fn().mockResolvedValue({ status: "deleted", id: "mem-1" }),
    approveMemory: vi
      .fn()
      .mockResolvedValue(makeMemory({ id: "prop-1", status: "active" })),
    rejectMemory: vi
      .fn()
      .mockResolvedValue(makeMemory({ id: "prop-1", status: "rejected" })),
    searchMemories: vi.fn().mockResolvedValue({
      query: "canary",
      retrieval_mode: "hybrid",
      embedding_status: "ready",
      total: 1,
      hits: [
        {
          source_kind: "knowledge_chunk",
          id: "chunk-1",
          document_id: "doc-1",
          title: "PG17 Runbook",
          excerpt: "Run canary check before migrating.",
          memory_type: "knowledge",
          trust_level: "verified",
          data_classification: "internal",
          source_type: "document",
          source_task_id: null,
          source_conversation_id: null,
          vector_score: 0.912,
          lexical_score: 0.445,
          rrf_score: 0.0321,
          retrieval_mode: "hybrid",
          created_at: "2026-12-24T06:00:00Z",
        },
      ],
    }),
    listKnowledgeDocuments: vi.fn().mockResolvedValue({
      items: [makeDoc()],
      total: 1,
      limit: 15,
      offset: 0,
    }),
    createKnowledgeTextDocument: vi.fn().mockResolvedValue(makeDoc({ id: "doc-2" })),
    uploadKnowledgeDocument: vi.fn().mockResolvedValue(makeDoc({ id: "doc-upload" })),
    listKnowledgeDocumentChunks: vi.fn().mockResolvedValue({
      items: [
        {
          id: "chunk-1",
          document_id: "doc-1",
          chunk_index: 0,
          content: "PostgreSQL backup verification before migration.",
          char_count: 48,
          sha256: "c".repeat(64),
          data_classification: "internal",
          metadata: {},
          has_embedding: false,
          embedding_provider: null,
          embedding_model: null,
          embedding_dimensions: null,
          embedding_status: "skipped_policy",
          created_at: "2026-12-24T06:05:00Z",
        },
      ],
      total: 1,
      limit: 10,
      offset: 0,
    }),
    reindexKnowledgeDocument: vi.fn().mockResolvedValue(makeDoc()),
    deleteKnowledgeDocument: vi
      .fn()
      .mockResolvedValue({ status: "deleted", id: "doc-1" }),
    createTask: vi.fn().mockResolvedValue({ id: "task-created-1" }),
    planTask: vi.fn().mockResolvedValue({
      task: {
        id: "task-created-1",
        user_id: "user-1",
        conversation_id: null,
        title: "Planned mission",
        objective: "Objective",
        status: "ready",
        priority: 0,
        autonomy_level: "assisted",
        data_classification: "internal",
        execution_preferences_json: {},
        intent_json: null,
        current_plan_id: null,
        result_json: null,
        error_json: null,
        retry_count: 0,
        max_retries: 2,
        replan_count: 0,
        max_replans: 1,
        idempotency_key: null,
        started_at: null,
        finished_at: null,
        created_at: "2026-12-24T06:00:00Z",
        updated_at: "2026-12-24T06:00:00Z",
      },
      plans: [],
      steps: [],
    }),
    listAgents: vi.fn().mockResolvedValue([]),
    listTools: vi.fn().mockResolvedValue({ items: [], total: 0 }),
    listDevices: vi.fn().mockResolvedValue([]),
    listWorkspaces: vi.fn().mockResolvedValue([]),
    getDashboardSummary: vi.fn().mockResolvedValue({
      generated_at: "2026-12-24T00:00:00Z",
      tasks: { by_status: {}, active_total: 0 },
      approvals: { pending_total: 0, next_expires_at: null },
      executions: { active_total: 0, last_24h_by_status: {} },
    }),
    extractTaskMemories: vi.fn().mockResolvedValue({
      task_id: "task-1",
      status: "completed",
      created_count: 1,
      memories: [makeMemory({ id: "prop-2", status: "proposed" })],
    }),
    ...apiOverrides,
  };

  mockUseAuth.mockReturnValue({
    api,
    accessToken: "test-token",
    user: { id: "user-1", email: "ada@atlas.dev", full_name: "Ada", roles: ["USER"] },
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

describe("M6-6 Memory & Knowledge Hub", () => {
  beforeEach(() => {
    mockPush.mockReset();
    mockReplace.mockReset();
    mockSearchParams = new URLSearchParams();
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("renders memories CRUD, review queue approve/reject, hybrid search, and knowledge chunks", async () => {
    const api = setupAuth();
    render(wrap(<MemoryHubView />));

    // Active memory listed.
    expect(await screen.findByText("Release checklist")).toBeInTheDocument();

    // Create memory flow with privacy warning on local_private.
    fireEvent.click(screen.getByRole("button", { name: "+ Add Memory" }));
    fireEvent.change(screen.getByLabelText("Title (optional)"), {
      target: { value: "Private note" },
    });
    fireEvent.change(screen.getByLabelText("Data Classification"), {
      target: { value: "local_private" },
    });
    expect(
      screen.getByText(/never sent to cloud embedding models/i),
    ).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Content"), {
      target: { value: "Keep local." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create Memory" }));
    await waitFor(() =>
      expect(api.createMemory).toHaveBeenCalledWith(
        "test-token",
        expect.objectContaining({
          title: "Private note",
          content: "Keep local.",
          data_classification: "local_private",
        }),
      ),
    );

    // Proposed Review Queue tab -> Approve.
    fireEvent.click(screen.getByRole("tab", { name: /Review Queue/i }));
    expect(await screen.findByText("Proposed note")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    await waitFor(() =>
      expect(api.approveMemory).toHaveBeenCalledWith("test-token", "prop-1"),
    );

    // Hybrid Search tab -> score breakdown & provenance.
    fireEvent.click(screen.getByRole("tab", { name: "Hybrid Search" }));
    fireEvent.change(screen.getByLabelText(/Semantic & Lexical Query/i), {
      target: { value: "canary" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    expect(await screen.findByText("Hybrid RRF")).toBeInTheDocument();
    expect(screen.getByText("RRF 0.0321")).toBeInTheDocument();
    expect(screen.getByText("Vec 0.912")).toBeInTheDocument();
    expect(screen.getByText("Embeddings: Vector Ready")).toBeInTheDocument();

    // Knowledge Docs tab -> view chunks + reindex.
    fireEvent.click(screen.getByRole("tab", { name: /Knowledge Docs/i }));
    expect(await screen.findByText("PG17 Runbook")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "View Chunks" }));
    expect(
      await screen.findByText("PostgreSQL backup verification before migration."),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Reindex" }));
    await waitFor(() =>
      expect(api.reindexKnowledgeDocument).toHaveBeenCalledWith(
        "test-token",
        "doc-1",
      ),
    );
  });

  it("hides mutation controls when user has read-only permissions and denies unauthorized users", async () => {
    setupAuth({ permissions: ["memories:read:own"] });
    const { rerender } = render(wrap(<MemoryHubView />));
    expect(await screen.findByText("Release checklist")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "+ Add Memory" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Delete" })).not.toBeInTheDocument();

    setupAuth({ permissions: [] });
    rerender(wrap(<MemoryHubView />));
    expect(
      screen.getByText("Memory & Knowledge access restricted"),
    ).toBeInTheDocument();
  });

  it("shows Memory nav link in AppShell only when permitted", () => {
    setupAuth({ permissions: ["memories:read:own"] });
    const { rerender } = render(
      wrap(
        <AppShell title="Memory">
          <div>Body</div>
        </AppShell>,
      ),
    );
    expect(screen.getAllByRole("link", { name: "Memory" }).length).toBeGreaterThan(0);

    setupAuth({ permissions: ["tasks:read:own"] });
    rerender(
      wrap(
        <AppShell title="Tasks">
          <div>Body</div>
        </AppShell>,
      ),
    );
    expect(screen.queryByRole("link", { name: "Memory" })).not.toBeInTheDocument();
  });

  it("keeps RetrievedContextPanel collapsed by default and expands to show provenance & extract action", async () => {
    const api = setupAuth();
    const ctx: TaskContextResponse = {
      task_id: "task-1",
      plan_id: "plan-1",
      degraded: true,
      total: 1,
      items: [
        {
          id: "ret-1",
          task_id: "task-1",
          plan_id: "plan-1",
          source_kind: "memory",
          memory_id: "mem-1",
          document_id: null,
          chunk_id: null,
          retrieval_mode: "hybrid",
          score: 0.0412,
          excerpt: "Always run canary checks first.",
          metadata: {
            title: "Canary policy",
            data_classification: "internal",
            memory_type: "semantic",
          },
          created_at: "2026-12-24T06:00:00Z",
        },
      ],
    };

    render(
      wrap(
        <RetrievedContextPanel
          taskId="task-1"
          taskStatus="completed"
          context={ctx}
          canExtractMemories={true}
        />,
      ),
    );

    const toggle = screen.getByRole("button", {
      name: /Retrieved Context Provenance/i,
    });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(
      screen.queryByText("Always run canary checks first."),
    ).not.toBeInTheDocument();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText(/Retrieval Degraded/i)).toBeInTheDocument();
    expect(
      screen.getByText("Always run canary checks first."),
    ).toBeInTheDocument();
    expect(screen.getByText("Score 0.0412")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Extract Memories" }));
    await waitFor(() =>
      expect(api.extractTaskMemories).toHaveBeenCalledWith(
        "test-token",
        "task-1",
        { mode: "auto" },
      ),
    );
  });

  it("sends explicit memory_enabled preference from GoalLauncher and TaskBuilderForm", async () => {
    const api = setupAuth();
    const { unmount } = render(
      wrap(<GoalLauncher canCreateTask={true} canPlanTask={true} />),
    );

    const goalSwitch = await screen.findByRole("switch", {
      name: "Use Memory and Knowledge Context",
    });
    expect(goalSwitch).toHaveAttribute("aria-checked", "false");
    fireEvent.click(goalSwitch);
    expect(goalSwitch).toHaveAttribute("aria-checked", "true");

    fireEvent.change(screen.getByLabelText("Mission objective"), {
      target: { value: "Plan with explicit memory context" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Create & Plan Mission" }),
    );
    await waitFor(() =>
      expect(api.createTask).toHaveBeenCalledWith(
        "test-token",
        expect.objectContaining({
          execution_preferences: { memory_enabled: true },
        }),
      ),
    );

    unmount();
    api.createTask.mockClear();

    render(wrap(<TaskBuilderForm />));
    const builderSwitch = await screen.findByRole("switch", {
      name: "Use Memory and Knowledge Context",
    });
    expect(builderSwitch).toHaveAttribute("aria-checked", "false");
    fireEvent.change(screen.getByLabelText(/Task Objective/i), {
      target: { value: "Builder task with memory disabled" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: /Create & Plan/i }),
    );
    await waitFor(() =>
      expect(api.createTask).toHaveBeenCalledWith(
        "test-token",
        expect.objectContaining({
          execution_preferences: { memory_enabled: false },
        }),
      ),
    );
  });

  it("distinguishes retrieval mode and query embedding status badges in lexical-only mode", async () => {
    setupAuth({
      apiOverrides: {
        searchMemories: vi.fn().mockResolvedValue({
          query: "canary rollback",
          retrieval_mode: "lexical_only",
          embedding_status: "skipped_policy",
          total: 0,
          hits: [],
        }),
      },
    });
    render(wrap(<MemoryHubView />));

    fireEvent.click(screen.getByRole("tab", { name: "Hybrid Search" }));
    fireEvent.change(screen.getByLabelText(/Semantic & Lexical Query/i), {
      target: { value: "canary rollback" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));

    expect(await screen.findAllByText("Lexical Only")).toHaveLength(1);
    expect(screen.getByText("Embeddings: Policy Skipped")).toBeInTheDocument();
  });
});
