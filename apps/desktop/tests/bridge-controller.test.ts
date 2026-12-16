import { describe, expect, it, vi } from "vitest";
import {
  DISCONNECTED_BRIDGE_STATUS,
  authorizeLocalWorkspace,
  fetchAuthorizedWorkspaces,
  revokeAuthorizedWorkspace,
} from "../src/renderer/src/bridge-controller";
import type { DesktopBridgeControlApi } from "../src/renderer/src/bridge-controller";

function makeBridgeApiMock(overrides: Partial<DesktopBridgeControlApi> = {}): DesktopBridgeControlApi {
  return {
    getStatus: vi.fn().mockResolvedValue(DISCONNECTED_BRIDGE_STATUS),
    connect: vi.fn().mockResolvedValue({ ...DISCONNECTED_BRIDGE_STATUS, state: "connected", deviceId: "dev-1" }),
    disconnect: vi.fn().mockResolvedValue(undefined),
    onStatusChange: vi.fn().mockReturnValue(() => undefined),
    pickWorkspaceDirectory: vi.fn().mockResolvedValue(null),
    listLocalWorkspaces: vi.fn().mockResolvedValue([]),
    removeLocalWorkspace: vi.fn().mockResolvedValue(true),
    clearLocalWorkspaces: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

describe("Desktop bridge renderer controller", () => {
  it("loads authorized workspaces and surfaces API error envelopes", async () => {
    const okReq = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      bodyText: JSON.stringify([
        {
          id: "ws-1",
          user_id: "u-1",
          device_id: "dev-1",
          label: "Repo",
          root_path_hash: "a".repeat(64),
          display_path: "D:/Repo",
          access_mode: "read_only",
          is_active: true,
          created_at: "2026-01-01T00:00:00Z",
        },
      ]),
    });

    const loaded = await fetchAuthorizedWorkspaces({ accessToken: "tok-1", requestFn: okReq });
    expect(loaded.ok).toBe(true);
    if (loaded.ok) {
      expect(loaded.workspaces).toHaveLength(1);
      expect(loaded.workspaces[0]?.label).toBe("Repo");
    }

    const failReq = vi.fn().mockResolvedValue({
      ok: false,
      status: 403,
      bodyText: JSON.stringify({
        error: { code: "INSUFFICIENT_PERMISSIONS", message: "Workspaces permission denied", request_id: "r1" },
      }),
    });
    const failed = await fetchAuthorizedWorkspaces({ accessToken: "tok-1", requestFn: failReq });
    expect(failed).toEqual({ ok: false, errorMessage: "Workspaces permission denied" });
  });

  it("handles cancelled directory selection without backend calls", async () => {
    const bridgeApi = makeBridgeApiMock({
      pickWorkspaceDirectory: vi.fn().mockResolvedValue(null),
    });
    const requestFn = vi.fn();

    const res = await authorizeLocalWorkspace({
      accessToken: "tok-1",
      deviceId: "dev-1",
      accessMode: "read_only",
      bridgeApi,
      requestFn,
    });

    expect(res).toEqual({ status: "cancelled" });
    expect(requestFn).not.toHaveBeenCalled();
    expect(bridgeApi.removeLocalWorkspace).not.toHaveBeenCalled();
  });

  it("synchronizes explicitly chosen accessMode with backend POST /workspaces", async () => {
    const picked = {
      label: "Project",
      displayPath: "D:/Project",
      rootPathHash: "b".repeat(64),
      accessMode: "read_write" as const,
    };
    const bridgeApi = makeBridgeApiMock({
      pickWorkspaceDirectory: vi.fn().mockResolvedValue(picked),
    });
    const createdWorkspace = {
      id: "ws-rw",
      user_id: "u-1",
      device_id: "dev-1",
      label: "Project",
      root_path_hash: "b".repeat(64),
      display_path: "D:/Project",
      access_mode: "read_write",
      is_active: true,
      created_at: "2026-01-01T00:00:00Z",
    };
    const requestFn = vi.fn().mockResolvedValue({
      ok: true,
      status: 201,
      bodyText: JSON.stringify(createdWorkspace),
    });

    const res = await authorizeLocalWorkspace({
      accessToken: "tok-1",
      deviceId: "dev-1",
      accessMode: "read_write",
      bridgeApi,
      requestFn,
    });

    expect(bridgeApi.pickWorkspaceDirectory).toHaveBeenCalledWith("read_write");
    expect(requestFn).toHaveBeenCalledWith({
      method: "POST",
      path: "/workspaces",
      headers: {
        authorization: "Bearer tok-1",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        device_id: "dev-1",
        label: "Project",
        root_path_hash: "b".repeat(64),
        display_path: "D:/Project",
        access_mode: "read_write",
      }),
    });
    expect(res).toEqual({ status: "authorized", workspace: createdWorkspace });
    expect(bridgeApi.removeLocalWorkspace).not.toHaveBeenCalled();
  });

  it("rolls back local WorkspaceRegistry when backend workspace registration fails", async () => {
    const hash = "c".repeat(64);
    const bridgeApi = makeBridgeApiMock({
      pickWorkspaceDirectory: vi.fn().mockResolvedValue({
        label: "Rollback",
        displayPath: "D:/Rollback",
        rootPathHash: hash,
        accessMode: "read_only",
      }),
    });
    const requestFn = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
      bodyText: JSON.stringify({
        error: { code: "INTERNAL_ERROR", message: "DB write failed", request_id: "r-500" },
      }),
    });

    const res = await authorizeLocalWorkspace({
      accessToken: "tok-1",
      deviceId: "dev-1",
      accessMode: "read_only",
      bridgeApi,
      requestFn,
    });

    expect(res).toEqual({ status: "error", errorMessage: "DB write failed" });
    expect(bridgeApi.removeLocalWorkspace).toHaveBeenCalledWith(hash);
  });

  it("rolls back local WorkspaceRegistry when backend request throws", async () => {
    const hash = "d".repeat(64);
    const bridgeApi = makeBridgeApiMock({
      pickWorkspaceDirectory: vi.fn().mockResolvedValue({
        label: "NetworkErr",
        displayPath: "D:/NetworkErr",
        rootPathHash: hash,
        accessMode: "read_only",
      }),
    });
    const requestFn = vi.fn().mockRejectedValue(new Error("Backend offline"));

    const res = await authorizeLocalWorkspace({
      accessToken: "tok-1",
      deviceId: "dev-1",
      accessMode: "read_only",
      bridgeApi,
      requestFn,
    });

    expect(res).toEqual({ status: "error", errorMessage: "Backend offline" });
    expect(bridgeApi.removeLocalWorkspace).toHaveBeenCalledWith(hash);
  });

  it("revokes workspace on backend before evicting from local WorkspaceRegistry", async () => {
    const hash = "e".repeat(64);
    const ws = {
      id: "ws-del",
      user_id: "u-1",
      device_id: "dev-1",
      label: "Temp",
      root_path_hash: hash,
      display_path: "D:/Temp",
      access_mode: "read_only",
      is_active: true,
      created_at: "2026-01-01T00:00:00Z",
    };

    const bridgeApi = makeBridgeApiMock();
    const failReq = vi.fn().mockResolvedValue({
      ok: false,
      status: 404,
      bodyText: JSON.stringify({
        error: { code: "WORKSPACE_NOT_FOUND", message: "Workspace not found", request_id: "r404" },
      }),
    });
    const failed = await revokeAuthorizedWorkspace({
      accessToken: "tok-1",
      workspace: ws,
      bridgeApi,
      requestFn: failReq,
    });
    expect(failed).toEqual({ ok: false, errorMessage: "Workspace not found" });
    expect(bridgeApi.removeLocalWorkspace).not.toHaveBeenCalled();

    const okReq = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      bodyText: JSON.stringify({ ...ws, is_active: false }),
    });
    const okRes = await revokeAuthorizedWorkspace({
      accessToken: "tok-1",
      workspace: ws,
      bridgeApi,
      requestFn: okReq,
    });
    expect(okRes).toEqual({ ok: true });
    expect(okReq).toHaveBeenCalledWith({
      method: "DELETE",
      path: "/workspaces/ws-del",
      headers: {
        authorization: "Bearer tok-1",
        accept: "application/json",
      },
    });
    expect(bridgeApi.removeLocalWorkspace).toHaveBeenCalledWith(hash);
  });
});
