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

export interface DesktopBridge {
  getAppInfo: () => Promise<DesktopAppInfo>;
  openExternal: (url: string) => Promise<void>;
  apiRequest: (request: DesktopApiRequest) => Promise<DesktopApiResponse>;
}

const atlasDesktopApi: DesktopBridge = {
  getAppInfo: () => ipcRenderer.invoke("atlas:get-app-info"),
  openExternal: (url: string) => ipcRenderer.invoke("atlas:open-external", url),
  apiRequest: (request: DesktopApiRequest) => ipcRenderer.invoke("atlas:api-request", request),
};

contextBridge.exposeInMainWorld("atlasDesktop", atlasDesktopApi);
