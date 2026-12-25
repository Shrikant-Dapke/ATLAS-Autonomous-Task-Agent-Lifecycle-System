import type {
  AgentItem,
  ApiErrorEnvelope,
  ApprovalItem,
  CreateTaskRequest,
  DashboardSummary,
  DeviceItem,
  PaginatedApprovalsResponse,
  PaginatedTasksResponse,
  TaskDetailResponse,
  TaskEventsListResponse,
  TaskSummary,
  ThemePreference,
  TokenPairResponse,
  UserPreferences,
  UserProfileDetail,
} from "@atlas/shared-types";
import type { DesktopApiRequest, DesktopApiResponse } from "../../../preload/index";

export type DesktopRequestFn = (req: DesktopApiRequest) => Promise<DesktopApiResponse>;

export type DesktopWorkspaceTab = "bridge" | "missions" | "approvals" | "health";

export interface DesktopAuthSession {
  accessToken: string;
  refreshToken: string | null;
  onTokensRotated?: (next: {
    accessToken: string;
    refreshToken: string;
    user: TokenPairResponse["user"];
  }) => void;
  onSessionExpired?: (reason: string) => void;
}

export class DesktopApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "DesktopApiError";
    this.status = status;
    this.code = code;
  }
}

export function safeParseJson<T>(bodyText: string): T | null {
  if (!bodyText) return null;
  try {
    return JSON.parse(bodyText) as T;
  } catch {
    return null;
  }
}

export function extractDesktopApiError(
  res: DesktopApiResponse,
  fallback: string,
): DesktopApiError {
  const parsed = safeParseJson<ApiErrorEnvelope>(res.bodyText);
  if (parsed && "error" in parsed && parsed.error?.message) {
    return new DesktopApiError(
      res.status,
      parsed.error.code || `HTTP_${res.status}`,
      parsed.error.message,
    );
  }
  return new DesktopApiError(
    res.status,
    `HTTP_${res.status}`,
    `${fallback} (HTTP ${res.status})`,
  );
}

export function isTimeoutError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const msg = err.message.toLowerCase();
  return (
    err.name === "TimeoutError" ||
    err.name === "AbortError" ||
    msg.includes("timeout") ||
    msg.includes("timed out") ||
    msg.includes("aborted")
  );
}

const SHA256_HEX_RE = /^[a-fA-F0-9]{64}$/;

export function isValidActionHash(hash: string | null | undefined): boolean {
  return typeof hash === "string" && SHA256_HEX_RE.test(hash.trim());
}

export function truncateHash(hash: string | null | undefined, head = 8, tail = 6): string {
  if (!hash) return "—";
  if (hash.length <= head + tail + 3) return hash;
  return `${hash.slice(0, head)}…${hash.slice(-tail)}`;
}

export function formatDesktopDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function resolveThemeFromPreference(
  pref: ThemePreference | string | undefined,
): "dark" | "light" {
  if (pref === "light") return "light";
  if (pref === "system" && typeof window !== "undefined" && window.matchMedia) {
    return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  }
  return "dark";
}

export function createDesktopApiClient(
  requestFn: DesktopRequestFn,
  getSession: () => DesktopAuthSession | null,
) {
  let inflightRefresh: Promise<string | null> | null = null;

  async function tryRefreshAccessToken(): Promise<string | null> {
    if (inflightRefresh) return inflightRefresh;
    const session = getSession();
    if (!session?.refreshToken) return null;

    inflightRefresh = (async () => {
      try {
        const res = await requestFn({
          method: "POST",
          path: "/auth/desktop/refresh",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ refresh_token: session.refreshToken }),
        });
        const data = safeParseJson<TokenPairResponse | ApiErrorEnvelope>(res.bodyText);
        if (!res.ok || !data || "error" in data) {
          session.onSessionExpired?.(
            data && "error" in data ? data.error.message : "Desktop session expired.",
          );
          return null;
        }
        session.onTokensRotated?.({
          accessToken: data.access_token,
          refreshToken: data.refresh_token,
          user: data.user,
        });
        return data.access_token;
      } catch (err) {
        session.onSessionExpired?.(
          err instanceof Error ? err.message : "Desktop session refresh failed.",
        );
        return null;
      } finally {
        inflightRefresh = null;
      }
    })();

    return inflightRefresh;
  }

  async function authedJson<T>(
    method: "GET" | "POST" | "DELETE",
    path: string,
    body?: Record<string, unknown>,
    fallback = "Request failed",
  ): Promise<T> {
    const session = getSession();
    if (!session?.accessToken) {
      throw new DesktopApiError(401, "AUTH_REQUIRED", "Sign in to access ATLAS.");
    }

    const send = (token: string) =>
      requestFn({
        method,
        path,
        headers: {
          authorization: `Bearer ${token}`,
          accept: "application/json",
          ...(body !== undefined ? { "content-type": "application/json" } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });

    let res = await send(session.accessToken);
    if (res.status === 401 && session.refreshToken) {
      const nextToken = await tryRefreshAccessToken();
      if (nextToken) {
        res = await send(nextToken);
      }
    }

    if (!res.ok) {
      throw extractDesktopApiError(res, fallback);
    }
    const parsed = safeParseJson<T | ApiErrorEnvelope>(res.bodyText);
    if (parsed === null || (typeof parsed === "object" && "error" in parsed)) {
      throw extractDesktopApiError(res, fallback);
    }
    return parsed as T;
  }

  return {
    fetchDashboardSummary(): Promise<DashboardSummary> {
      return authedJson<DashboardSummary>(
        "GET",
        "/dashboard/summary",
        undefined,
        "Failed to load dashboard summary",
      );
    },

    fetchUserProfile(): Promise<UserProfileDetail> {
      return authedJson<UserProfileDetail>(
        "GET",
        "/users/me",
        undefined,
        "Failed to load user profile",
      );
    },

    fetchUserPreferences(): Promise<UserPreferences> {
      return authedJson<UserPreferences>(
        "GET",
        "/users/me/preferences",
        undefined,
        "Failed to load preferences",
      );
    },

    fetchAgents(): Promise<AgentItem[]> {
      return authedJson<AgentItem[]>("GET", "/agents", undefined, "Failed to load agents");
    },

    fetchDevices(): Promise<DeviceItem[]> {
      return authedJson<DeviceItem[]>(
        "GET",
        "/devices",
        undefined,
        "Failed to load enrolled devices",
      );
    },

    revokeDevice(deviceId: string): Promise<DeviceItem> {
      return authedJson<DeviceItem>(
        "POST",
        `/devices/${encodeURIComponent(deviceId)}/revoke`,
        {},
        "Failed to revoke device",
      );
    },

    fetchTasks(userId: string, status?: string, limit = 30): Promise<PaginatedTasksResponse> {
      const qs = new URLSearchParams();
      // F5: always pass explicit own user_id even for admin roles.
      qs.set("user_id", userId);
      if (status && status !== "all") qs.set("status", status);
      qs.set("limit", String(limit));
      return authedJson<PaginatedTasksResponse>(
        "GET",
        `/tasks?${qs.toString()}`,
        undefined,
        "Failed to load missions",
      );
    },

    fetchTaskDetail(taskId: string): Promise<TaskDetailResponse> {
      return authedJson<TaskDetailResponse>(
        "GET",
        `/tasks/${encodeURIComponent(taskId)}`,
        undefined,
        "Failed to load mission detail",
      );
    },

    fetchTaskEvents(taskId: string, limit = 40): Promise<TaskEventsListResponse> {
      return authedJson<TaskEventsListResponse>(
        "GET",
        `/tasks/${encodeURIComponent(taskId)}/events?limit=${limit}`,
        undefined,
        "Failed to load mission events",
      );
    },

    createTask(payload: CreateTaskRequest): Promise<TaskSummary> {
      return authedJson<TaskSummary>(
        "POST",
        "/tasks",
        payload as unknown as Record<string, unknown>,
        "Failed to create mission",
      );
    },

    async planTaskWithRecovery(
      taskId: string,
      options: { pollAttempts?: number; pollDelayMs?: number } = {},
    ): Promise<TaskDetailResponse> {
      const pollAttempts = options.pollAttempts ?? 5;
      const pollDelayMs = options.pollDelayMs ?? 1200;
      try {
        return await authedJson<TaskDetailResponse>(
          "POST",
          `/tasks/${encodeURIComponent(taskId)}/plan`,
          {},
          "Failed to plan mission",
        );
      } catch (err) {
        if (!isTimeoutError(err)) {
          throw err;
        }
        // Planning may exceed Electron's 10s IPC timeout while completing server-side.
        // Recover by polling GET /tasks/{id} instead of duplicating the mission.
        let latest: TaskDetailResponse | null = null;
        for (let i = 0; i < pollAttempts; i += 1) {
          if (pollDelayMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, pollDelayMs));
          }
          latest = await authedJson<TaskDetailResponse>(
            "GET",
            `/tasks/${encodeURIComponent(taskId)}`,
            undefined,
            "Failed to recover mission status",
          );
          if (
            latest.task.status !== "created" &&
            latest.task.status !== "understanding" &&
            latest.task.status !== "planning"
          ) {
            return latest;
          }
        }
        if (latest) return latest;
        throw err;
      }
    },

    executeTask(taskId: string): Promise<TaskDetailResponse> {
      return authedJson<TaskDetailResponse>(
        "POST",
        `/tasks/${encodeURIComponent(taskId)}/execute`,
        {},
        "Failed to execute mission",
      );
    },

    cancelTask(taskId: string, reason?: string): Promise<TaskSummary> {
      return authedJson<TaskSummary>(
        "POST",
        `/tasks/${encodeURIComponent(taskId)}/cancel`,
        reason ? { reason } : {},
        "Failed to cancel mission",
      );
    },

    retryTask(taskId: string, replan = false): Promise<TaskDetailResponse> {
      return authedJson<TaskDetailResponse>(
        "POST",
        `/tasks/${encodeURIComponent(taskId)}/retry`,
        { replan },
        "Failed to retry mission",
      );
    },

    fetchApprovals(
      userId: string,
      status?: string,
      limit = 40,
    ): Promise<PaginatedApprovalsResponse> {
      const qs = new URLSearchParams();
      // F5: always scope Desktop Approval Center queries to own user_id.
      qs.set("user_id", userId);
      if (status && status !== "all") qs.set("status", status);
      qs.set("limit", String(limit));
      return authedJson<PaginatedApprovalsResponse>(
        "GET",
        `/approvals?${qs.toString()}`,
        undefined,
        "Failed to load approvals",
      );
    },

    fetchApprovalDetail(approvalId: string): Promise<ApprovalItem> {
      return authedJson<ApprovalItem>(
        "GET",
        `/approvals/${encodeURIComponent(approvalId)}`,
        undefined,
        "Failed to load approval detail",
      );
    },

    approveApproval(
      approvalId: string,
      expectedActionHash: string,
      reason?: string,
    ): Promise<ApprovalItem> {
      const cleaned = expectedActionHash?.trim() ?? "";
      if (!isValidActionHash(cleaned)) {
        return Promise.reject(
          new DesktopApiError(
            400,
            "INVALID_ACTION_HASH",
            "Approval requires an exact 64-character SHA-256 expected_action_hash.",
          ),
        );
      }
      return authedJson<ApprovalItem>(
        "POST",
        `/approvals/${encodeURIComponent(approvalId)}/approve`,
        {
          expected_action_hash: cleaned,
          ...(reason?.trim() ? { reason: reason.trim() } : {}),
        },
        "Failed to approve action",
      );
    },

    rejectApproval(approvalId: string, reason?: string): Promise<ApprovalItem> {
      return authedJson<ApprovalItem>(
        "POST",
        `/approvals/${encodeURIComponent(approvalId)}/reject`,
        reason?.trim() ? { reason: reason.trim() } : {},
        "Failed to reject action",
      );
    },

    cancelApproval(approvalId: string, reason?: string): Promise<ApprovalItem> {
      return authedJson<ApprovalItem>(
        "POST",
        `/approvals/${encodeURIComponent(approvalId)}/cancel`,
        reason?.trim() ? { reason: reason.trim() } : {},
        "Failed to cancel approval",
      );
    },
  };
}

export type DesktopApiClient = ReturnType<typeof createDesktopApiClient>;
