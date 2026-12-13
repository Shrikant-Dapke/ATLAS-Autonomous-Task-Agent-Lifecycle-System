import { contextBridge, ipcRenderer } from "electron";

export interface DesktopAppInfo {
  name: string;
  version: string;
  platform: string;
  apiBaseUrl: string;
}

const atlasDesktopApi = {
  getAppInfo: (): Promise<DesktopAppInfo> => ipcRenderer.invoke("atlas:get-app-info"),
  openExternal: (url: string): Promise<void> => ipcRenderer.invoke("atlas:open-external", url),
};

contextBridge.exposeInMainWorld("atlasDesktop", atlasDesktopApi);
