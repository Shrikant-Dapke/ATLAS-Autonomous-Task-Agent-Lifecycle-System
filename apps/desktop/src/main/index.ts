import { app, BrowserWindow, ipcMain, shell } from "electron";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  API_REQUEST_TIMEOUT_MS,
  ApiProxyRequestInput,
  buildValidatedApiUrl,
  DESKTOP_TRANSPORT_VALUE,
  getSecureWebPreferences,
  isAllowedExternalUrl,
  isAllowedNavigationUrl,
  isTrustedSenderFrameUrl,
  MAX_API_RESPONSE_BYTES,
  validateApiRequest,
} from "./window-security";

const API_BASE_URL = process.env.ATLAS_API_BASE_URL ?? "http://localhost:8000/api/v1";
const RENDERER_FILE_PATH = path.join(__dirname, "../renderer/index.html");
const RENDERER_FILE_URL = pathToFileURL(RENDERER_FILE_PATH).href;
const DEV_URL = !app.isPackaged ? process.env.ELECTRON_RENDERER_URL : undefined;
const DEV_ORIGIN = DEV_URL ? new URL(DEV_URL).origin : undefined;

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
    const targetUrl = buildValidatedApiUrl(API_BASE_URL, validated.path);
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
