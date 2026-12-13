import { app, BrowserWindow, ipcMain, shell } from "electron";
import path from "node:path";
import { getSecureWebPreferences, isAllowedExternalUrl } from "./window-security";

function createMainWindow(): BrowserWindow {
  const preloadPath = path.join(__dirname, "../preload/index.js");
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

  const devUrl = process.env.ELECTRON_RENDERER_URL;
  if (devUrl) {
    void mainWindow.loadURL(devUrl);
  } else {
    void mainWindow.loadFile(path.join(__dirname, "../renderer/index.html"));
  }

  return mainWindow;
}

app.whenReady().then(() => {
  ipcMain.handle("atlas:get-app-info", () => ({
    name: app.getName(),
    version: app.getVersion(),
    platform: process.platform,
    apiBaseUrl: process.env.ATLAS_API_BASE_URL ?? "http://localhost:8000/api/v1",
  }));

  ipcMain.handle("atlas:open-external", (_event, url: string) => {
    if (!isAllowedExternalUrl(url)) {
      throw new Error("Blocked disallowed external URL");
    }
    return shell.openExternal(url);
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
