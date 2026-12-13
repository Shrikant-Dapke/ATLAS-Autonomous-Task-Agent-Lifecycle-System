import { describe, expect, it } from "vitest";
import { AtlasApiClient, AtlasApiError } from "../src/lib/api-client";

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
});
