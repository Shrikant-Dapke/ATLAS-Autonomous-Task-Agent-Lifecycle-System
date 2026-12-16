import { contextBridge, ipcRenderer } from "electron";

export interface DesktopAppInfo {
  name: string;
  version: string;
  platform: string;
  apiBaseUrl: string;
}

export interface DesktopApiRequest {
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  path: string;
  headers?: Record<string, string>;
  body?: string;
}

export interface DesktopApiResponse {
  status: number;
  ok: boolean;
  bodyText: string;
}

export interface DesktopBridgeStatus {
  state: "disconnected" | "connecting" | "authenticating" | "connected" | "reconnecting" | "error";
  deviceId: string | null;
  connectedAt: string | null;
  lastHeartbeatAt: string | null;
  activeExecutionsCount: number;
  lastError: string | null;
}

export type WorkspaceAccessMode = "read_only" | "read_write";

export interface PickedWorkspaceSummary {
  label: string;
  displayPath: string;
  rootPathHash: string;
  accessMode: WorkspaceAccessMode;
}

export interface DesktopBridge {
  getAppInfo: () => Promise<DesktopAppInfo>;
  openExternal: (url: string) => Promise<void>;
  apiRequest: (request: DesktopApiRequest) => Promise<DesktopApiResponse>;
  bridge: {
    getStatus: () => Promise<DesktopBridgeStatus>;
    connect: (accessToken: string) => Promise<DesktopBridgeStatus>;
    disconnect: () => Promise<void>;
    onStatusChange: (listener: (status: DesktopBridgeStatus) => void) => () => void;
    pickWorkspaceDirectory: (
      accessMode?: WorkspaceAccessMode,
    ) => Promise<PickedWorkspaceSummary | null>;
    listLocalWorkspaces: () => Promise<PickedWorkspaceSummary[]>;
    removeLocalWorkspace: (rootPathHash: string) => Promise<boolean>;
    clearLocalWorkspaces: () => Promise<void>;
  };
}

const atlasDesktopApi: DesktopBridge = {
  getAppInfo: () => ipcRenderer.invoke("atlas:get-app-info"),
  openExternal: (url: string) => ipcRenderer.invoke("atlas:open-external", url),
  apiRequest: (request: DesktopApiRequest) => ipcRenderer.invoke("atlas:api-request", request),
  bridge: {
    getStatus: () => ipcRenderer.invoke("atlas:bridge-get-status"),
    connect: (accessToken: string) => ipcRenderer.invoke("atlas:bridge-connect", accessToken),
    disconnect: () => ipcRenderer.invoke("atlas:bridge-disconnect"),
    onStatusChange: (listener: (status: DesktopBridgeStatus) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, status: DesktopBridgeStatus) => {
        listener(status);
      };
      ipcRenderer.on("atlas:bridge-status-changed", handler);
      return () => {
        ipcRenderer.removeListener("atlas:bridge-status-changed", handler);
      };
    },
    pickWorkspaceDirectory: (accessMode?: WorkspaceAccessMode) =>
      ipcRenderer.invoke("atlas:workspace-pick-directory", accessMode),
    listLocalWorkspaces: () => ipcRenderer.invoke("atlas:workspace-list-local"),
    removeLocalWorkspace: (rootPathHash: string) =>
      ipcRenderer.invoke("atlas:workspace-remove-local", rootPathHash),
    clearLocalWorkspaces: () => ipcRenderer.invoke("atlas:workspace-clear-local"),
  },
};

contextBridge.exposeInMainWorld("atlasDesktop", atlasDesktopApi);
