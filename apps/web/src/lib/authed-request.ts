import { AtlasApiError } from "./api-client";

export interface AuthedRequesterDeps {
  getAccessToken: () => string | null;
  isBootstrapping: () => boolean;
  /**
   * Perform a fresh token refresh (bypassing any mount-time dedupe cache that
   * could still hold `failedToken`) and return the newly issued access token.
   */
  refreshToken: (failedToken: string) => Promise<string>;
  onAuthFailed: (reason?: string) => void;
}

export type AuthedRequestFn = <T>(
  fn: (accessToken: string) => Promise<T>,
) => Promise<T>;

export const SESSION_EXPIRED_NOTICE =
  "Your session has expired. Please sign in again.";

/**
 * Wraps authenticated API calls with single-flight `401` refresh-and-retry.
 *
 * Security & regression guardrails:
 * - Never triggers refresh while bootstrapping or when unauthenticated.
 * - Coalesces concurrent `401` responses into a single refresh call.
 * - Rejects stale tokens equal to the rejected `failedToken`.
 * - Retries each failed request at most once, then invokes `onAuthFailed`.
 */
export function createAuthedRequester(
  deps: AuthedRequesterDeps,
): AuthedRequestFn {
  let inFlightRefresh: { failedToken: string; promise: Promise<string> } | null =
    null;

  const acquireFreshToken = async (failedToken: string): Promise<string> => {
    if (inFlightRefresh) {
      const token = await inFlightRefresh.promise;
      if (token && token !== failedToken) {
        return token;
      }
      // If the in-flight refresh resolved before our token failed or returned the
      // same rejected token, fall through and fail closed rather than looping.
      throw new AtlasApiError(
        401,
        "SESSION_EXPIRED",
        SESSION_EXPIRED_NOTICE,
      );
    }

    const promise = (async () => {
      const nextToken = await deps.refreshToken(failedToken);
      if (!nextToken || nextToken === failedToken) {
        throw new AtlasApiError(
          401,
          "SESSION_EXPIRED",
          SESSION_EXPIRED_NOTICE,
        );
      }
      return nextToken;
    })();

    inFlightRefresh = { failedToken, promise };
    try {
      return await promise;
    } finally {
      if (inFlightRefresh?.promise === promise) {
        inFlightRefresh = null;
      }
    }
  };

  return async function authedRequest<T>(
    fn: (accessToken: string) => Promise<T>,
  ): Promise<T> {
    if (deps.isBootstrapping()) {
      throw new AtlasApiError(
        401,
        "AUTH_BOOTSTRAPPING",
        "Authentication session is still initializing.",
      );
    }

    const initialToken = deps.getAccessToken();
    if (!initialToken) {
      throw new AtlasApiError(
        401,
        "AUTHENTICATION_REQUIRED",
        "You must be signed in to perform this action.",
      );
    }

    try {
      return await fn(initialToken);
    } catch (err) {
      if (!(err instanceof AtlasApiError) || err.status !== 401) {
        throw err;
      }

      // Guard again in case the user signed out or bootstrap started mid-flight.
      if (deps.isBootstrapping() || !deps.getAccessToken()) {
        throw err;
      }

      // Another concurrent call may already have rotated the token while we waited.
      const currentToken = deps.getAccessToken();
      let nextToken: string;
      if (currentToken && currentToken !== initialToken) {
        nextToken = currentToken;
      } else {
        try {
          nextToken = await acquireFreshToken(initialToken);
        } catch (refreshErr) {
          deps.onAuthFailed(SESSION_EXPIRED_NOTICE);
          throw refreshErr;
        }
      }

      try {
        return await fn(nextToken);
      } catch (retryErr) {
        if (retryErr instanceof AtlasApiError && retryErr.status === 401) {
          deps.onAuthFailed(SESSION_EXPIRED_NOTICE);
        }
        throw retryErr;
      }
    }
  };
}
