"use client";

import {
  createContext,
  ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  LoginRequest,
  OAuthIdentityInfo,
  RegisterRequest,
  SessionInfo,
  UserProfile,
  UserProfileDetail,
  WebAuthResponse,
} from "@atlas/shared-types";
import { AtlasApiClient, AtlasApiError } from "@/lib/api-client";
import {
  dedupeSilentRefresh,
  getSilentRefreshGeneration,
  resetSilentRefreshCache,
  SilentRefreshAbortedError,
} from "@/lib/auth-dedup";
import {
  AuthedRequestFn,
  createAuthedRequester,
  SESSION_EXPIRED_NOTICE,
} from "@/lib/authed-request";
import {
  clearOAuthNextPath,
  persistOAuthNextPath,
} from "@/lib/post-auth-redirect";

interface AuthContextValue {
  api: AtlasApiClient;
  accessToken: string | null;
  user: UserProfile | null;
  profile: UserProfileDetail | null;
  sessions: SessionInfo[];
  identities: OAuthIdentityInfo[];
  isBootstrapping: boolean;
  isLoggingOut: boolean;
  authNotice: string | null;
  setAuthNotice: (msg: string | null) => void;
  refreshUserData: (tokenOverride?: string | null) => Promise<void>;
  refreshAccessToken: (failedToken?: string) => Promise<string>;
  authedRequest: AuthedRequestFn;
  applyAuthResponse: (pair: WebAuthResponse) => Promise<void>;
  login: (payload: LoginRequest) => Promise<WebAuthResponse>;
  register: (payload: RegisterRequest) => Promise<WebAuthResponse>;
  logout: (allDevices?: boolean) => Promise<string | null>;
  clearAuthState: () => void;
  startGoogleOAuth: (nextPath?: string | null) => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const api = useMemo(() => new AtlasApiClient(), []);

  // Access token lives strictly in React state (in-memory only); refresh_token stays in HttpOnly cookie.
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const accessTokenRef = useRef<string | null>(null);
  accessTokenRef.current = accessToken;
  const [user, setUser] = useState<UserProfile | null>(null);
  const [profile, setProfile] = useState<UserProfileDetail | null>(null);
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [identities, setIdentities] = useState<OAuthIdentityInfo[]>([]);
  const [isBootstrapping, setIsBootstrapping] = useState(true);
  const isBootstrappingRef = useRef(true);
  isBootstrappingRef.current = isBootstrapping;
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [authNotice, setAuthNotice] = useState<string | null>(null);

  const clearAuthState = useCallback(() => {
    resetSilentRefreshCache();
    accessTokenRef.current = null;
    setAccessToken(null);
    setUser(null);
    setProfile(null);
    setSessions([]);
    setIdentities([]);
  }, []);

  const refreshUserData = useCallback(
    async (tokenOverride?: string | null) => {
      const token = tokenOverride ?? accessTokenRef.current;
      if (!token) return;
      const [detail, sess, oauth] = await Promise.all([
        api.getProfile(token),
        api.listSessions(token),
        api.listOAuthIdentities(token),
      ]);
      setProfile(detail);
      setUser({
        id: detail.id,
        email: detail.email,
        email_verified: detail.email_verified,
        email_verified_at: detail.email_verified_at,
        full_name: detail.full_name,
        avatar_url: detail.avatar_url,
        is_active: detail.is_active,
        account_status: detail.account_status,
        has_password: detail.has_password,
        roles: detail.roles,
        created_at: detail.created_at,
      });
      setSessions(sess);
      setIdentities(oauth);
    },
    [api],
  );

  const applyAuthResponse = useCallback(
    async (pair: WebAuthResponse) => {
      accessTokenRef.current = pair.access_token;
      setAccessToken(pair.access_token);
      setUser(pair.user);
      await refreshUserData(pair.access_token);
    },
    [refreshUserData],
  );

  useEffect(() => {
    let cancelled = false;
    const mountGen = getSilentRefreshGeneration();

    void dedupeSilentRefresh(() => api.refresh())
      .then(async (pair) => {
        if (cancelled || mountGen !== getSilentRefreshGeneration()) {
          return;
        }
        accessTokenRef.current = pair.access_token;
        setAccessToken(pair.access_token);
        setUser(pair.user);
        await refreshUserData(pair.access_token);
      })
      .catch((err: unknown) => {
        if (cancelled || err instanceof SilentRefreshAbortedError) {
          return;
        }
        if (mountGen === getSilentRefreshGeneration()) {
          accessTokenRef.current = null;
          setAccessToken(null);
          setUser(null);
          setProfile(null);
          setSessions([]);
          setIdentities([]);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setIsBootstrapping(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [api, refreshUserData]);

  const login = useCallback(
    async (payload: LoginRequest) => {
      resetSilentRefreshCache();
      const pair = await api.login(payload);
      await applyAuthResponse(pair);
      return pair;
    },
    [api, applyAuthResponse],
  );

  const register = useCallback(
    async (payload: RegisterRequest) => {
      resetSilentRefreshCache();
      const pair = await api.register(payload);
      await applyAuthResponse(pair);
      return pair;
    },
    [api, applyAuthResponse],
  );

  const logout = useCallback(
    async (allDevices = false): Promise<string | null> => {
      if (!accessToken || isLoggingOut) return null;
      setIsLoggingOut(true);
      resetSilentRefreshCache();
      let signoutError: string | null = null;
      try {
        if (allDevices) {
          await api.logoutAll(accessToken);
        } else {
          await api.logout(accessToken);
        }
      } catch (err) {
        if (err instanceof AtlasApiError && err.status === 401) {
          try {
            const refreshed = await api.refresh();
            if (allDevices) {
              await api.logoutAll(refreshed.access_token);
            } else {
              await api.logout(refreshed.access_token);
            }
          } catch (retryErr) {
            signoutError =
              retryErr instanceof Error ? retryErr.message : "Sign out request failed";
          }
        } else {
          signoutError = err instanceof Error ? err.message : "Sign out request failed";
        }
      } finally {
        clearOAuthNextPath();
        setIsLoggingOut(false);
        accessTokenRef.current = null;
        setAccessToken(null);
        setUser(null);
        setProfile(null);
        setSessions([]);
        setIdentities([]);
        if (!signoutError) {
          setAuthNotice(allDevices ? "Signed out of all devices." : "Signed out.");
        }
      }
      return signoutError;
    },
    [accessToken, api, isLoggingOut],
  );

  const startGoogleOAuth = useCallback(
    async (nextPath?: string | null) => {
      persistOAuthNextPath(nextPath);
      try {
        const res = await api.startGoogleOAuth(accessToken);
        window.location.href = res.authorization_url;
      } catch (err) {
        clearOAuthNextPath();
        throw err;
      }
    },
    [accessToken, api],
  );

  const refreshAccessToken = useCallback(
    async (failedToken?: string): Promise<string> => {
      // Bypass the 1500ms mount-time dedupe cache on explicit/401 refreshes so a
      // rejected access token can never be replayed back to the caller.
      resetSilentRefreshCache();
      const callGen = getSilentRefreshGeneration();
      const pair = await api.refresh();
      if (callGen !== getSilentRefreshGeneration()) {
        throw new SilentRefreshAbortedError();
      }
      if (failedToken && pair.access_token === failedToken) {
        throw new AtlasApiError(401, "SESSION_EXPIRED", SESSION_EXPIRED_NOTICE);
      }
      accessTokenRef.current = pair.access_token;
      setAccessToken(pair.access_token);
      setUser(pair.user);
      return pair.access_token;
    },
    [api],
  );

  const authedRequest = useMemo<AuthedRequestFn>(
    () =>
      createAuthedRequester({
        getAccessToken: () => accessTokenRef.current,
        isBootstrapping: () => isBootstrappingRef.current,
        refreshToken: (failedToken) => refreshAccessToken(failedToken),
        onAuthFailed: (reason) => {
          clearAuthState();
          setAuthNotice(reason ?? SESSION_EXPIRED_NOTICE);
        },
      }),
    [clearAuthState, refreshAccessToken],
  );

  const value = useMemo<AuthContextValue>(
    () => ({
      api,
      accessToken,
      user,
      profile,
      sessions,
      identities,
      isBootstrapping,
      isLoggingOut,
      authNotice,
      setAuthNotice,
      refreshUserData,
      refreshAccessToken,
      authedRequest,
      applyAuthResponse,
      login,
      register,
      logout,
      clearAuthState,
      startGoogleOAuth,
    }),
    [
      api,
      accessToken,
      user,
      profile,
      sessions,
      identities,
      isBootstrapping,
      isLoggingOut,
      authNotice,
      refreshUserData,
      refreshAccessToken,
      authedRequest,
      applyAuthResponse,
      login,
      register,
      logout,
      clearAuthState,
      startGoogleOAuth,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used inside AuthProvider");
  }
  return ctx;
}
