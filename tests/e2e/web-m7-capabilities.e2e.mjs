import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..", "..");
const BACKEND_DIR = path.join(ROOT_DIR, "apps", "backend");
const WEB_DIR = path.join(ROOT_DIR, "apps", "web");

const API_PORT = 8017;
const WEB_PORT = 3017;
const BASE_URL = `http://127.0.0.1:${WEB_PORT}`;

const VIEWPORTS = [
  { name: "desktop-1440", width: 1440, height: 900 },
  { name: "laptop-1280", width: 1280, height: 800 },
  { name: "tablet-768", width: 768, height: 1024 },
  { name: "mobile-390", width: 390, height: 844 },
];

function findChromiumExecutable() {
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH) {
    return process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  }
  const localAppData = process.env.LOCALAPPDATA;
  if (localAppData) {
    const msPlaywrightDir = path.join(localAppData, "ms-playwright");
    if (fs.existsSync(msPlaywrightDir)) {
      const entries = fs
        .readdirSync(msPlaywrightDir)
        .filter((d) => d.startsWith("chromium-"))
        .sort()
        .reverse();
      for (const entry of entries) {
        for (const rel of [
          path.join(entry, "chrome-win64", "chrome.exe"),
          path.join(entry, "chrome-win", "chrome.exe"),
        ]) {
          const candidate = path.join(msPlaywrightDir, rel);
          if (fs.existsSync(candidate)) return candidate;
        }
      }
    }
  }
  throw new Error("Unable to locate local Playwright Chromium executable.");
}

async function waitForHttp(url, timeoutMs = 45_000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.status < 500) return res;
    } catch (err) {
      lastErr = err;
    }
    await delay(250);
  }
  throw new Error(`Timed out waiting for ${url}: ${String(lastErr)}`);
}

function killProcessTree(child) {
  if (!child || child.pid === undefined || child.killed) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    if (process.platform === "win32") {
      const killer = spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
        stdio: "ignore",
      });
      killer.on("exit", () => resolve());
      killer.on("error", () => resolve());
    } else {
      child.kill("SIGTERM");
      setTimeout(resolve, 500);
    }
  });
}

function buildNextApp(apiPort) {
  const nextBin = path.join(WEB_DIR, "node_modules", "next", "dist", "bin", "next");
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [nextBin, "build"], {
      cwd: WEB_DIR,
      env: {
        ...process.env,
        ATLAS_INTERNAL_API_BASE_URL: `http://127.0.0.1:${apiPort}/api/v1`,
      },
      stdio: "inherit",
      shell: false,
    });
    proc.on("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`next build exited with code ${code}`));
    });
    proc.on("error", reject);
  });
}

function startBackend(apiPort) {
  return spawn(
    "uv",
    [
      "run",
      "--directory",
      BACKEND_DIR,
      "uvicorn",
      "atlas.main:app",
      "--host",
      "127.0.0.1",
      "--port",
      String(apiPort),
    ],
    {
      cwd: ROOT_DIR,
      env: {
        ...process.env,
        APP_ENV: "test",
        RATE_LIMIT_ENABLED: "false",
        EMAIL_PROVIDER: "mock",
        CORS_ORIGINS: JSON.stringify([
          `http://127.0.0.1:${WEB_PORT}`,
          `http://localhost:${WEB_PORT}`,
        ]),
        NO_PROXY: "127.0.0.1,localhost",
        no_proxy: "127.0.0.1,localhost",
      },
      stdio: ["ignore", "pipe", "pipe"],
      shell: false,
    },
  );
}

function startNextServer(port, apiPort) {
  const nextBin = path.join(WEB_DIR, "node_modules", "next", "dist", "bin", "next");
  return spawn(
    process.execPath,
    [nextBin, "start", "--hostname", "127.0.0.1", "--port", String(port)],
    {
      cwd: WEB_DIR,
      env: {
        ...process.env,
        ATLAS_INTERNAL_API_BASE_URL: `http://127.0.0.1:${apiPort}/api/v1`,
        NO_PROXY: "127.0.0.1,localhost",
        no_proxy: "127.0.0.1,localhost",
        NODE_ENV: "production",
      },
      stdio: ["ignore", "pipe", "pipe"],
      shell: false,
    },
  );
}

async function grantSuperAdmin(email) {
  const pyCode = [
    "import asyncio, sqlalchemy as sa",
    "from atlas.auth.models import User",
    "from atlas.core.config import Settings",
    "from atlas.db.session import create_engine, create_session_factory",
    "from atlas.rbac.models import Role, UserRole",
    "from atlas.rbac.permissions import RoleName",
    "from atlas.rbac.service import RBACService",
    "async def main():",
    "  engine = create_engine(Settings().database_url)",
    "  factory = create_session_factory(engine)",
    "  async with factory() as db:",
    "    await RBACService.ensure_seeded(db)",
    `    user = await db.scalar(sa.select(User).where(User.email == ${JSON.stringify(email)}))`,
    "    role = await db.scalar(sa.select(Role).where(Role.name == RoleName.SUPER_ADMIN.value))",
    "    assert user is not None and role is not None",
    "    db.add(UserRole(user_id=user.id, role_id=role.id))",
    "    await db.commit()",
    "  await engine.dispose()",
    "asyncio.run(main())",
  ].join("\n");

  await new Promise((resolve, reject) => {
    const proc = spawn("uv", ["run", "--directory", BACKEND_DIR, "python", "-c", pyCode], {
      cwd: ROOT_DIR,
      stdio: "inherit",
      shell: false,
    });
    proc.on("exit", (code) =>
      code === 0 ? resolve() : reject(new Error(`grantSuperAdmin exited ${code}`)),
    );
    proc.on("error", reject);
  });
}

async function cleanupTestUsers(emails) {
  if (!emails.length) return;
  const pyCode = [
    "import asyncio, json, os, sqlalchemy as sa",
    "from atlas.audit.models import AuditLog",
    "from atlas.auth.models import User",
    "from atlas.core.config import Settings",
    "from atlas.db.session import create_engine, create_session_factory",
    "async def main():",
    "  emails = json.loads(os.environ['ATLAS_E2E_CLEANUP_EMAILS'])",
    "  engine = create_engine(Settings().database_url)",
    "  factory = create_session_factory(engine)",
    "  async with factory() as db:",
    "    uids = (await db.scalars(sa.select(User.id).where(User.email.in_(emails)))).all()",
    "    if uids:",
    "      await db.execute(sa.delete(AuditLog).where(AuditLog.user_id.in_(uids)))",
    "      await db.execute(sa.delete(User).where(User.id.in_(uids)))",
    "      await db.commit()",
    "  await engine.dispose()",
    "asyncio.run(main())",
  ].join("\n");

  await new Promise((resolve) => {
    const proc = spawn("uv", ["run", "--directory", BACKEND_DIR, "python", "-c", pyCode], {
      cwd: ROOT_DIR,
      env: { ...process.env, ATLAS_E2E_CLEANUP_EMAILS: JSON.stringify(emails) },
      stdio: "inherit",
      shell: false,
    });
    proc.on("exit", () => resolve());
    proc.on("error", () => resolve());
  });
}

async function setTheme(page, theme) {
  await page.evaluate((mode) => {
    const root = document.documentElement;
    root.dataset.theme = mode;
    root.classList.toggle("dark", mode === "dark");
    root.classList.toggle("light", mode === "light");
    root.style.colorScheme = mode;
  }, theme);
  await delay(120);
}

async function assertNoHorizontalOverflow(page, label) {
  const overflow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  assert.ok(
    overflow.scrollWidth <= overflow.clientWidth + 1,
    `Horizontal overflow on ${label}: scrollWidth=${overflow.scrollWidth} > clientWidth=${overflow.clientWidth}`,
  );
}

async function run() {
  if (process.env.ATLAS_E2E_SKIP_BUILD !== "1") {
    console.log("[m7-capabilities-e2e] Building Next.js production app...");
    await buildNextApp(API_PORT);
  }

  const backendProc = startBackend(API_PORT);
  const webProc = startNextServer(WEB_PORT, API_PORT);
  let browser = null;
  const createdEmails = [];

  try {
    await waitForHttp(`http://127.0.0.1:${API_PORT}/api/v1/health`, 60_000);
    await waitForHttp(`${BASE_URL}/login`, 60_000);

    const userEmail = `m7-cap-user-${Date.now()}@example.com`;
    const adminEmail = `m7-cap-admin-${Date.now()}@example.com`;
    const password = "StrongPassword123!";
    createdEmails.push(userEmail, adminEmail);

    // Seed standard user device & workspace via API so UI exercises real DB records.
    const regRes = await fetch(`http://127.0.0.1:${API_PORT}/api/v1/auth/desktop/register`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-ATLAS-Desktop-Client": "electron-ipc",
      },
      body: JSON.stringify({ email: userEmail, password, full_name: "Cap User" }),
    });
    const regText = await regRes.text();
    assert.equal(regRes.status, 201, `Seed register failed: ${regText}`);
    const userToken = JSON.parse(regText).access_token;

    const { publicKey } = crypto.generateKeyPairSync("ed25519");
    const spki = publicKey.export({ type: "spki", format: "der" });
    const pubBase64 = spki.subarray(12).toString("base64");
    const devRes = await fetch(`http://127.0.0.1:${API_PORT}/api/v1/devices`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${userToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "E2E Workstation",
        platform: "windows",
        public_key: pubBase64,
      }),
    });
    const devText = await devRes.text();
    assert.equal(devRes.status, 201, `Enroll device failed: ${devText}`);
    const device = JSON.parse(devText);

    const wsRes = await fetch(`http://127.0.0.1:${API_PORT}/api/v1/workspaces`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${userToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        device_id: device.id,
        label: "E2E Workspace",
        root_path_hash: "d".repeat(64),
        display_path: "C:\\e2e\\workspace",
        access_mode: "read_only",
      }),
    });
    const wsText = await wsRes.text();
    assert.equal(wsRes.status, 201, `Register workspace failed: ${wsText}`);

    // Seed SUPER_ADMIN user for tools:manage toggle verification.
    const adminRegRes = await fetch(`http://127.0.0.1:${API_PORT}/api/v1/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: adminEmail, password, full_name: "Cap Admin" }),
    });
    assert.equal(adminRegRes.status, 201);
    await grantSuperAdmin(adminEmail);

    browser = await chromium.launch({
      executablePath: findChromiumExecutable(),
      headless: true,
    });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();

    const consoleErrors = [];
    const pageErrors = [];
    const unexpectedHttp = [];
    page.on("response", (res) => {
      if (res.status() >= 400) {
        const pathname = new URL(res.url()).pathname;
        const ok401 = res.status() === 401 && pathname === "/api/v1/auth/refresh";
        const ok404 = res.status() === 404 && pathname === "/favicon.ico";
        if (!ok401 && !ok404) unexpectedHttp.push(`${res.status()} ${pathname}`);
      }
    });
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        const loc = msg.location()?.url || "";
        const txt = msg.text();
        if (!(loc.includes("/api/v1/auth/refresh") && txt.includes("401")) && !loc.includes("favicon.ico")) {
          consoleErrors.push(`${txt} (${loc})`);
        }
      }
    });
    page.on("pageerror", (err) => pageErrors.push(err.message));

    // 1. Standard user signs in -> navigates to /capabilities via AppShell.
    await page.goto(`${BASE_URL}/login`, { waitUntil: "networkidle" });
    await page.getByLabel("Email").fill(userEmail);
    await page.getByLabel("Password", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Sign In", exact: true }).click();
    await page.waitForURL("**/dashboard", { timeout: 30_000 });

    await page.getByRole("link", { name: "Capabilities" }).first().click();
    await page.waitForURL("**/capabilities", { timeout: 15_000 });

    // Confirm canonical tools load & ZERO Enable/Disable buttons for standard user.
    await page.getByText("10/10").waitFor({ timeout: 15_000 });
    assert.equal(await page.getByRole("button", { name: /^Disable$/i }).count(), 0);

    // Open tool detail drawer.
    await page.getByRole("button", { name: "Inspect" }).first().click();
    const drawer = page.getByRole("dialog");
    await drawer.waitFor({ timeout: 10_000 });
    await drawer.getByText(/Read-only view/i).waitFor({ timeout: 5_000 });
    await drawer.getByRole("button", { name: "Close tool details" }).click();

    // Responsive + Dark/Light overflow audit.
    for (const theme of ["dark", "light"]) {
      await setTheme(page, theme);
      for (const vp of VIEWPORTS) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await delay(80);
        await assertNoHorizontalOverflow(page, `/capabilities ${theme} ${vp.name}`);
      }
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await setTheme(page, "dark");

    // 2. Workspaces tab -> remove authorized workspace.
    await page.getByRole("tab", { name: /Authorized Workspaces/i }).click();
    await page.getByText("E2E Workspace").waitFor({ timeout: 15_000 });
    await page.getByRole("button", { name: "Remove Access" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Remove Access" }).click();
    await page.getByText("No authorized workspaces").waitFor({ timeout: 15_000 });

    // 3. Devices tab -> revoke paired device.
    await page.getByRole("tab", { name: /Paired Devices/i }).click();
    await page.getByText("E2E Workstation").waitFor({ timeout: 15_000 });
    await page.getByRole("button", { name: "Revoke Device" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Revoke Device" }).click();
    await page.getByRole("dialog").waitFor({ state: "detached", timeout: 15_000 });
    await page.getByText(/Revoked:/i).waitFor({ timeout: 15_000 });
    assert.equal(await page.getByRole("button", { name: "Revoke Device" }).count(), 0);

    // 4. Sign out and verify SUPER_ADMIN can disable & re-enable a tool cleanly.
    await page.getByRole("button", { name: "Sign Out" }).first().click();
    await page.waitForURL(
      (url) => url.pathname === "/" || url.pathname === "/login",
      { timeout: 15_000 },
    );

    await page.goto(`${BASE_URL}/login`, { waitUntil: "networkidle" });
    await page.getByLabel("Email").fill(adminEmail);
    await page.getByLabel("Password", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Sign In", exact: true }).click();
    await page.waitForURL("**/dashboard", { timeout: 30_000 });

    await page.goto(`${BASE_URL}/capabilities`, { waitUntil: "networkidle" });
    await page.getByText("10/10").waitFor({ timeout: 15_000 });
    await page.getByRole("button", { name: "Disable", exact: true }).first().click();
    await page.getByRole("dialog").getByRole("button", { name: "Disable Tool" }).click();
    await page.getByText("9/10").waitFor({ timeout: 15_000 });

    await page.getByRole("button", { name: "Enable", exact: true }).first().click();
    await page.getByRole("dialog").getByRole("button", { name: "Enable Tool" }).click();
    await page.getByText("10/10").waitFor({ timeout: 15_000 });

    // Storage & error hygiene assertions.
    const storage = await page.evaluate(() => ({
      local: window.localStorage.length,
      session: window.sessionStorage.length,
    }));
    assert.equal(storage.local, 0, "localStorage must remain empty");
    assert.equal(storage.session, 0, "sessionStorage must remain empty");
    assert.equal(pageErrors.length, 0, `Page errors: ${pageErrors.join("; ")}`);
    assert.equal(unexpectedHttp.length, 0, `Unexpected HTTP: ${unexpectedHttp.join("; ")}`);
    assert.equal(consoleErrors.length, 0, `Console errors: ${consoleErrors.join("; ")}`);

    console.log("[PASS] M7 Wave 5b Capabilities Hub E2E suite passed (tools, drawer, RBAC, devices, workspaces, 4-viewport dark/light).");
  } finally {
    if (browser) await browser.close();
    await killProcessTree(webProc);
    await killProcessTree(backendProc);
    await cleanupTestUsers(createdEmails);
  }
}

run().catch((err) => {
  console.error("[m7-capabilities-e2e] FAIL:", err);
  process.exit(1);
});
