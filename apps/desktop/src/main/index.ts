import { app, BrowserWindow, dialog, ipcMain, safeStorage, shell } from "electron";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { loadOrCreateDeviceIdentity } from "./bridge/device-identity";
import { LocalDesktopExecutor } from "./bridge/local-executor";
import { DesktopBridgeStatus, PickedWorkspaceSummary } from "./bridge/protocol";
import { WorkspaceRegistry } from "./bridge/workspace-guard";
import { DesktopBridgeWsClient } from "./bridge/ws-client";
import {
  API_REQUEST_TIMEOUT_MS,
  ApiProxyRequestInput,
  buildInternalMainApiUrl,
  buildValidatedApiUrl,
  DESKTOP_TRANSPORT_VALUE,
  getSecureWebPreferences,
  isAllowedExternalUrl,
  isAllowedNavigationUrl,
  isTrustedSenderFrameUrl,
  MAX_API_RESPONSE_BYTES,
  validateApiRequest,
  validateRootPathHash,
  validateWorkspaceAccessMode,
} from "./window-security";

const API_BASE_URL = process.env.ATLAS_API_BASE_URL ?? "http://localhost:8000/api/v1";
const RENDERER_FILE_PATH = path.join(__dirname, "../renderer/index.html");
const RENDERER_FILE_URL = pathToFileURL(RENDERER_FILE_PATH).href;
const DEV_URL = !app.isPackaged ? process.env.ELECTRON_RENDERER_URL : undefined;
const DEV_ORIGIN = DEV_URL ? new URL(DEV_URL).origin : undefined;

const workspaceRegistry = new WorkspaceRegistry();
const localExecutor = new LocalDesktopExecutor(workspaceRegistry);
let bridgeClient: DesktopBridgeWsClient | null = null;
let mainWindowRef: BrowserWindow | null = null;

function getDisconnectedStatus(): DesktopBridgeStatus {
  return {
    state: "disconnected",
    deviceId: null,
    connectedAt: null,
    lastHeartbeatAt: null,
    activeExecutionsCount: 0,
    lastError: null,
  };
}

function emitBridgeStatus(status: DesktopBridgeStatus): void {
  if (mainWindowRef && !mainWindowRef.isDestroyed()) {
    mainWindowRef.webContents.send("atlas:bridge-status-changed", status);
  }
}

function mapBridgePlatform(): "windows" | "macos" | "linux" {
  if (process.platform === "win32") return "windows";
  if (process.platform === "darwin") return "macos";
  return "linux";
}

async function backendDesktopJson<T>(
  method: "POST" | "GET",
  subPath: "/devices" | "/bridge/ticket",
  accessToken: string,
  bodyObj?: Record<string, unknown>,
): Promise<T> {
  const targetUrl = buildInternalMainApiUrl(API_BASE_URL, subPath);
  const res = await fetch(targetUrl, {
    method,
    headers: {
      authorization: `Bearer ${accessToken}`,
      "content-type": "application/json",
      "X-ATLAS-Desktop-Client": DESKTOP_TRANSPORT_VALUE,
    },
    body: bodyObj ? JSON.stringify(bodyObj) : undefined,
    credentials: "omit",
    redirect: "error",
    signal: AbortSignal.timeout(API_REQUEST_TIMEOUT_MS),
  });
  const text = await readBoundedBodyText(res);
  if (!res.ok) {
    throw new Error(`Desktop backend call failed (${res.status}): ${text}`);
  }
  return JSON.parse(text) as T;
}

async function readBoundedBodyText(res: Response): Promise<string> {
  if (!res.body) {
    const text = await res.text();
    if (Buffer.byteLength(text, "utf8") > MAX_API_RESPONSE_BYTES) {
      throw new Error("API response exceeded maximum allowed size");
    }
    return text;
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_API_RESPONSE_BYTES) {
        await reader.cancel();
        throw new Error("API response exceeded maximum allowed size");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, totalBytes).toString("utf8");
}

function assertTrustedSender(frameUrl: string | undefined): void {
  if (!isTrustedSenderFrameUrl(frameUrl, DEV_ORIGIN, RENDERER_FILE_URL)) {
    throw new Error("Untrusted IPC sender frame");
  }
}

function createMainWindow(): BrowserWindow {
  const preloadPath = path.join(__dirname, "../preload/index.js");

  const mainWindow = new BrowserWindow({
    width: 1200,
    height: 780,
    minWidth: 800,
    minHeight: 600,
    title: "ATLAS Desktop",
    backgroundColor: "#070A10",
    webPreferences: getSecureWebPreferences(preloadPath),
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternalUrl(url)) {
      void shell.openExternal(url);
    }
    return { action: "deny" };
  });

  const guardNavigation = (event: Electron.Event, url: string): void => {
    if (!isAllowedNavigationUrl(url, DEV_ORIGIN, RENDERER_FILE_URL)) {
      event.preventDefault();
      if (isAllowedExternalUrl(url)) {
        void shell.openExternal(url);
      }
    }
  };

  mainWindow.webContents.on("will-navigate", guardNavigation);
  mainWindow.webContents.on("will-redirect", guardNavigation);

  if (DEV_URL) {
    void mainWindow.loadURL(DEV_URL);
  } else {
    void mainWindow.loadFile(RENDERER_FILE_PATH);
  }

  mainWindow.on("closed", () => {
    if (mainWindowRef === mainWindow) {
      mainWindowRef = null;
    }
  });
  mainWindowRef = mainWindow;

  return mainWindow;
}

app.whenReady().then(() => {
  ipcMain.handle("atlas:get-app-info", (event) => {
    assertTrustedSender(event.senderFrame?.url);
    return {
      name: app.getName(),
      version: app.getVersion(),
      platform: process.platform,
      apiBaseUrl: API_BASE_URL,
    };
  });

  ipcMain.handle("atlas:open-external", (event, url: string) => {
    assertTrustedSender(event.senderFrame?.url);
    if (!isAllowedExternalUrl(url)) {
      throw new Error("Blocked disallowed external URL");
    }
    return shell.openExternal(url);
  });

  // Main-process IPC API proxy: no browser cookies sent, strict path/method/size validation.
  // Note: X-ATLAS-Desktop-Client is a transport-identification header injected exclusively by
  // the Electron main process (blocked from renderer headers), NOT cryptographic binary proof.
  ipcMain.handle("atlas:api-request", async (event, rawRequest: ApiProxyRequestInput) => {
    assertTrustedSender(event.senderFrame?.url);
    const validated = validateApiRequest(rawRequest);
    const targetUrl = buildValidatedApiUrl(API_BASE_URL, validated.path, validated.method);
    const res = await fetch(targetUrl, {
      method: validated.method,
      headers: {
        ...validated.headers,
        "X-ATLAS-Desktop-Client": DESKTOP_TRANSPORT_VALUE,
      },
      body: validated.body,
      credentials: "omit",
      redirect: "error",
      signal: AbortSignal.timeout(API_REQUEST_TIMEOUT_MS),
    });
    const bodyText = await readBoundedBodyText(res);
    return {
      status: res.status,
      ok: res.ok,
      bodyText,
    };
  });

  ipcMain.handle("atlas:bridge-get-status", (event): DesktopBridgeStatus => {
    assertTrustedSender(event.senderFrame?.url);
    if (!bridgeClient) {
      return getDisconnectedStatus();
    }
    return bridgeClient.getStatus();
  });

  ipcMain.handle(
    "atlas:bridge-connect",
    async (event, accessToken: string): Promise<DesktopBridgeStatus> => {
      assertTrustedSender(event.senderFrame?.url);
      if (typeof accessToken !== "string" || !accessToken.trim()) {
        throw new Error("Valid access token required to connect desktop bridge.");
      }

      const identity = await loadOrCreateDeviceIdentity(app.getPath("userData"), safeStorage, {
        allowUnencryptedFallback: !app.isPackaged,
      });
      const device = await backendDesktopJson<{ id: string }>(
        "POST",
        "/devices",
        accessToken.trim(),
        {
          name: os.hostname() || "ATLAS Desktop",
          platform: mapBridgePlatform(),
          public_key: identity.publicKeyBase64,
        },
      );

      bridgeClient?.disconnect();
      const baseParsed = new URL(API_BASE_URL);
      const isLocalDev =
        !app.isPackaged &&
        (baseParsed.hostname === "localhost" || baseParsed.hostname === "127.0.0.1");

      const client = new DesktopBridgeWsClient({
        wsBaseUrl: API_BASE_URL,
        requireWss: !isLocalDev,
        deviceId: device.id,
        identity,
        executor: localExecutor,
        onStatusChange: (status) => {
          emitBridgeStatus(status);
        },
        fetchTicket: async () => {
          const resp = await backendDesktopJson<{ ticket: string }>(
            "POST",
            "/bridge/ticket",
            accessToken.trim(),
            { device_id: device.id },
          );
          return resp.ticket;
        },
      });
      bridgeClient = client;
      try {
        await client.connect();
      } catch (err) {
        client.disconnect();
        if (bridgeClient === client) {
          bridgeClient = null;
        }
        const message =
          err instanceof Error ? err.message : "Failed to establish bridge WebSocket connection";
        emitBridgeStatus({
          ...getDisconnectedStatus(),
          state: "error",
          lastError: message,
        });
        throw err;
      }
      const currentStatus = client.getStatus();
      emitBridgeStatus(currentStatus);
      return currentStatus;
    },
  );

  ipcMain.handle("atlas:bridge-disconnect", (event): void => {
    assertTrustedSender(event.senderFrame?.url);
    bridgeClient?.disconnect();
    bridgeClient = null;
    emitBridgeStatus(getDisconnectedStatus());
  });

  ipcMain.handle(
    "atlas:workspace-pick-directory",
    async (event, rawAccessMode?: unknown): Promise<PickedWorkspaceSummary | null> => {
      assertTrustedSender(event.senderFrame?.url);
      const accessMode = validateWorkspaceAccessMode(rawAccessMode);
      const picked = await dialog.showOpenDialog({
        properties: ["openDirectory"],
        title: "Authorize Local Workspace Directory for ATLAS",
      });
      if (picked.canceled || picked.filePaths.length === 0) {
        return null;
      }
      const ws = await workspaceRegistry.registerDirectory(picked.filePaths[0], {
        accessMode,
      });
      return {
        label: ws.label,
        displayPath: ws.displayPath,
        rootPathHash: ws.rootPathHash,
        accessMode: ws.accessMode,
      };
    },
  );

  ipcMain.handle("atlas:workspace-list-local", (event): PickedWorkspaceSummary[] => {
    assertTrustedSender(event.senderFrame?.url);
    return workspaceRegistry.list().map((ws) => ({
      label: ws.label,
      displayPath: ws.displayPath,
      rootPathHash: ws.rootPathHash,
      accessMode: ws.accessMode,
    }));
  });

  ipcMain.handle("atlas:workspace-remove-local", (event, rawHash: unknown): boolean => {
    assertTrustedSender(event.senderFrame?.url);
    const rootPathHash = validateRootPathHash(rawHash);
    return workspaceRegistry.removeByHash(rootPathHash);
  });

  ipcMain.handle("atlas:workspace-clear-local", (event): void => {
    assertTrustedSender(event.senderFrame?.url);
    workspaceRegistry.clear();
  });

  createMainWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
});

app.on("before-quit", () => {
  bridgeClient?.disconnect();
  bridgeClient = null;
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
