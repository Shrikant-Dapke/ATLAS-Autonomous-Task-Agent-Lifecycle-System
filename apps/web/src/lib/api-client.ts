import type {
  AdminUpdateUserRolesRequest,
  AdminUpdateUserStatusRequest,
  AdminUserDetail,
  AgentItem,
  AgentValidationResponse,
  AgentVersionItem,
  ApiErrorEnvelope,
  ApprovalItem,
  ApproveActionRequest,
  CancelApprovalRequest,
  CancelExecutionRequest,
  CancelTaskRequest,
  ChangePasswordRequest,
  CreateAgentRequest,
  CreateAgentVersionRequest,
  CreateDynamicAgentRequest,
  CreateKnowledgeFromArtifactRequest,
  CreateKnowledgeTextRequest,
  CreateMemoryRequest,
  CreateTaskRequest,
  DashboardSummary,
  DataClassification,
  DeactivateAccountRequest,
  DeleteAccountRequest,
  DeleteKnowledgeDocumentResponse,
  DeleteMemoryResponse,
  DeviceItem,
  ExecutionArtifactItem,
  ExecutionDetailResponse,
  ExecutionSummary,
  ExtractTaskMemoriesRequest,
  ExtractTaskMemoriesResponse,
  ForgotPasswordRequest,
  HealthResponse,
  IndexingStatus,
  KnowledgeDocumentItem,
  LoginRequest,
  MemoryItem,
  MemorySearchRequest,
  MemorySearchResponse,
  MemoryStatus,
  MemoryTrustLevel,
  MemoryType,
  MessageResponse,
  OAuthIdentityInfo,
  OAuthStartResponse,
  PaginatedAdminUsers,
  PaginatedApprovalsResponse,
  PaginatedAuditLogs,
  PaginatedDocumentChunksResponse,
  PaginatedExecutionsResponse,
  PaginatedKnowledgeDocumentsResponse,
  PaginatedMemoriesResponse,
  PaginatedSecurityEvents,
  PaginatedTasksResponse,
  PlanTaskRequest,
  ReadyResponse,
  RealtimeTicketRequest,
  RealtimeTicketResponse,
  ReapprovalRequest,
  RegisterRequest,
  RejectActionRequest,
  ResendVerificationRequest,
  ResetPasswordRequest,
  RetryExecutionRequest,
  RetryTaskRequest,
  RoleSummary,
  SessionInfo,
  TaskContextResponse,
  TaskDetailResponse,
  TaskEventsListResponse,
  TaskSummary,
  ToolDefinitionItem,
  ToolListResponse,
  UpdateAgentRequest,
  UpdateKnowledgeDocumentRequest,
  UpdateMemoryRequest,
  UpdatePreferencesRequest,
  UpdateProfileRequest,
  UpdateTaskRequest,
  UpdateToolEnabledRequest,
  UserPreferences,
  UserProfile,
  UserProfileDetail,
  ValidateAgentRequest,
  VerifyEmailRequest,
  WebAuthResponse,
  WorkspaceItem,
} from "@atlas/shared-types";
import {
  parseContentDispositionFilename,
  sanitizeDownloadFilename,
} from "./format";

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

  private async requestFormData<T>(
    path: string,
    options: {
      formData: FormData;
      accessToken?: string | null;
      includeCsrf?: boolean;
    },
  ): Promise<T> {
    const headers: Record<string, string> = {
      Accept: "application/json",
    };
    if (options.accessToken) {
      headers.Authorization = `Bearer ${options.accessToken}`;
    }
    if (options.includeCsrf) {
      Object.assign(headers, this.getCsrfHeader());
    }

    // Never set Content-Type for FormData so fetch injects the multipart boundary.
    const fetchImpl = this.fetchFn;
    const res = await fetchImpl(`${this.baseUrl}${path}`, {
      method: "POST",
      headers,
      body: options.formData,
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

    if (!res.ok) {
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

  // -------------------------------------------------------------------------
  // M2 User Profile, Preferences, Security Events & Account Lifecycle
  // -------------------------------------------------------------------------

  getProfile(accessToken: string): Promise<UserProfileDetail> {
    return this.request<UserProfileDetail>("/users/me", { accessToken });
  }

  updateProfile(accessToken: string, payload: UpdateProfileRequest): Promise<UserProfileDetail> {
    return this.request<UserProfileDetail>("/users/me", {
      method: "PATCH",
      accessToken,
      body: payload,
    });
  }

  getPreferences(accessToken: string): Promise<UserPreferences> {
    return this.request<UserPreferences>("/users/me/preferences", { accessToken });
  }

  updatePreferences(
    accessToken: string,
    payload: UpdatePreferencesRequest,
  ): Promise<UserPreferences> {
    return this.request<UserPreferences>("/users/me/preferences", {
      method: "PATCH",
      accessToken,
      body: payload,
    });
  }

  listSecurityEvents(
    accessToken: string,
    params: { limit?: number; offset?: number } = {},
  ): Promise<PaginatedSecurityEvents> {
    const qs = new URLSearchParams();
    if (params.limit !== undefined) qs.set("limit", String(params.limit));
    if (params.offset !== undefined) qs.set("offset", String(params.offset));
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return this.request<PaginatedSecurityEvents>(`/users/me/security-events${suffix}`, {
      accessToken,
    });
  }

  deactivateAccount(
    accessToken: string,
    payload: DeactivateAccountRequest,
  ): Promise<MessageResponse> {
    return this.request<MessageResponse>("/users/me/deactivate", {
      method: "POST",
      accessToken,
      body: payload,
      includeCsrf: true,
    });
  }

  deleteAccount(accessToken: string, payload: DeleteAccountRequest): Promise<MessageResponse> {
    return this.request<MessageResponse>("/users/me/delete", {
      method: "POST",
      accessToken,
      body: payload,
      includeCsrf: true,
    });
  }

  // -------------------------------------------------------------------------
  // M2 Administrative User & RBAC Management
  // -------------------------------------------------------------------------

  adminListUsers(
    accessToken: string,
    params: {
      search?: string;
      account_status?: string;
      role?: string;
      limit?: number;
      offset?: number;
    } = {},
  ): Promise<PaginatedAdminUsers> {
    const qs = new URLSearchParams();
    if (params.search) qs.set("search", params.search);
    if (params.account_status) qs.set("account_status", params.account_status);
    if (params.role) qs.set("role", params.role);
    if (params.limit !== undefined) qs.set("limit", String(params.limit));
    if (params.offset !== undefined) qs.set("offset", String(params.offset));
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return this.request<PaginatedAdminUsers>(`/admin/users${suffix}`, { accessToken });
  }

  adminGetUser(accessToken: string, userId: string): Promise<AdminUserDetail> {
    return this.request<AdminUserDetail>(`/admin/users/${encodeURIComponent(userId)}`, {
      accessToken,
    });
  }

  adminUpdateUserStatus(
    accessToken: string,
    userId: string,
    payload: AdminUpdateUserStatusRequest,
  ): Promise<AdminUserDetail> {
    return this.request<AdminUserDetail>(
      `/admin/users/${encodeURIComponent(userId)}/status`,
      {
        method: "PATCH",
        accessToken,
        body: payload,
      },
    );
  }

  adminUpdateUserRoles(
    accessToken: string,
    userId: string,
    payload: AdminUpdateUserRolesRequest,
  ): Promise<AdminUserDetail> {
    return this.request<AdminUserDetail>(
      `/admin/users/${encodeURIComponent(userId)}/roles`,
      {
        method: "PUT",
        accessToken,
        body: payload,
      },
    );
  }

  adminRevokeUserSessions(accessToken: string, userId: string): Promise<MessageResponse> {
    return this.request<MessageResponse>(
      `/admin/users/${encodeURIComponent(userId)}/revoke-sessions`,
      {
        method: "POST",
        accessToken,
      },
    );
  }

  adminDeleteUser(accessToken: string, userId: string): Promise<MessageResponse> {
    return this.request<MessageResponse>(`/admin/users/${encodeURIComponent(userId)}`, {
      method: "DELETE",
      accessToken,
    });
  }

  adminListRoles(accessToken: string): Promise<RoleSummary[]> {
    return this.request<RoleSummary[]>("/admin/roles", { accessToken });
  }

  adminListAuditLogs(
    accessToken: string,
    params: { user_id?: string; action?: string; limit?: number; offset?: number } = {},
  ): Promise<PaginatedAuditLogs> {
    const qs = new URLSearchParams();
    if (params.user_id) qs.set("user_id", params.user_id);
    if (params.action) qs.set("action", params.action);
    if (params.limit !== undefined) qs.set("limit", String(params.limit));
    if (params.offset !== undefined) qs.set("offset", String(params.offset));
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return this.request<PaginatedAuditLogs>(`/admin/audit-logs${suffix}`, { accessToken });
  }

  // -------------------------------------------------------------------------
  // M3 / M4 / M5 — Approvals, Executions, Tasks, Agents, Tools & Realtime
  // -------------------------------------------------------------------------

  listApprovals(
    accessToken: string,
    params: { user_id: string; status?: string; limit?: number; offset?: number },
  ): Promise<PaginatedApprovalsResponse> {
    const qs = new URLSearchParams();
    // F5: always pass explicit user_id=<self> so admin Approval Centers stay own-scope.
    qs.set("user_id", params.user_id);
    if (params.status) qs.set("status", params.status);
    if (params.limit !== undefined) qs.set("limit", String(params.limit));
    if (params.offset !== undefined) qs.set("offset", String(params.offset));
    return this.request<PaginatedApprovalsResponse>(`/approvals?${qs.toString()}`, {
      accessToken,
    });
  }

  getApproval(accessToken: string, approvalId: string): Promise<ApprovalItem> {
    return this.request<ApprovalItem>(`/approvals/${encodeURIComponent(approvalId)}`, {
      accessToken,
    });
  }

  approveAction(
    accessToken: string,
    approvalId: string,
    payload: Required<Pick<ApproveActionRequest, "expected_action_hash">> & {
      expected_action_hash: string;
      reason?: string | null;
    },
  ): Promise<ApprovalItem> {
    const hash = payload.expected_action_hash?.trim() ?? "";
    if (!/^[a-fA-F0-9]{64}$/.test(hash)) {
      return Promise.reject(
        new AtlasApiError(
          400,
          "INVALID_ACTION_HASH",
          "Approval requires a valid 64-character SHA-256 expected_action_hash.",
        ),
      );
    }
    const body: ApproveActionRequest = {
      expected_action_hash: hash,
      ...(payload.reason !== undefined ? { reason: payload.reason } : {}),
    };
    return this.request<ApprovalItem>(
      `/approvals/${encodeURIComponent(approvalId)}/approve`,
      {
        method: "POST",
        accessToken,
        body,
      },
    );
  }

  rejectAction(
    accessToken: string,
    approvalId: string,
    payload: RejectActionRequest = {},
  ): Promise<ApprovalItem> {
    return this.request<ApprovalItem>(
      `/approvals/${encodeURIComponent(approvalId)}/reject`,
      {
        method: "POST",
        accessToken,
        body: payload,
      },
    );
  }

  cancelApproval(
    accessToken: string,
    approvalId: string,
    payload: CancelApprovalRequest = {},
  ): Promise<ApprovalItem> {
    return this.request<ApprovalItem>(
      `/approvals/${encodeURIComponent(approvalId)}/cancel`,
      {
        method: "POST",
        accessToken,
        body: payload,
      },
    );
  }

  listExecutions(
    accessToken: string,
    params: {
      user_id: string;
      status?: string;
      task_id?: string;
      tool_name?: string;
      limit?: number;
      offset?: number;
    },
  ): Promise<PaginatedExecutionsResponse> {
    const qs = new URLSearchParams();
    // F5: always pass explicit user_id=<self> for own-scope Explorer views.
    qs.set("user_id", params.user_id);
    if (params.status) qs.set("status", params.status);
    if (params.task_id) qs.set("task_id", params.task_id);
    if (params.tool_name) qs.set("tool_name", params.tool_name);
    if (params.limit !== undefined) qs.set("limit", String(params.limit));
    if (params.offset !== undefined) qs.set("offset", String(params.offset));
    return this.request<PaginatedExecutionsResponse>(`/executions?${qs.toString()}`, {
      accessToken,
    });
  }

  getExecutionDetail(
    accessToken: string,
    executionId: string,
  ): Promise<ExecutionDetailResponse> {
    return this.request<ExecutionDetailResponse>(
      `/executions/${encodeURIComponent(executionId)}`,
      { accessToken },
    );
  }

  cancelExecution(
    accessToken: string,
    executionId: string,
    payload: CancelExecutionRequest = {},
  ): Promise<ExecutionSummary> {
    return this.request<ExecutionSummary>(
      `/executions/${encodeURIComponent(executionId)}/cancel`,
      {
        method: "POST",
        accessToken,
        body: payload,
      },
    );
  }

  retryExecution(
    accessToken: string,
    executionId: string,
    payload: RetryExecutionRequest = {},
  ): Promise<ExecutionSummary> {
    return this.request<ExecutionSummary>(
      `/executions/${encodeURIComponent(executionId)}/retry`,
      {
        method: "POST",
        accessToken,
        body: payload,
      },
    );
  }

  requestReapproval(
    accessToken: string,
    executionId: string,
    payload: ReapprovalRequest = {},
  ): Promise<ApprovalItem> {
    return this.request<ApprovalItem>(
      `/executions/${encodeURIComponent(executionId)}/reapproval`,
      {
        method: "POST",
        accessToken,
        body: payload,
      },
    );
  }

  listExecutionArtifacts(
    accessToken: string,
    executionId: string,
  ): Promise<ExecutionArtifactItem[]> {
    return this.request<ExecutionArtifactItem[]>(
      `/executions/${encodeURIComponent(executionId)}/artifacts`,
      { accessToken },
    );
  }

  async downloadExecutionArtifact(
    accessToken: string,
    executionId: string,
    artifactId: string,
    fallbackFilename?: string,
  ): Promise<{ blob: Blob; filename: string; mediaType: string }> {
    const fetchImpl = this.fetchFn;
    const res = await fetchImpl(
      `${this.baseUrl}/executions/${encodeURIComponent(executionId)}/artifacts/${encodeURIComponent(artifactId)}`,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
        credentials: "include",
      },
    );

    if (!res.ok) {
      const text = await res.text();
      let parsed: unknown = null;
      if (text) {
        try {
          parsed = JSON.parse(text) as unknown;
        } catch {
          parsed = null;
        }
      }
      const envelope =
        parsed && typeof parsed === "object"
          ? (parsed as Partial<ApiErrorEnvelope>)
          : null;
      if (envelope?.error) {
        throw new AtlasApiError(
          res.status,
          envelope.error.code,
          envelope.error.message,
          envelope.error.request_id,
          envelope.error.details ?? {},
        );
      }
      throw new AtlasApiError(
        res.status,
        `HTTP_${res.status}`,
        res.statusText || "Artifact download failed",
      );
    }

    const blob = await res.blob();
    const headerName = parseContentDispositionFilename(
      res.headers.get("Content-Disposition"),
    );
    const filename = sanitizeDownloadFilename(headerName ?? fallbackFilename);
    const mediaType =
      res.headers.get("Content-Type") || blob.type || "application/octet-stream";
    return { blob, filename, mediaType };
  }

  createTask(
    accessToken: string,
    payload: CreateTaskRequest,
  ): Promise<TaskSummary> {
    return this.request<TaskSummary>("/tasks", {
      method: "POST",
      accessToken,
      body: payload,
    });
  }

  listTasks(
    accessToken: string,
    params: { user_id: string; status?: string; limit?: number; offset?: number },
  ): Promise<PaginatedTasksResponse> {
    const qs = new URLSearchParams();
    // F5: always pass explicit user_id=<self> for own-scope task views.
    qs.set("user_id", params.user_id);
    if (params.status) qs.set("status", params.status);
    if (params.limit !== undefined) qs.set("limit", String(params.limit));
    if (params.offset !== undefined) qs.set("offset", String(params.offset));
    return this.request<PaginatedTasksResponse>(`/tasks?${qs.toString()}`, {
      accessToken,
    });
  }

  getTaskDetail(
    accessToken: string,
    taskId: string,
  ): Promise<TaskDetailResponse> {
    return this.request<TaskDetailResponse>(
      `/tasks/${encodeURIComponent(taskId)}`,
      { accessToken },
    );
  }

  updateTask(
    accessToken: string,
    taskId: string,
    payload: UpdateTaskRequest,
  ): Promise<TaskSummary> {
    return this.request<TaskSummary>(`/tasks/${encodeURIComponent(taskId)}`, {
      method: "PATCH",
      accessToken,
      body: payload,
    });
  }

  planTask(
    accessToken: string,
    taskId: string,
    payload: PlanTaskRequest = {},
  ): Promise<TaskDetailResponse> {
    return this.request<TaskDetailResponse>(
      `/tasks/${encodeURIComponent(taskId)}/plan`,
      {
        method: "POST",
        accessToken,
        body: payload,
      },
    );
  }

  executeTask(
    accessToken: string,
    taskId: string,
  ): Promise<TaskDetailResponse> {
    return this.request<TaskDetailResponse>(
      `/tasks/${encodeURIComponent(taskId)}/execute`,
      {
        method: "POST",
        accessToken,
      },
    );
  }

  cancelTask(
    accessToken: string,
    taskId: string,
    payload: CancelTaskRequest = {},
  ): Promise<TaskSummary> {
    return this.request<TaskSummary>(
      `/tasks/${encodeURIComponent(taskId)}/cancel`,
      {
        method: "POST",
        accessToken,
        body: payload,
      },
    );
  }

  retryTask(
    accessToken: string,
    taskId: string,
    payload: RetryTaskRequest = {},
  ): Promise<TaskDetailResponse> {
    return this.request<TaskDetailResponse>(
      `/tasks/${encodeURIComponent(taskId)}/retry`,
      {
        method: "POST",
        accessToken,
        body: payload,
      },
    );
  }

  listTaskEvents(
    accessToken: string,
    taskId: string,
    params: { after_sequence?: number; limit?: number } = {},
  ): Promise<TaskEventsListResponse> {
    const qs = new URLSearchParams();
    if (params.after_sequence !== undefined) {
      qs.set("after_sequence", String(params.after_sequence));
    }
    if (params.limit !== undefined) qs.set("limit", String(params.limit));
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return this.request<TaskEventsListResponse>(
      `/tasks/${encodeURIComponent(taskId)}/events${suffix}`,
      { accessToken },
    );
  }

  listAgents(
    accessToken: string,
    params: { includeInactive?: boolean } = {},
  ): Promise<AgentItem[]> {
    const suffix = params.includeInactive ? "?include_inactive=true" : "";
    return this.request<AgentItem[]>(`/agents${suffix}`, { accessToken });
  }

  getAgent(accessToken: string, agentId: string): Promise<AgentItem> {
    return this.request<AgentItem>(`/agents/${encodeURIComponent(agentId)}`, {
      accessToken,
    });
  }

  createAgent(
    accessToken: string,
    payload: CreateAgentRequest,
  ): Promise<AgentItem> {
    return this.request<AgentItem>("/agents", {
      method: "POST",
      accessToken,
      body: payload,
    });
  }

  createDynamicAgent(
    accessToken: string,
    payload: CreateDynamicAgentRequest,
  ): Promise<AgentItem> {
    return this.request<AgentItem>("/agents/dynamic", {
      method: "POST",
      accessToken,
      body: payload,
    });
  }

  updateAgent(
    accessToken: string,
    agentId: string,
    payload: UpdateAgentRequest,
  ): Promise<AgentItem> {
    return this.request<AgentItem>(`/agents/${encodeURIComponent(agentId)}`, {
      method: "PATCH",
      accessToken,
      body: payload,
    });
  }

  createAgentVersion(
    accessToken: string,
    agentId: string,
    payload: CreateAgentVersionRequest,
  ): Promise<AgentVersionItem> {
    return this.request<AgentVersionItem>(
      `/agents/${encodeURIComponent(agentId)}/versions`,
      {
        method: "POST",
        accessToken,
        body: payload,
      },
    );
  }

  validateAgent(
    accessToken: string,
    agentId: string,
    payload: ValidateAgentRequest,
  ): Promise<AgentValidationResponse> {
    return this.request<AgentValidationResponse>(
      `/agents/${encodeURIComponent(agentId)}/validate`,
      {
        method: "POST",
        accessToken,
        body: payload,
      },
    );
  }

  listTools(
    accessToken: string,
    params: { category?: string; enabled_only?: boolean } = {},
  ): Promise<ToolListResponse> {
    const qs = new URLSearchParams();
    if (params.category) qs.set("category", params.category);
    if (params.enabled_only !== undefined) {
      qs.set("enabled_only", String(params.enabled_only));
    }
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return this.request<ToolListResponse>(`/tools${suffix}`, { accessToken });
  }

  getToolDefinition(
    accessToken: string,
    name: string,
    version?: string,
  ): Promise<ToolDefinitionItem> {
    const suffix = version ? `?version=${encodeURIComponent(version)}` : "";
    return this.request<ToolDefinitionItem>(
      `/tools/${encodeURIComponent(name)}${suffix}`,
      { accessToken },
    );
  }

  updateToolEnabled(
    accessToken: string,
    name: string,
    version: string,
    payload: UpdateToolEnabledRequest,
  ): Promise<ToolDefinitionItem> {
    return this.request<ToolDefinitionItem>(
      `/tools/${encodeURIComponent(name)}/${encodeURIComponent(version)}`,
      {
        method: "PATCH",
        accessToken,
        body: payload,
        includeCsrf: true,
      },
    );
  }

  listDevices(accessToken: string): Promise<DeviceItem[]> {
    return this.request<DeviceItem[]>("/devices", { accessToken });
  }

  revokeDevice(accessToken: string, deviceId: string): Promise<DeviceItem> {
    return this.request<DeviceItem>(
      `/devices/${encodeURIComponent(deviceId)}/revoke`,
      {
        method: "POST",
        accessToken,
        body: {},
        includeCsrf: true,
      },
    );
  }

  listWorkspaces(accessToken: string): Promise<WorkspaceItem[]> {
    return this.request<WorkspaceItem[]>("/workspaces", { accessToken });
  }

  deactivateWorkspace(
    accessToken: string,
    workspaceId: string,
  ): Promise<WorkspaceItem> {
    return this.request<WorkspaceItem>(
      `/workspaces/${encodeURIComponent(workspaceId)}`,
      {
        method: "DELETE",
        accessToken,
        includeCsrf: true,
      },
    );
  }

  getDashboardSummary(accessToken: string): Promise<DashboardSummary> {
    return this.request<DashboardSummary>("/dashboard/summary", {
      accessToken,
    });
  }

  issueRealtimeTicket(
    accessToken: string,
    payload: RealtimeTicketRequest,
  ): Promise<RealtimeTicketResponse> {
    return this.request<RealtimeTicketResponse>("/realtime/tickets", {
      method: "POST",
      accessToken,
      body: payload,
    });
  }

  // ---------------------------------------------------------------------------
  // Milestone 6 — Memories, Knowledge Documents & Task Context Provenance
  // ---------------------------------------------------------------------------

  listMemories(
    accessToken: string,
    params: {
      memory_type?: MemoryType;
      status?: MemoryStatus;
      trust_level?: MemoryTrustLevel;
      data_classification?: DataClassification;
      source_task_id?: string;
      source_conversation_id?: string;
      q?: string;
      limit?: number;
      offset?: number;
    } = {},
  ): Promise<PaginatedMemoriesResponse> {
    const qs = new URLSearchParams();
    if (params.memory_type) qs.set("memory_type", params.memory_type);
    if (params.status) qs.set("status", params.status);
    if (params.trust_level) qs.set("trust_level", params.trust_level);
    if (params.data_classification) {
      qs.set("data_classification", params.data_classification);
    }
    if (params.source_task_id) qs.set("source_task_id", params.source_task_id);
    if (params.source_conversation_id) {
      qs.set("source_conversation_id", params.source_conversation_id);
    }
    if (params.q?.trim()) qs.set("q", params.q.trim());
    if (params.limit !== undefined) qs.set("limit", String(params.limit));
    if (params.offset !== undefined) qs.set("offset", String(params.offset));
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return this.request<PaginatedMemoriesResponse>(`/memories${suffix}`, { accessToken });
  }

  createMemory(accessToken: string, payload: CreateMemoryRequest): Promise<MemoryItem> {
    return this.request<MemoryItem>("/memories", {
      method: "POST",
      accessToken,
      body: payload,
      includeCsrf: true,
    });
  }

  getMemory(accessToken: string, memoryId: string): Promise<MemoryItem> {
    return this.request<MemoryItem>(`/memories/${encodeURIComponent(memoryId)}`, {
      accessToken,
    });
  }

  updateMemory(
    accessToken: string,
    memoryId: string,
    payload: UpdateMemoryRequest,
  ): Promise<MemoryItem> {
    return this.request<MemoryItem>(`/memories/${encodeURIComponent(memoryId)}`, {
      method: "PATCH",
      accessToken,
      body: payload,
      includeCsrf: true,
    });
  }

  deleteMemory(accessToken: string, memoryId: string): Promise<DeleteMemoryResponse> {
    return this.request<DeleteMemoryResponse>(`/memories/${encodeURIComponent(memoryId)}`, {
      method: "DELETE",
      accessToken,
      includeCsrf: true,
    });
  }

  approveMemory(accessToken: string, memoryId: string): Promise<MemoryItem> {
    return this.request<MemoryItem>(
      `/memories/${encodeURIComponent(memoryId)}/approve`,
      {
        method: "POST",
        accessToken,
        includeCsrf: true,
      },
    );
  }

  rejectMemory(accessToken: string, memoryId: string): Promise<MemoryItem> {
    return this.request<MemoryItem>(
      `/memories/${encodeURIComponent(memoryId)}/reject`,
      {
        method: "POST",
        accessToken,
        includeCsrf: true,
      },
    );
  }

  searchMemories(
    accessToken: string,
    payload: MemorySearchRequest,
  ): Promise<MemorySearchResponse> {
    return this.request<MemorySearchResponse>("/memories/search", {
      method: "POST",
      accessToken,
      body: payload,
      includeCsrf: true,
    });
  }

  listKnowledgeDocuments(
    accessToken: string,
    params: {
      indexing_status?: IndexingStatus;
      data_classification?: DataClassification;
      q?: string;
      limit?: number;
      offset?: number;
    } = {},
  ): Promise<PaginatedKnowledgeDocumentsResponse> {
    const qs = new URLSearchParams();
    if (params.indexing_status) qs.set("indexing_status", params.indexing_status);
    if (params.data_classification) {
      qs.set("data_classification", params.data_classification);
    }
    if (params.q?.trim()) qs.set("q", params.q.trim());
    if (params.limit !== undefined) qs.set("limit", String(params.limit));
    if (params.offset !== undefined) qs.set("offset", String(params.offset));
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return this.request<PaginatedKnowledgeDocumentsResponse>(
      `/knowledge/documents${suffix}`,
      { accessToken },
    );
  }

  createKnowledgeTextDocument(
    accessToken: string,
    payload: CreateKnowledgeTextRequest,
  ): Promise<KnowledgeDocumentItem> {
    return this.request<KnowledgeDocumentItem>("/knowledge/documents", {
      method: "POST",
      accessToken,
      body: payload,
      includeCsrf: true,
    });
  }

  uploadKnowledgeDocument(
    accessToken: string,
    payload: {
      file: File;
      title?: string;
      data_classification?: DataClassification;
      tags?: string[];
    },
  ): Promise<KnowledgeDocumentItem> {
    const formData = new FormData();
    formData.append("file", payload.file);
    if (payload.title?.trim()) formData.append("title", payload.title.trim());
    if (payload.data_classification) {
      formData.append("data_classification", payload.data_classification);
    }
    if (payload.tags && payload.tags.length > 0) {
      formData.append("tags", payload.tags.join(","));
    }
    return this.requestFormData<KnowledgeDocumentItem>("/knowledge/documents/upload", {
      formData,
      accessToken,
      includeCsrf: true,
    });
  }

  ingestKnowledgeFromArtifact(
    accessToken: string,
    artifactId: string,
    payload: CreateKnowledgeFromArtifactRequest = {},
  ): Promise<KnowledgeDocumentItem> {
    return this.request<KnowledgeDocumentItem>(
      `/knowledge/documents/from-artifact/${encodeURIComponent(artifactId)}`,
      {
        method: "POST",
        accessToken,
        body: payload,
        includeCsrf: true,
      },
    );
  }

  getKnowledgeDocument(
    accessToken: string,
    documentId: string,
  ): Promise<KnowledgeDocumentItem> {
    return this.request<KnowledgeDocumentItem>(
      `/knowledge/documents/${encodeURIComponent(documentId)}`,
      { accessToken },
    );
  }

  updateKnowledgeDocument(
    accessToken: string,
    documentId: string,
    payload: UpdateKnowledgeDocumentRequest,
  ): Promise<KnowledgeDocumentItem> {
    return this.request<KnowledgeDocumentItem>(
      `/knowledge/documents/${encodeURIComponent(documentId)}`,
      {
        method: "PATCH",
        accessToken,
        body: payload,
        includeCsrf: true,
      },
    );
  }

  deleteKnowledgeDocument(
    accessToken: string,
    documentId: string,
  ): Promise<DeleteKnowledgeDocumentResponse> {
    return this.request<DeleteKnowledgeDocumentResponse>(
      `/knowledge/documents/${encodeURIComponent(documentId)}`,
      {
        method: "DELETE",
        accessToken,
        includeCsrf: true,
      },
    );
  }

  listKnowledgeDocumentChunks(
    accessToken: string,
    documentId: string,
    params: { limit?: number; offset?: number } = {},
  ): Promise<PaginatedDocumentChunksResponse> {
    const qs = new URLSearchParams();
    if (params.limit !== undefined) qs.set("limit", String(params.limit));
    if (params.offset !== undefined) qs.set("offset", String(params.offset));
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return this.request<PaginatedDocumentChunksResponse>(
      `/knowledge/documents/${encodeURIComponent(documentId)}/chunks${suffix}`,
      { accessToken },
    );
  }

  reindexKnowledgeDocument(
    accessToken: string,
    documentId: string,
  ): Promise<KnowledgeDocumentItem> {
    return this.request<KnowledgeDocumentItem>(
      `/knowledge/documents/${encodeURIComponent(documentId)}/reindex`,
      {
        method: "POST",
        accessToken,
        includeCsrf: true,
      },
    );
  }

  getTaskContext(
    accessToken: string,
    taskId: string,
    params: { plan_id?: string } = {},
  ): Promise<TaskContextResponse> {
    const qs = new URLSearchParams();
    if (params.plan_id) qs.set("plan_id", params.plan_id);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return this.request<TaskContextResponse>(
      `/tasks/${encodeURIComponent(taskId)}/context${suffix}`,
      { accessToken },
    );
  }

  extractTaskMemories(
    accessToken: string,
    taskId: string,
    payload: ExtractTaskMemoriesRequest = {},
  ): Promise<ExtractTaskMemoriesResponse> {
    return this.request<ExtractTaskMemoriesResponse>(
      `/tasks/${encodeURIComponent(taskId)}/extract-memories`,
      {
        method: "POST",
        accessToken,
        body: payload,
        includeCsrf: true,
      },
    );
  }
}
