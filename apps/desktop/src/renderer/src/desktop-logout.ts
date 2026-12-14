import type { ApiErrorEnvelope, MessageResponse, TokenPairResponse } from "@atlas/shared-types";
import type { DesktopApiRequest, DesktopApiResponse } from "../../preload/index";

export type DesktopRequestFn = (req: DesktopApiRequest) => Promise<DesktopApiResponse>;

export interface PerformDesktopLogoutParams {
  accessToken: string | null;
  refreshToken: string | null;
  requestFn: DesktopRequestFn;
}

export interface PerformDesktopLogoutResult {
  revoked: boolean;
  refreshedTokens?: {
    accessToken: string;
    refreshToken: string;
  };
  errorMessage?: string;
}

function parseJson<T>(bodyText: string): T | null {
  if (!bodyText) return null;
  try {
    return JSON.parse(bodyText) as T;
  } catch {
    return null;
  }
}

function extractError(res: DesktopApiResponse, fallback: string): string {
  const parsed = parseJson<ApiErrorEnvelope>(res.bodyText);
  if (parsed && "error" in parsed && parsed.error?.message) {
    return parsed.error.message;
  }
  return `${fallback} (HTTP ${res.status})`;
}

export async function performDesktopLogout({
  accessToken,
  refreshToken,
  requestFn,
}: PerformDesktopLogoutParams): Promise<PerformDesktopLogoutResult> {
  if (!accessToken && !refreshToken) {
    return { revoked: true };
  }

  const sendLogout = (token: string) =>
    requestFn({
      method: "POST",
      path: "/auth/desktop/logout",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: "{}",
    });

  if (accessToken) {
    let logoutRes: DesktopApiResponse;
    try {
      logoutRes = await sendLogout(accessToken);
    } catch (err) {
      return {
        revoked: false,
        errorMessage: err instanceof Error ? err.message : "Desktop sign out request failed",
      };
    }

    if (logoutRes.ok) {
      parseJson<MessageResponse>(logoutRes.bodyText);
      return { revoked: true };
    }

    if (logoutRes.status !== 401) {
      return {
        revoked: false,
        errorMessage: extractError(logoutRes, "Sign out failed"),
      };
    }
  }

  if (!refreshToken) {
    return {
      revoked: false,
      errorMessage: "Session expired and no refresh token is available to complete sign out.",
    };
  }

  let refreshRes: DesktopApiResponse;
  try {
    refreshRes = await requestFn({
      method: "POST",
      path: "/auth/desktop/refresh",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ refresh_token: refreshToken }),
    });
  } catch (err) {
    return {
      revoked: false,
      errorMessage:
        err instanceof Error ? err.message : "Session refresh during sign out failed",
    };
  }

  const refreshed = parseJson<TokenPairResponse | ApiErrorEnvelope>(refreshRes.bodyText);
  if (!refreshRes.ok || !refreshed || "error" in refreshed) {
    return {
      revoked: false,
      errorMessage: extractError(refreshRes, "Session refresh during sign out failed"),
    };
  }

  try {
    const retryRes = await sendLogout(refreshed.access_token);
    if (retryRes.ok) {
      return {
        revoked: true,
        refreshedTokens: {
          accessToken: refreshed.access_token,
          refreshToken: refreshed.refresh_token,
        },
      };
    }
    return {
      revoked: false,
      refreshedTokens: {
        accessToken: refreshed.access_token,
        refreshToken: refreshed.refresh_token,
      },
      errorMessage: extractError(retryRes, "Sign out failed after session refresh"),
    };
  } catch (err) {
    return {
      revoked: false,
      refreshedTokens: {
        accessToken: refreshed.access_token,
        refreshToken: refreshed.refresh_token,
      },
      errorMessage: err instanceof Error ? err.message : "Desktop sign out retry failed",
    };
  }
}
