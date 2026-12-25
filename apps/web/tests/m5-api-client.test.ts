import { describe, expect, it } from "vitest";
import { AtlasApiClient, AtlasApiError } from "../src/lib/api-client";

const VALID_HASH = "a".repeat(64);

describe("AtlasApiClient M3-M5 methods", () => {
  it("always sends explicit user_id on listApprovals, listExecutions, and listTasks (F5)", async () => {
    const calls: Array<{ url: string; method: string; body: string | null }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      calls.push({
        url: String(input),
        method: init?.method ?? "GET",
        body: init?.body ? String(init.body) : null,
      });
      return new Response(JSON.stringify({ items: [], total: 0, limit: 20, offset: 0 }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };

    const client = new AtlasApiClient("http://api.local/api/v1", mockFetch);
    await client.listApprovals("tok", { user_id: "user-1", status: "pending", limit: 10 });
    await client.listExecutions("tok", {
      user_id: "user-1",
      task_id: "task-9",
      tool_name: "python.execute",
    });
    await client.listTasks("tok", { user_id: "user-1", status: "running" });

    expect(calls[0].url).toBe(
      "http://api.local/api/v1/approvals?user_id=user-1&status=pending&limit=10",
    );
    expect(calls[1].url).toBe(
      "http://api.local/api/v1/executions?user_id=user-1&task_id=task-9&tool_name=python.execute",
    );
    expect(calls[2].url).toBe(
      "http://api.local/api/v1/tasks?user_id=user-1&status=running",
    );
  });

  it("enforces non-empty 64-char SHA-256 expected_action_hash on approveAction (T3)", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const mockFetch: typeof fetch = async (_input, init) => {
      if (init?.body) bodies.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify({ id: "ap-1" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };

    const client = new AtlasApiClient("http://api.local/api/v1", mockFetch);
    await expect(
      client.approveAction("tok", "ap-1", { expected_action_hash: "short" }),
    ).rejects.toMatchObject({
      code: "INVALID_ACTION_HASH",
      status: 400,
    });
    expect(bodies).toHaveLength(0);

    await client.approveAction("tok", "ap-1", {
      expected_action_hash: VALID_HASH,
      reason: "Reviewed",
    });
    expect(bodies[0]).toEqual({
      expected_action_hash: VALID_HASH,
      reason: "Reviewed",
    });
  });

  it("calls dashboard summary, realtime tickets, and task lifecycle endpoints correctly", async () => {
    const seen: Array<{ url: string; method: string }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      seen.push({ url: String(input), method: init?.method ?? "GET" });
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };

    const client = new AtlasApiClient("http://api.local/api/v1", mockFetch);
    await client.getDashboardSummary("tok");
    await client.issueRealtimeTicket("tok", { task_id: "t-1" });
    await client.planTask("tok", "t-1", { replan: true });
    await client.executeTask("tok", "t-1");
    await client.retryTask("tok", "t-1", { replan: false });
    await client.listTaskEvents("tok", "t-1", { after_sequence: 4, limit: 50 });

    expect(seen).toEqual([
      { url: "http://api.local/api/v1/dashboard/summary", method: "GET" },
      { url: "http://api.local/api/v1/realtime/tickets", method: "POST" },
      { url: "http://api.local/api/v1/tasks/t-1/plan", method: "POST" },
      { url: "http://api.local/api/v1/tasks/t-1/execute", method: "POST" },
      { url: "http://api.local/api/v1/tasks/t-1/retry", method: "POST" },
      {
        url: "http://api.local/api/v1/tasks/t-1/events?after_sequence=4&limit=50",
        method: "GET",
      },
    ]);
  });

  it("downloads artifacts via binary Blob and sanitizes untrusted filenames", async () => {
    const mockFetch: typeof fetch = async (input) => {
      if (String(input).endsWith("/bad")) {
        return new Response(
          JSON.stringify({
            error: {
              code: "RESOURCE_ACCESS_DENIED",
              message: "Owner only",
              request_id: "req-7",
              details: {},
            },
          }),
          { status: 403, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("hello-artifact", {
        status: 200,
        headers: {
          "Content-Type": "text/plain",
          "Content-Disposition": 'attachment; filename="../../evil:name?.txt"',
        },
      });
    };

    const client = new AtlasApiClient("http://api.local/api/v1", mockFetch);
    const result = await client.downloadExecutionArtifact("tok", "ex-1", "art-1");
    expect(result.filename).toBe("evil_name_.txt");
    expect(result.mediaType).toBe("text/plain");
    expect(await result.blob.text()).toBe("hello-artifact");

    await expect(
      client.downloadExecutionArtifact("tok", "ex-1", "bad"),
    ).rejects.toBeInstanceOf(AtlasApiError);
  });

  it("calls Wave 5b capabilities endpoints with encoding, CSRF headers, and error propagation", async () => {
    const calls: Array<{
      url: string;
      method: string;
      body: string | null;
      csrf: string | null;
    }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const headers = new Headers(init?.headers);
      calls.push({
        url: String(input),
        method: init?.method ?? "GET",
        body: init?.body ? String(init.body) : null,
        csrf: headers.get("X-CSRF-Token"),
      });
      if (String(input).endsWith("/missing-tool")) {
        return new Response(
          JSON.stringify({
            error: {
              code: "TOOL_NOT_FOUND",
              message: "Not found",
              request_id: "req-404",
              details: {},
            },
          }),
          { status: 404, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };

    const client = new AtlasApiClient(
      "http://api.local/api/v1",
      mockFetch,
      () => "atlas_csrf_token=csrf-xyz",
    );

    await client.getToolDefinition("tok", "python.execute", "1.0.0");
    await client.updateToolEnabled("tok", "python.execute", "1.0.0", {
      is_enabled: false,
    });
    await client.revokeDevice("tok", "dev-123");
    await client.deactivateWorkspace("tok", "ws-456");

    expect(calls).toEqual([
      {
        url: "http://api.local/api/v1/tools/python.execute?version=1.0.0",
        method: "GET",
        body: null,
        csrf: null,
      },
      {
        url: "http://api.local/api/v1/tools/python.execute/1.0.0",
        method: "PATCH",
        body: JSON.stringify({ is_enabled: false }),
        csrf: "csrf-xyz",
      },
      {
        url: "http://api.local/api/v1/devices/dev-123/revoke",
        method: "POST",
        body: JSON.stringify({}),
        csrf: "csrf-xyz",
      },
      {
        url: "http://api.local/api/v1/workspaces/ws-456",
        method: "DELETE",
        body: null,
        csrf: "csrf-xyz",
      },
    ]);

    await expect(
      client.getToolDefinition("tok", "missing-tool"),
    ).rejects.toMatchObject({
      code: "TOOL_NOT_FOUND",
      status: 404,
    });
  });
});
