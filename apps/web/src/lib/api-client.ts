import type {
  ApiErrorEnvelope,
  ChangePasswordRequest,
  ForgotPasswordRequest,
  HealthResponse,
  LoginRequest,
  MessageResponse,
  OAuthIdentityInfo,
  OAuthStartResponse,
  ReadyResponse,
  RegisterRequest,
  ResendVerificationRequest,
  ResetPasswordRequest,
  SessionInfo,
  UserProfile,
  VerifyEmailRequest,
  WebAuthResponse,
} from "@atlas/shared-types";

export class AtlasApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly requestId: string;
  readonly details: Record<string, unknown>;

  constructor(
    status: number,
    code: string,
    message: string,
    requestId = "unknown",
    details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "AtlasApiError";
    this.status = status;
    this.code = code;
    this.requestId = requestId;
    this.details = details;
  }
}

export function getDefaultApiBaseUrl(): string {
  return process.env.NEXT_PUBLIC_API_BASE_URL || "/api/v1";
}

export function readCookie(name: string, cookieString?: string): string | null {
  const raw =
    cookieString !== undefined
      ? cookieString
      : typeof document !== "undefined"
        ? document.cookie
        : "";
  if (!raw) return null;
  for (const part of raw.split(";")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eqIndex = trimmed.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = trimmed.slice(0, eqIndex).trim();
    if (key === name) {
      return decodeURIComponent(trimmed.slice(eqIndex + 1));
    }
  }
  return null;
}

export class AtlasApiClient {
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly cookieSource: (() => string) | undefined;

  constructor(
    baseUrl: string = getDefaultApiBaseUrl(),
    fetchFn: typeof fetch = (input, init) => globalThis.fetch(input, init),
    cookieSource?: () => string,
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.fetchFn = fetchFn;
    this.cookieSource = cookieSource;
  }

  private getCsrfHeader(): Record<string, string> {
    const raw = this.cookieSource ? this.cookieSource() : undefined;
    const csrfToken = readCookie("atlas_csrf_token", raw);
    return csrfToken ? { "X-CSRF-Token": csrfToken } : {};
  }

  private async request<T>(
    path: string,
    options: {
      method?: string;
      body?: unknown;
      accessToken?: string | null;
      includeCsrf?: boolean;
      allowStatuses?: number[];
    } = {},
  ): Promise<T> {
    const headers: Record<string, string> = {
      Accept: "application/json",
    };
    if (options.body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    if (options.accessToken) {
      headers.Authorization = `Bearer ${options.accessToken}`;
    }
    if (options.includeCsrf) {
      Object.assign(headers, this.getCsrfHeader());
    }

    // Invoke fetchFn as an unbound function so browser window.fetch keeps its global receiver.
    const fetchImpl = this.fetchFn;
    const res = await fetchImpl(`${this.baseUrl}${path}`, {
      method: options.method ?? "GET",
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      credentials: "include",
    });

    const text = await res.text();
    let parsed: unknown = null;
    if (text) {
      try {
        parsed = JSON.parse(text) as unknown;
      } catch {
        parsed = null;
      }
    }

    const isAllowed = res.ok || Boolean(options.allowStatuses?.includes(res.status));
    if (!isAllowed) {
      const envelope =
        parsed && typeof parsed === "object" ? (parsed as Partial<ApiErrorEnvelope>) : null;
      if (envelope?.error) {
        throw new AtlasApiError(
          res.status,
          envelope.error.code,
          envelope.error.message,
          envelope.error.request_id,
          envelope.error.details ?? {},
        );
      }
      const fallbackMessage =
        text && parsed === null
          ? text.slice(0, 200)
          : res.statusText || "Request failed";
      throw new AtlasApiError(res.status, `HTTP_${res.status}`, fallbackMessage);
    }

    if (text && parsed === null) {
      throw new AtlasApiError(
        res.status,
        "INVALID_JSON_RESPONSE",
        "Server returned malformed JSON response.",
      );
    }

    return parsed as T;
  }

  health(): Promise<HealthResponse> {
    return this.request<HealthResponse>("/health");
  }

  ready(): Promise<ReadyResponse> {
    return this.request<ReadyResponse>("/ready", { allowStatuses: [503] });
  }

  register(payload: RegisterRequest): Promise<WebAuthResponse> {
    return this.request<WebAuthResponse>("/auth/register", { method: "POST", body: payload });
  }

  login(payload: LoginRequest): Promise<WebAuthResponse> {
    return this.request<WebAuthResponse>("/auth/login", { method: "POST", body: payload });
  }

  refresh(): Promise<WebAuthResponse> {
    return this.request<WebAuthResponse>("/auth/refresh", {
      method: "POST",
      body: {},
      includeCsrf: true,
    });
  }

  logout(accessToken: string): Promise<MessageResponse> {
    return this.request<MessageResponse>("/auth/logout", {
      method: "POST",
      accessToken,
      body: {},
      includeCsrf: true,
    });
  }

  logoutAll(accessToken: string): Promise<MessageResponse> {
    return this.request<MessageResponse>("/auth/logout-all", {
      method: "POST",
      accessToken,
    });
  }

  me(accessToken: string): Promise<UserProfile> {
    return this.request<UserProfile>("/auth/me", { accessToken });
  }

  verifyEmail(payload: VerifyEmailRequest): Promise<UserProfile> {
    return this.request<UserProfile>("/auth/verify-email", { method: "POST", body: payload });
  }

  resendVerification(payload: ResendVerificationRequest): Promise<MessageResponse> {
    return this.request<MessageResponse>("/auth/resend-verification", {
      method: "POST",
      body: payload,
    });
  }

  forgotPassword(payload: ForgotPasswordRequest): Promise<MessageResponse> {
    return this.request<MessageResponse>("/auth/forgot-password", {
      method: "POST",
      body: payload,
    });
  }

  resetPassword(payload: ResetPasswordRequest): Promise<MessageResponse> {
    return this.request<MessageResponse>("/auth/reset-password", {
      method: "POST",
      body: payload,
    });
  }

  changePassword(accessToken: string, payload: ChangePasswordRequest): Promise<MessageResponse> {
    return this.request<MessageResponse>("/auth/change-password", {
      method: "POST",
      accessToken,
      body: payload,
    });
  }

  listSessions(accessToken: string): Promise<SessionInfo[]> {
    return this.request<SessionInfo[]>("/auth/sessions", { accessToken });
  }

  revokeSession(accessToken: string, sessionId: string): Promise<MessageResponse> {
    return this.request<MessageResponse>(`/auth/sessions/${encodeURIComponent(sessionId)}`, {
      method: "DELETE",
      accessToken,
    });
  }

  startGoogleOAuth(accessToken?: string | null): Promise<OAuthStartResponse> {
    return this.request<OAuthStartResponse>("/auth/oauth/google/start", { accessToken });
  }

  completeGoogleOAuth(code: string, state: string): Promise<WebAuthResponse> {
    const qs = new URLSearchParams({ code, state }).toString();
    return this.request<WebAuthResponse>(`/auth/oauth/google/callback?${qs}`);
  }

  async reportGoogleOAuthError(error: string): Promise<string> {
    const qs = new URLSearchParams({ error }).toString();
    try {
      await this.request<unknown>(`/auth/oauth/google/callback?${qs}`);
      return "Google OAuth sign-in was cancelled or denied.";
    } catch (err) {
      if (err instanceof AtlasApiError) {
        return err.message;
      }
      return "Google OAuth sign-in was cancelled or denied.";
    }
  }

  listOAuthIdentities(accessToken: string): Promise<OAuthIdentityInfo[]> {
    return this.request<OAuthIdentityInfo[]>("/auth/oauth/identities", { accessToken });
  }

  unlinkOAuthIdentity(accessToken: string, provider: string): Promise<MessageResponse> {
    return this.request<MessageResponse>(
      `/auth/oauth/identities/${encodeURIComponent(provider)}`,
      {
        method: "DELETE",
        accessToken,
      },
    );
  }
}
