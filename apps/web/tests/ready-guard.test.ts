import { describe, expect, it } from "vitest";
import { isValidReadyResponse } from "../src/lib/ready-guard";

describe("isValidReadyResponse", () => {
  it("accepts complete 200 and degraded 503 readiness payloads", () => {
    expect(
      isValidReadyResponse({
        status: "ok",
        components: {
          database: { status: "ok" },
          redis: { status: "ok" },
        },
      }),
    ).toBe(true);

    expect(
      isValidReadyResponse({
        status: "degraded",
        components: {
          database: { status: "ok" },
          redis: { status: "error", detail: "connection refused" },
        },
      }),
    ).toBe(true);
  });

  it("rejects partial, malformed, or null 503 payloads safely", () => {
    expect(isValidReadyResponse(null)).toBe(false);
    expect(isValidReadyResponse({})).toBe(false);
    expect(isValidReadyResponse({ detail: "Service Unavailable" })).toBe(false);
    expect(isValidReadyResponse({ status: "degraded", components: {} })).toBe(false);
    expect(
      isValidReadyResponse({
        status: "degraded",
        components: { database: { status: "ok" } },
      }),
    ).toBe(false);
    expect(
      isValidReadyResponse({
        status: 503,
        components: {
          database: { status: "ok" },
          redis: { status: "ok" },
        },
      }),
    ).toBe(false);
  });
});
