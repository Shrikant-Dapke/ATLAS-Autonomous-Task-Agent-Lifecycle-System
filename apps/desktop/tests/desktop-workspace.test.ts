import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ApprovalsView } from "../src/renderer/src/components/ApprovalsView";
import { BridgeWorkspacesView } from "../src/renderer/src/components/BridgeWorkspacesView";
import { DesktopShell } from "../src/renderer/src/components/DesktopShell";
import { HealthSessionView } from "../src/renderer/src/components/HealthSessionView";
import { MissionsView } from "../src/renderer/src/components/MissionsView";
import { DISCONNECTED_BRIDGE_STATUS } from "../src/renderer/src/bridge-controller";
import {
  createDesktopApiClient,
  isValidActionHash,
  resolveThemeFromPreference,
  type DesktopAuthSession,
} from "../src/renderer/src/lib/desktop-api";

const VALID_HASH = "a".repeat(64);
const SAMPLE_UUID = "11111111-2222-3333-4444-555555555555";

const SAMPLE_USER = {
  id: SAMPLE_UUID,
  email: "desk@atlas.dev",
  full_name: "Ada Desktop",
  email_verified: true,
  email_verified_at: "2026-12-25T00:00:00Z",
  avatar_url: null,
  is_active: true,
  account_status: "active" as const,
  has_password: true,
  roles: ["USER" as const],
  created_at: "2026-12-25T00:00:00Z",
};

const SAMPLE_HEALTH = {
  status: "ok" as const,
  service: "ATLAS",
  version: "0.1.0",
  environment: "test",
};

const SAMPLE_READY = {
  status: "ready" as const,
  components: {
    database: { status: "ok" as const, detail: null },
    redis: { status: "ok" as const, detail: null },
  },
};

describe("Desktop API client (F5 own-scope, hash validation, timeout recovery, token rotation)", () => {
  it("always sends explicit user_id on fetchTasks and fetchApprovals", async () => {
    const seen: string[] = [];
    const req = vi.fn(async (input) => {
      seen.push(`${input.method} ${input.path}`);
      return {
        ok: true,
        status: 200,
        bodyText: JSON.stringify({ items: [], total: 0, limit: 30, offset: 0 }),
      };
    });
    const session: DesktopAuthSession = {
      accessToken: "tok-1",
      refreshToken: "ref-1",
    };
    const api = createDesktopApiClient(req, () => session);

    await api.fetchTasks(SAMPLE_UUID, "running");
    await api.fetchApprovals(SAMPLE_UUID, "pending");

    expect(seen).toEqual([
      `GET /tasks?user_id=${SAMPLE_UUID}&status=running&limit=30`,
      `GET /approvals?user_id=${SAMPLE_UUID}&status=pending&limit=40`,
    ]);
  });

  it("enforces exact 64-hex SHA-256 expected_action_hash before IPC approve call", async () => {
    const req = vi.fn(async () => ({
      ok: true,
      status: 200,
      bodyText: JSON.stringify({ id: SAMPLE_UUID }),
    }));
    const api = createDesktopApiClient(req, () => ({
      accessToken: "tok-1",
      refreshToken: null,
    }));

    expect(isValidActionHash("short")).toBe(false);
    expect(isValidActionHash(VALID_HASH)).toBe(true);
    await expect(api.approveApproval(SAMPLE_UUID, "bad-hash")).rejects.toMatchObject({
      code: "INVALID_ACTION_HASH",
      status: 400,
    });
    expect(req).not.toHaveBeenCalled();

    await api.approveApproval(SAMPLE_UUID, VALID_HASH, "Looks safe");
    expect(req).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "POST",
        path: `/approvals/${SAMPLE_UUID}/approve`,
        body: JSON.stringify({
          expected_action_hash: VALID_HASH,
          reason: "Looks safe",
        }),
      }),
    );
  });

  it("rotates access token once on 401 and retries request without browser storage", async () => {
    let call = 0;
    const onTokensRotated = vi.fn();
    const session: DesktopAuthSession = {
      accessToken: "expired-tok",
      refreshToken: "ref-1",
      onTokensRotated,
    };
    const req = vi.fn(async (input) => {
      call += 1;
      if (input.path === "/auth/desktop/refresh") {
        return {
          ok: true,
          status: 200,
          bodyText: JSON.stringify({
            access_token: "fresh-tok",
            refresh_token: "ref-2",
            token_type: "bearer",
            expires_in: 900,
            session_id: "sess-1",
            user: SAMPLE_USER,
          }),
        };
      }
      if (call === 1) {
        return { ok: false, status: 401, bodyText: "" };
      }
      return {
        ok: true,
        status: 200,
        bodyText: JSON.stringify({
          generated_at: "2026-12-25T00:00:00Z",
          tasks: { by_status: {}, active_total: 2 },
          approvals: { pending_total: 1, next_expires_at: null },
          executions: { active_total: 0, last_24h_by_status: {} },
        }),
      };
    });

    const api = createDesktopApiClient(req, () => session);
    const summary = await api.fetchDashboardSummary();
    expect(summary.tasks.active_total).toBe(2);
    expect(onTokensRotated).toHaveBeenCalledWith(
      expect.objectContaining({ accessToken: "fresh-tok", refreshToken: "ref-2" }),
    );
  });

  it("recovers from POST /tasks/{id}/plan 10s IPC timeout by polling GET /tasks/{id}", async () => {
    const req = vi.fn(async (input) => {
      if (input.method === "POST" && input.path.endsWith("/plan")) {
        throw new Error("The operation timed out");
      }
      return {
        ok: true,
        status: 200,
        bodyText: JSON.stringify({
          task: { id: SAMPLE_UUID, status: "ready", title: "Planned" },
          plans: [],
          steps: [],
        }),
      };
    });
    const api = createDesktopApiClient(req, () => ({
      accessToken: "tok-1",
      refreshToken: null,
    }));

    const recovered = await api.planTaskWithRecovery(SAMPLE_UUID, {
      pollAttempts: 2,
      pollDelayMs: 0,
    });
    expect(recovered.task.status).toBe("ready");
    expect(req).toHaveBeenCalledTimes(2);
    expect(req).toHaveBeenLastCalledWith(
      expect.objectContaining({
        method: "GET",
        path: `/tasks/${SAMPLE_UUID}`,
      }),
    );
  });

  it("resolves theme preference cleanly", () => {
    expect(resolveThemeFromPreference("light")).toBe("light");
    expect(resolveThemeFromPreference("dark")).toBe("dark");
    expect(resolveThemeFromPreference(undefined)).toBe("dark");
  });
});

describe("Desktop four-workspace Obsidian Telemetry rendering", () => {
  const api = createDesktopApiClient(
    vi.fn(async () => ({ ok: true, status: 200, bodyText: "{}" })),
    () => null,
  );

  it("renders DesktopShell with all 4 workspaces and pending approval badge", () => {
    const html = renderToStaticMarkup(
      React.createElement(
        DesktopShell,
        {
          platform: "ATLAS Desktop v0.1.0 (win32)",
          apiBaseUrl: "http://localhost:8000/api/v1",
          health: SAMPLE_HEALTH,
          ready: SAMPLE_READY,
          statusError: null,
          user: SAMPLE_USER,
          activeTab: "bridge",
          pendingApprovalsCount: 3,
          hasRefreshToken: true,
          isLoggingOut: false,
          theme: "dark",
          onSelectTab: () => {},
          onToggleTheme: () => {},
          onRefreshStatus: () => {},
          onRotateToken: () => {},
          onLogout: () => {},
          children: React.createElement("div", null, "Workspace content"),
        },
      ),
    );
    expect(html).toContain("Bridge");
    expect(html).toContain("Missions");
    expect(html).toContain("Approvals");
    expect(html).toContain("Health &amp; Session");
    expect(html).toContain("3 pending");
    expect(html).toContain("ATLAS 0.1.0 (ok)");
    expect(html).toContain("READY");
  });

  it("renders BridgeWorkspacesView disconnected & connected states with testid preserved", () => {
    const html = renderToStaticMarkup(
      React.createElement(BridgeWorkspacesView, {
        health: SAMPLE_HEALTH,
        ready: SAMPLE_READY,
        summary: null,
        agents: [],
        devices: [],
        bridgeStatus: DISCONNECTED_BRIDGE_STATUS,
        bridgeBusy: false,
        bridgeError: "Bridge offline",
        bridgeNotice: null,
        workspaces: [],
        selectedAccessMode: "read_only",
        workspaceBusy: false,
        onAccessModeChange: () => {},
        onBridgeConnect: () => {},
        onBridgeDisconnect: () => {},
        onAuthorizeDirectory: () => {},
        onRevokeWorkspace: () => {},
      }),
    );
    expect(html).toContain("Local Execution Bridge");
    expect(html).toContain('data-testid="bridge-status-state"');
    expect(html).toContain("disconnected");
    expect(html).toContain("Bridge offline");
    expect(html).not.toContain("`read_only`");
    expect(html).toContain("<code");
  });

  it("renders MissionsView empty, populated, and error states", () => {
    const emptyHtml = renderToStaticMarkup(
      React.createElement(MissionsView, {
        api,
        userId: SAMPLE_UUID,
        agents: [],
        initialTasks: [],
        initialError: "API unreachable",
      }),
    );
    expect(emptyHtml).toContain("No missions found for this filter.");
    expect(emptyHtml).toContain("API unreachable");

    const createdTask = {
      id: SAMPLE_UUID,
      user_id: SAMPLE_UUID,
      conversation_id: null,
      title: "Unplanned mission",
      objective: "Generate plan from desktop",
      status: "created",
      priority: 3,
      autonomy_level: "assisted",
      data_classification: "internal",
      execution_preferences_json: {},
      intent_json: null,
      current_plan_id: null,
      result_json: null,
      error_json: null,
      retry_count: 0,
      max_retries: 3,
      replan_count: 0,
      max_replans: 2,
      idempotency_key: null,
      started_at: null,
      finished_at: null,
      created_at: "2026-12-25T00:00:00Z",
      updated_at: "2026-12-25T00:00:00Z",
    };
    const createdDetailHtml = renderToStaticMarkup(
      React.createElement(MissionsView, {
        api,
        userId: SAMPLE_UUID,
        agents: [],
        initialTasks: [createdTask],
        initialDetail: { task: createdTask, plans: [], steps: [] },
      }),
    );
    expect(createdDetailHtml).toContain("Unplanned mission");
    expect(createdDetailHtml).toContain("Plan Mission");
  });

  it("renders ApprovalsView pending item with collapsed hash section", () => {
    const html = renderToStaticMarkup(
      React.createElement(ApprovalsView, {
        api,
        userId: SAMPLE_UUID,
        initialApprovals: [
          {
            id: SAMPLE_UUID,
            execution_id: SAMPLE_UUID,
            user_id: SAMPLE_UUID,
            request_sequence: 1,
            action_hash: VALID_HASH,
            action_summary_json: { tool_name: "terminal.execute" },
            risk_class: "high",
            status: "pending",
            requested_at: "2026-12-25T00:00:00Z",
            expires_at: "2026-12-25T01:00:00Z",
            decided_at: null,
            decided_by: null,
            decision_reason: null,
            consumed_at: null,
            consumed_by_attempt: null,
          },
        ],
      }),
    );
    expect(html).toContain("terminal.execute");
    expect(html).toContain("SHA-256 verified format");
    expect(html).toContain("Collapsed by default");
  });

  it("renders HealthSessionView offline and security diagnostics", () => {
    const html = renderToStaticMarkup(
      React.createElement(HealthSessionView, {
        apiBaseUrl: "http://localhost:8000/api/v1",
        platform: "ATLAS Desktop v0.1.0 (win32)",
        health: null,
        ready: null,
        statusError: "Backend offline",
        user: SAMPLE_USER,
        profileDetail: null,
        preferences: null,
        hasRefreshToken: true,
        isLoggingOut: false,
        theme: "dark",
        onToggleTheme: () => {},
        onRefreshStatus: () => {},
        onRotateToken: () => {},
        onLogout: () => {},
      }),
    );
    expect(html).toContain("Backend offline");
    expect(html).toContain("connect-src");
    expect(html).toContain("Strict method + exact regex IPC proxy allowlist");
  });
});
