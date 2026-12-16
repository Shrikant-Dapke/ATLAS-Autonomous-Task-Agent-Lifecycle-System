import type {
  ApiErrorEnvelope,
  RegisterWorkspaceRequest,
  WorkspaceAccessMode,
  WorkspaceItem,
} from "@atlas/shared-types";
import type {
  DesktopApiRequest,
  DesktopApiResponse,
  DesktopBridge,
  DesktopBridgeStatus,
} from "../../preload/index";

export type DesktopRequestFn = (req: DesktopApiRequest) => Promise<DesktopApiResponse>;
export type DesktopBridgeControlApi = DesktopBridge["bridge"];

export const DISCONNECTED_BRIDGE_STATUS: DesktopBridgeStatus = {
  state: "disconnected",
  deviceId: null,
  connectedAt: null,
  lastHeartbeatAt: null,
  activeExecutionsCount: 0,
  lastError: null,
};

function parseJson<T>(bodyText: string): T | null {
  if (!bodyText) return null;
  try {
    return JSON.parse(bodyText) as T;
  } catch {
    return null;
  }
}

function extractApiError(res: DesktopApiResponse, fallback: string): string {
  const parsed = parseJson<ApiErrorEnvelope>(res.bodyText);
  if (parsed && "error" in parsed && parsed.error?.message) {
    return parsed.error.message;
  }
  return `${fallback} (HTTP ${res.status})`;
}

export async function fetchAuthorizedWorkspaces(params: {
  accessToken: string;
  requestFn: DesktopRequestFn;
}): Promise<{ ok: true; workspaces: WorkspaceItem[] } | { ok: false; errorMessage: string }> {
  try {
    const res = await params.requestFn({
      method: "GET",
      path: "/workspaces",
      headers: {
        authorization: `Bearer ${params.accessToken}`,
        accept: "application/json",
      },
    });
    const parsed = parseJson<WorkspaceItem[] | ApiErrorEnvelope>(res.bodyText);
    if (!res.ok || !Array.isArray(parsed)) {
      return {
        ok: false,
        errorMessage: extractApiError(res, "Failed to load authorized workspaces"),
      };
    }
    return { ok: true, workspaces: parsed };
  } catch (err) {
    return {
      ok: false,
      errorMessage:
        err instanceof Error ? err.message : "Failed to load authorized workspaces",
    };
  }
}

export async function authorizeLocalWorkspace(params: {
  accessToken: string;
  deviceId: string;
  accessMode: WorkspaceAccessMode;
  bridgeApi: DesktopBridgeControlApi;
  requestFn: DesktopRequestFn;
}): Promise<
  | { status: "cancelled" }
  | { status: "authorized"; workspace: WorkspaceItem }
  | { status: "error"; errorMessage: string }
> {
  let picked;
  try {
    picked = await params.bridgeApi.pickWorkspaceDirectory(params.accessMode);
  } catch (err) {
    return {
      status: "error",
      errorMessage:
        err instanceof Error ? err.message : "Failed to select local workspace directory",
    };
  }

  if (!picked) {
    return { status: "cancelled" };
  }

  const rollbackLocal = async () => {
    try {
      await params.bridgeApi.removeLocalWorkspace(picked.rootPathHash);
    } catch {
      // Best-effort local rollback; caller still receives backend registration failure.
    }
  };

  try {
    const payload: RegisterWorkspaceRequest = {
      device_id: params.deviceId,
      label: picked.label,
      root_path_hash: picked.rootPathHash,
      display_path: picked.displayPath,
      access_mode: picked.accessMode,
    };
    const res = await params.requestFn({
      method: "POST",
      path: "/workspaces",
      headers: {
        authorization: `Bearer ${params.accessToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(payload),
    });
    const parsed = parseJson<WorkspaceItem | ApiErrorEnvelope>(res.bodyText);
    if (!res.ok || !parsed || "error" in parsed) {
      await rollbackLocal();
      return {
        status: "error",
        errorMessage: extractApiError(res, "Failed to register workspace with backend"),
      };
    }
    return { status: "authorized", workspace: parsed };
  } catch (err) {
    await rollbackLocal();
    return {
      status: "error",
      errorMessage:
        err instanceof Error ? err.message : "Failed to register workspace with backend",
    };
  }
}

export async function revokeAuthorizedWorkspace(params: {
  accessToken: string;
  workspace: WorkspaceItem;
  bridgeApi: DesktopBridgeControlApi;
  requestFn: DesktopRequestFn;
}): Promise<{ ok: true } | { ok: false; errorMessage: string }> {
  try {
    const res = await params.requestFn({
      method: "DELETE",
      path: `/workspaces/${params.workspace.id}`,
      headers: {
        authorization: `Bearer ${params.accessToken}`,
        accept: "application/json",
      },
    });
    const parsed = parseJson<WorkspaceItem | ApiErrorEnvelope>(res.bodyText);
    if (!res.ok || !parsed || "error" in parsed) {
      return {
        ok: false,
        errorMessage: extractApiError(res, "Failed to revoke workspace authorization"),
      };
    }
    await params.bridgeApi.removeLocalWorkspace(params.workspace.root_path_hash);
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      errorMessage:
        err instanceof Error ? err.message : "Failed to revoke workspace authorization",
    };
  }
}
