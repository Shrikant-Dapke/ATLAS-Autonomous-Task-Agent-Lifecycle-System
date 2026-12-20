import { describe, expect, it, vi } from "vitest";
import { AtlasApiError } from "../src/lib/api-client";
import {
  createAuthedRequester,
  SESSION_EXPIRED_NOTICE,
} from "../src/lib/authed-request";

describe("createAuthedRequester", () => {
  it("never refreshes when bootstrapping or unauthenticated", async () => {
    const refreshToken = vi.fn(async () => "new-tok");
    const onAuthFailed = vi.fn();

    const bootingRequester = createAuthedRequester({
      getAccessToken: () => "tok-1",
      isBootstrapping: () => true,
      refreshToken,
      onAuthFailed,
    });
    await expect(bootingRequester(async () => "ok")).rejects.toMatchObject({
      code: "AUTH_BOOTSTRAPPING",
      status: 401,
    });

    const anonRequester = createAuthedRequester({
      getAccessToken: () => null,
      isBootstrapping: () => false,
      refreshToken,
      onAuthFailed,
    });
    await expect(anonRequester(async () => "ok")).rejects.toMatchObject({
      code: "AUTHENTICATION_REQUIRED",
      status: 401,
    });

    expect(refreshToken).not.toHaveBeenCalled();
    expect(onAuthFailed).not.toHaveBeenCalled();
  });

  it("coalesces concurrent 401 responses into a single refresh and retries once", async () => {
    let token = "expired-tok";
    const refreshToken = vi.fn(async (failed: string) => {
      expect(failed).toBe("expired-tok");
      await new Promise((r) => setTimeout(r, 20));
      token = "fresh-tok";
      return token;
    });
    const onAuthFailed = vi.fn();

    const authed = createAuthedRequester({
      getAccessToken: () => token,
      isBootstrapping: () => false,
      refreshToken,
      onAuthFailed,
    });

    const call = (name: string) =>
      authed(async (t) => {
        if (t !== "fresh-tok") {
          throw new AtlasApiError(401, "TOKEN_EXPIRED", "Expired");
        }
        return `${name}:ok`;
      });

    const results = await Promise.all([call("a"), call("b"), call("c")]);
    expect(results).toEqual(["a:ok", "b:ok", "c:ok"]);
    expect(refreshToken).toHaveBeenCalledTimes(1);
    expect(onAuthFailed).not.toHaveBeenCalled();
  });

  it("rejects stale refresh returning the failed token and triggers onAuthFailed", async () => {
    const onAuthFailed = vi.fn();
    const authed = createAuthedRequester({
      getAccessToken: () => "stale-tok",
      isBootstrapping: () => false,
      refreshToken: async () => "stale-tok",
      onAuthFailed,
    });

    await expect(
      authed(async () => {
        throw new AtlasApiError(401, "TOKEN_EXPIRED", "Expired");
      }),
    ).rejects.toMatchObject({ code: "SESSION_EXPIRED", status: 401 });
    expect(onAuthFailed).toHaveBeenCalledWith(SESSION_EXPIRED_NOTICE);
  });

  it("calls onAuthFailed when retried request still returns 401", async () => {
    let token = "tok-1";
    const onAuthFailed = vi.fn();
    const authed = createAuthedRequester({
      getAccessToken: () => token,
      isBootstrapping: () => false,
      refreshToken: async () => {
        token = "tok-2";
        return token;
      },
      onAuthFailed,
    });

    const fn = vi.fn(async () => {
      throw new AtlasApiError(401, "SESSION_REVOKED", "Revoked");
    });

    await expect(authed(fn)).rejects.toMatchObject({ code: "SESSION_REVOKED" });
    expect(fn).toHaveBeenCalledTimes(2);
    expect(onAuthFailed).toHaveBeenCalledTimes(1);
  });

  it("rethrows non-401 errors without refreshing or logging out", async () => {
    const refreshToken = vi.fn(async () => "tok-2");
    const onAuthFailed = vi.fn();
    const authed = createAuthedRequester({
      getAccessToken: () => "tok-1",
      isBootstrapping: () => false,
      refreshToken,
      onAuthFailed,
    });

    await expect(
      authed(async () => {
        throw new AtlasApiError(403, "APPROVAL_OWNER_REQUIRED", "Owner only");
      }),
    ).rejects.toMatchObject({ code: "APPROVAL_OWNER_REQUIRED", status: 403 });
    expect(refreshToken).not.toHaveBeenCalled();
    expect(onAuthFailed).not.toHaveBeenCalled();
  });
});
