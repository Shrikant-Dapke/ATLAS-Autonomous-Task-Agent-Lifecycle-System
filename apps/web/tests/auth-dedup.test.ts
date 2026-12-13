import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  dedupeOneShotAction,
  dedupeSilentRefresh,
  getSilentRefreshGeneration,
  resetOneShotActions,
  resetSilentRefreshCache,
  SilentRefreshAbortedError,
} from "../src/lib/auth-dedup";

describe("StrictMode auth deduplication and cache lifecycle", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetSilentRefreshCache();
    resetOneShotActions();
  });

  afterEach(() => {
    resetSilentRefreshCache();
    resetOneShotActions();
    vi.useRealTimers();
  });

  it("coalesces concurrent and rapid StrictMode duplicate refreshes without retaining forever", async () => {
    let calls = 0;
    const refreshFn = vi.fn(async () => {
      calls += 1;
      await Promise.resolve();
      return { access_token: `access-${calls}` };
    });

    // 1) Concurrent StrictMode double-mount invocations share a single network call
    const [r1, r2] = await Promise.all([
      dedupeSilentRefresh(refreshFn, 1500),
      dedupeSilentRefresh(refreshFn, 1500),
    ]);
    expect(refreshFn).toHaveBeenCalledTimes(1);
    expect(r1).toEqual({ access_token: "access-1" });
    expect(r2).toEqual({ access_token: "access-1" });

    // 2) Sequential StrictMode unmount/remount within TTL window hits bounded cache
    await vi.advanceTimersByTimeAsync(200);
    const r3 = await dedupeSilentRefresh(refreshFn, 1500);
    expect(refreshFn).toHaveBeenCalledTimes(1);
    expect(r3).toEqual({ access_token: "access-1" });

    // 3) After TTL expiry, a subsequent legitimate refresh triggers a fresh backend rotation
    await vi.advanceTimersByTimeAsync(1500);
    const r4 = await dedupeSilentRefresh(refreshFn, 1500);
    expect(refreshFn).toHaveBeenCalledTimes(2);
    expect(r4).toEqual({ access_token: "access-2" });
  });

  it("clears failed silent refresh immediately so retries can succeed", async () => {
    let attempt = 0;
    const flakyRefresh = vi.fn(async () => {
      attempt += 1;
      if (attempt === 1) {
        throw new Error("Transient 503");
      }
      return { access_token: "recovered-access" };
    });

    await expect(dedupeSilentRefresh(flakyRefresh, 1500)).rejects.toThrow("Transient 503");
    const retried = await dedupeSilentRefresh(flakyRefresh, 1500);
    expect(flakyRefresh).toHaveBeenCalledTimes(2);
    expect(retried).toEqual({ access_token: "recovered-access" });
  });

  it("aborts in-flight silent refresh if user logs out or signs in mid-flight", async () => {
    let resolveInFlight!: (value: { access_token: string }) => void;
    const slowRefresh = vi.fn(
      () =>
        new Promise<{ access_token: string }>((resolve) => {
          resolveInFlight = resolve;
        }),
    );

    const genBefore = getSilentRefreshGeneration();
    const pending = dedupeSilentRefresh(slowRefresh, 1500);

    // User clicks Sign Out while refresh is still in flight
    resetSilentRefreshCache();
    expect(getSilentRefreshGeneration()).toBe(genBefore + 1);

    resolveInFlight({ access_token: "stale-token-must-not-stick" });
    await expect(pending).rejects.toBeInstanceOf(SilentRefreshAbortedError);

    // Ensure stale result was NOT cached for future refreshes
    const nextFn = vi.fn(async () => ({ access_token: "fresh-token" }));
    const nextRes = await dedupeSilentRefresh(nextFn, 1500);
    expect(nextFn).toHaveBeenCalledTimes(1);
    expect(nextRes).toEqual({ access_token: "fresh-token" });
  });

  it("deduplicates concurrent OAuth callbacks, allows retry on failure, and isolates keys", async () => {
    let failFirst = true;
    const oauthCall = vi.fn(async (label: string) => {
      await Promise.resolve();
      if (failFirst) {
        failFirst = false;
        throw new Error("OAUTH_EXCHANGE_FAILED");
      }
      return { access_token: `oauth-${label}` };
    });

    // Two concurrent callbacks for the same (code, state) fail together using one request
    const [f1, f2] = await Promise.allSettled([
      dedupeOneShotAction("oauth:google:c1:s1", () => oauthCall("first"), 5000),
      dedupeOneShotAction("oauth:google:c1:s1", () => oauthCall("first"), 5000),
    ]);
    expect(oauthCall).toHaveBeenCalledTimes(1);
    expect(f1.status).toBe("rejected");
    expect(f2.status).toBe("rejected");

    // Retrying with new (code, state) after failure succeeds cleanly
    const [ok1, ok2] = await Promise.all([
      dedupeOneShotAction("oauth:google:c2:s2", () => oauthCall("second"), 5000),
      dedupeOneShotAction("oauth:google:c2:s2", () => oauthCall("second"), 5000),
    ]);
    expect(oauthCall).toHaveBeenCalledTimes(2);
    expect(ok1).toEqual({ access_token: "oauth-second" });
    expect(ok2).toEqual({ access_token: "oauth-second" });

    // After TTL expiry, one-shot entry is evicted rather than retained forever
    await vi.advanceTimersByTimeAsync(5001);
    const ok3 = await dedupeOneShotAction("oauth:google:c2:s2", () => oauthCall("third"), 5000);
    expect(oauthCall).toHaveBeenCalledTimes(3);
    expect(ok3).toEqual({ access_token: "oauth-third" });
  });
});
