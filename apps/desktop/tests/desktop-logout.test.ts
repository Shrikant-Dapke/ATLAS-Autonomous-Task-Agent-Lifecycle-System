import { describe, expect, it, vi } from "vitest";
import { performDesktopLogout } from "../src/renderer/src/desktop-logout";

describe("performDesktopLogout", () => {
  it("succeeds directly on 200 logout without calling refresh", async () => {
    const requestFn = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: {},
      bodyText: JSON.stringify({ message: "Signed out successfully." }),
    });

    const res = await performDesktopLogout({
      accessToken: "valid-access",
      refreshToken: "refresh-1",
      requestFn,
    });

    expect(res).toEqual({ revoked: true });
    expect(requestFn).toHaveBeenCalledTimes(1);
    expect(requestFn.mock.calls[0]?.[0]?.path).toBe("/auth/desktop/logout");
  });

  it("refreshes once on 401 expired access token and retries logout", async () => {
    const requestFn = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 401,
        headers: {},
        bodyText: JSON.stringify({
          error: { code: "INVALID_TOKEN", message: "Access token expired", request_id: "r1" },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: {},
        bodyText: JSON.stringify({
          access_token: "fresh-access",
          refresh_token: "fresh-refresh",
          expires_in: 900,
          session_id: "s1",
          user: { id: "u1" },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: {},
        bodyText: JSON.stringify({ message: "Signed out successfully." }),
      });

    const res = await performDesktopLogout({
      accessToken: "expired-access",
      refreshToken: "refresh-1",
      requestFn,
    });

    expect(res).toEqual({
      revoked: true,
      refreshedTokens: { accessToken: "fresh-access", refreshToken: "fresh-refresh" },
    });
    expect(requestFn.mock.calls.map((c) => c[0]?.path)).toEqual([
      "/auth/desktop/logout",
      "/auth/desktop/refresh",
      "/auth/desktop/logout",
    ]);
    expect(requestFn.mock.calls[2]?.[0]?.headers?.authorization).toBe("Bearer fresh-access");
  });

  it("reports failure accurately when refresh after 401 fails", async () => {
    const requestFn = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 401,
        headers: {},
        bodyText: JSON.stringify({
          error: { code: "INVALID_TOKEN", message: "Expired", request_id: "r1" },
        }),
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 401,
        headers: {},
        bodyText: JSON.stringify({
          error: { code: "INVALID_REFRESH_TOKEN", message: "Refresh revoked", request_id: "r2" },
        }),
      });

    const res = await performDesktopLogout({
      accessToken: "expired-access",
      refreshToken: "revoked-refresh",
      requestFn,
    });

    expect(res).toEqual({
      revoked: false,
      errorMessage: "Refresh revoked",
    });
    expect(requestFn).toHaveBeenCalledTimes(2);
  });

  it("does not call refresh and reports failure on non-401 server error", async () => {
    const requestFn = vi.fn().mockResolvedValueOnce({
      ok: false,
      status: 500,
      headers: {},
      bodyText: JSON.stringify({
        error: { code: "INTERNAL_ERROR", message: "Database unavailable", request_id: "r3" },
      }),
    });

    const res = await performDesktopLogout({
      accessToken: "valid-access",
      refreshToken: "refresh-1",
      requestFn,
    });

    expect(res).toEqual({
      revoked: false,
      errorMessage: "Database unavailable",
    });
    expect(requestFn).toHaveBeenCalledTimes(1);
  });
});
