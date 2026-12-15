import { describe, expect, it } from "vitest";
import {
  AtlasApiClient,
  AtlasApiError,
  getDefaultApiBaseUrl,
  readCookie,
} from "../src/lib/api-client";

describe("AtlasApiClient", () => {
  it("fetches health and sends bearer token on authenticated requests", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      calls.push({ url: String(input), init });
      if (String(input).endsWith("/health")) {
        return new Response(
          JSON.stringify({
            status: "ok",
            service: "ATLAS",
            version: "0.1.0",
            environment: "test",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          id: "u1",
          email: "user@example.com",
          email_verified: true,
          email_verified_at: null,
          full_name: "Ada",
          avatar_url: null,
          is_active: true,
          has_password: true,
          created_at: "2026-12-13T00:00:00Z",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const client = new AtlasApiClient("http://localhost:8000/api/v1/", mockFetch);
    const health = await client.health();
    expect(health.status).toBe("ok");

    const me = await client.me("tok-123");
    expect(me.email).toBe("user@example.com");
    expect((calls[1].init?.headers as Record<string, string>).Authorization).toBe("Bearer tok-123");
  });

  it("parses Section 14 standard error envelope into AtlasApiError", async () => {
    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          error: {
            code: "INVALID_CREDENTIALS",
            message: "Invalid email or password.",
            request_id: "req-99",
            details: {},
          },
        }),
        { status: 401, headers: { "Content-Type": "application/json" } },
      );

    const client = new AtlasApiClient("http://localhost:8000/api/v1", mockFetch);
    await expect(client.login({ email: "a@b.com", password: "wrong" })).rejects.toMatchObject({
      name: "AtlasApiError",
      status: 401,
      code: "INVALID_CREDENTIALS",
      requestId: "req-99",
    });

    try {
      await client.login({ email: "a@b.com", password: "wrong" });
    } catch (err) {
      expect(err).toBeInstanceOf(AtlasApiError);
    }
  });

  it("attaches X-CSRF-Token from atlas_csrf_token cookie on cookie refresh and logout", async () => {
    const seenHeaders: Array<Record<string, string>> = [];
    const mockFetch: typeof fetch = async (_input, init) => {
      seenHeaders.push((init?.headers as Record<string, string>) ?? {});
      return new Response(JSON.stringify({ message: "ok" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };

    expect(readCookie("atlas_csrf_token", "foo=1; atlas_csrf_token=csrf%2Bval")).toBe("csrf+val");
    expect(readCookie("missing", "foo=1")).toBeNull();

    const client = new AtlasApiClient(
      "http://localhost:8000/api/v1",
      mockFetch,
      () => "atlas_csrf_token=csrf-secret-xyz",
    );
    await client.refresh();
    await client.logout("access-1");

    expect(seenHeaders[0]["X-CSRF-Token"]).toBe("csrf-secret-xyz");
    expect(seenHeaders[1]["X-CSRF-Token"]).toBe("csrf-secret-xyz");
    expect(seenHeaders[1].Authorization).toBe("Bearer access-1");
  });

  it("preserves component-level /ready details on HTTP 503 and supports unlinkOAuthIdentity", async () => {
    const calls: Array<{ url: string; method?: string; headers?: Record<string, string> }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      calls.push({
        url: String(input),
        method: init?.method,
        headers: init?.headers as Record<string, string>,
      });
      if (String(input).endsWith("/ready")) {
        return new Response(
          JSON.stringify({
            status: "degraded",
            components: {
              database: { status: "ok", detail: null },
              redis: { status: "error", detail: "Connection refused" },
            },
          }),
          { status: 503, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ message: "google identity unlinked." }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };

    const client = new AtlasApiClient("http://localhost:8000/api/v1", mockFetch);
    const ready = await client.ready();
    expect(ready.status).toBe("degraded");
    expect(ready.components.database.status).toBe("ok");
    expect(ready.components.redis.status).toBe("error");

    const unlinked = await client.unlinkOAuthIdentity("access-1", "google");
    expect(unlinked.message).toContain("unlinked");
    expect(calls[1].method).toBe("DELETE");
    expect(calls[1].url).toBe("http://localhost:8000/api/v1/auth/oauth/identities/google");
  });

  it("uses same-origin /api/v1 base by default and handles non-JSON responses safely", async () => {
    expect(getDefaultApiBaseUrl()).toBe("/api/v1");

    const html502Fetch: typeof fetch = async () =>
      new Response("<html><body>Bad Gateway</body></html>", {
        status: 502,
        statusText: "Bad Gateway",
        headers: { "Content-Type": "text/html" },
      });

    const client = new AtlasApiClient(undefined, html502Fetch);
    await expect(client.health()).rejects.toMatchObject({
      name: "AtlasApiError",
      status: 502,
      code: "HTTP_502",
    });
  });

  it("invokes fetch without binding `this` to AtlasApiClient (avoids Window Illegal invocation)", async () => {
    let seenThis: unknown = "unset";
    async function strictWindowFetch(this: unknown): Promise<Response> {
      seenThis = this;
      if (this instanceof AtlasApiClient) {
        throw new TypeError("Illegal invocation");
      }
      return new Response(
        JSON.stringify({ status: "ok", service: "ATLAS", version: "0.1.0", environment: "test" }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }

    const client = new AtlasApiClient("/api/v1", strictWindowFetch as typeof fetch);
    const health = await client.health();
    expect(health.status).toBe("ok");
    expect(seenThis).toBeUndefined();
  });

  it("supports M2 user profile, preferences, CSRF-protected deactivation/deletion, and admin endpoints", async () => {
    const requests: Array<{ url: string; method: string; headers: Record<string, string> }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      requests.push({
        url: String(input),
        method: init?.method ?? "GET",
        headers: (init?.headers as Record<string, string>) ?? {},
      });
      if (String(input).includes("/auth/oauth/google/callback?error=")) {
        return new Response(
          JSON.stringify({
            error: {
              code: "OAUTH_PROVIDER_ERROR",
              message: "Google OAuth sign-in was cancelled or denied.",
              request_id: "req-1",
              details: {},
            },
          }),
          { status: 400, headers: { "Content-Type": "application/json" } },
        );
      }
      if (String(input).includes("/admin/users?")) {
        return new Response(
          JSON.stringify({ items: [], total: 0, limit: 25, offset: 0 }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ message: "ok" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };

    const client = new AtlasApiClient(
      "http://localhost:8000/api/v1",
      mockFetch,
      () => "atlas_csrf_token=csrf-m2",
    );

    await client.updateProfile("tok-1", { full_name: "Grace Hopper", timezone: "UTC" });
    await client.deactivateAccount("tok-1", { password: "StrongPassword1" });
    await client.deleteAccount("tok-1", {
      password: "StrongPassword1",
      confirmation: "DELETE MY ACCOUNT",
      immediate: false,
    });
    await client.adminListUsers("tok-1", { search: "grace", role: "USER" });
    const oauthErrMsg = await client.reportGoogleOAuthError("access_denied");

    expect(requests[0].method).toBe("PATCH");
    expect(requests[0].url).toBe("http://localhost:8000/api/v1/users/me");
    expect(requests[1].headers["X-CSRF-Token"]).toBe("csrf-m2");
    expect(requests[2].headers["X-CSRF-Token"]).toBe("csrf-m2");
    expect(requests[3].url).toContain("/admin/users?search=grace&role=USER");
    expect(oauthErrMsg).toBe("Google OAuth sign-in was cancelled or denied.");
  });
});
