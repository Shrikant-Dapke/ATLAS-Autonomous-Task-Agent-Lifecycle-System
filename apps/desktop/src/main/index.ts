import { app, BrowserWindow, ipcMain, shell } from "electron";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  API_REQUEST_TIMEOUT_MS,
  ApiProxyRequestInput,
  buildValidatedApiUrl,
  getSecureWebPreferences,
  isAllowedExternalUrl,
  isAllowedNavigationUrl,
  validateApiRequest,
} from "./window-security";

const API_BASE_URL = process.env.ATLAS_API_BASE_URL ?? "http://localhost:8000/api/v1";

function createMainWindow(): BrowserWindow {
  const preloadPath = path.join(__dirname, "../preload/index.js");
  const rendererFilePath = path.join(__dirname, "../renderer/index.html");
  const rendererFileUrl = pathToFileURL(rendererFilePath).href;
  const devUrl = process.env.ELECTRON_RENDERER_URL;
  const devOrigin = devUrl ? new URL(devUrl).origin : undefined;

  const mainWindow = new BrowserWindow({
    width: 1120,
    height: 760,
    minWidth: 800,
    minHeight: 600,
    title: "ATLAS Desktop",
    backgroundColor: "#020617",
    webPreferences: getSecureWebPreferences(preloadPath),
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternalUrl(url)) {
      void shell.openExternal(url);
    }
    return { action: "deny" };
  });

  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (!isAllowedNavigationUrl(url, devOrigin, rendererFileUrl)) {
      event.preventDefault();
      if (isAllowedExternalUrl(url)) {
        void shell.openExternal(url);
      }
    }
  });

  if (devUrl) {
    void mainWindow.loadURL(devUrl);
  } else {
    void mainWindow.loadFile(rendererFilePath);
  }

  return mainWindow;
}

app.whenReady().then(() => {
  ipcMain.handle("atlas:get-app-info", () => ({
    name: app.getName(),
    version: app.getVersion(),
    platform: process.platform,
    apiBaseUrl: API_BASE_URL,
  }));

  ipcMain.handle("atlas:open-external", (_event, url: string) => {
    if (!isAllowedExternalUrl(url)) {
      throw new Error("Blocked disallowed external URL");
    }
    return shell.openExternal(url);
  });

  // Distinct Desktop IPC API proxy: no browser cookies sent, strict allowlists & timeout.
  ipcMain.handle("atlas:api-request", async (_event, rawRequest: ApiProxyRequestInput) => {
    const validated = validateApiRequest(rawRequest);
    const targetUrl = buildValidatedApiUrl(API_BASE_URL, validated.path);
    const res = await fetch(targetUrl, {
      method: validated.method,
      headers: validated.headers,
      body: validated.body,
      credentials: "omit",
      redirect: "error",
      signal: AbortSignal.timeout(API_REQUEST_TIMEOUT_MS),
    });
    const bodyText = await res.text();
    return {
      status: res.status,
      ok: res.ok,
      bodyText,
    };
  });

  createMainWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
