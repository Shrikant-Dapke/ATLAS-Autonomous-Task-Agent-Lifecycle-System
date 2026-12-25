import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { _electron as electron } from "playwright-core";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..", "..");
const BACKEND_DIR = path.join(ROOT_DIR, "apps", "backend");
const PACKAGED_EXE = path.join(
  ROOT_DIR,
  "apps",
  "desktop",
  "release",
  "win-unpacked",
  "ATLAS Desktop.exe",
);

async function waitForHttp(url, timeoutMs = 45_000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.status < 500) {
        return res;
      }
    } catch (err) {
      lastErr = err;
    }
    await delay(300);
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

async function main() {
  assert.ok(fs.existsSync(PACKAGED_EXE), `Packaged binary missing: ${PACKAGED_EXE}`);

  const apiPort = 8012;
  const backendProc = spawn(
    "uv",
    ["run", "--directory", BACKEND_DIR, "uvicorn", "atlas.main:app", "--host", "127.0.0.1", "--port", String(apiPort)],
    {
      cwd: ROOT_DIR,
      env: {
        ...process.env,
        APP_ENV: "development",
        RATE_LIMIT_ENABLED: "true",
        RATE_LIMIT_AUTH_REQUESTS: "100",
        EMAIL_PROVIDER: "mock",
        NO_PROXY: "127.0.0.1,localhost",
        no_proxy: "127.0.0.1,localhost",
      },
      stdio: ["ignore", "pipe", "pipe"],
      shell: false,
    },
  );
  let backendLogs = "";
  backendProc.stdout?.on("data", (d) => (backendLogs += d.toString()));
  backendProc.stderr?.on("data", (d) => (backendLogs += d.toString()));

  const email = `electron-e2e-${Date.now()}@example.com`;
  const password = "ElectronPass123!";
  const createdEmails = [email];
  let electronApp = null;

  try {
    await waitForHttp(`http://127.0.0.1:${apiPort}/api/v1/health`, 45_000);

    // Seed user via dedicated desktop register endpoint
    const seedRes = await fetch(`http://127.0.0.1:${apiPort}/api/v1/auth/desktop/register`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-ATLAS-Desktop-Client": "electron-ipc",
      },
      body: JSON.stringify({ email, password, full_name: "Electron E2E" }),
    });
    assert.equal(seedRes.status, 201, `Seed register failed: ${await seedRes.text()}`);

    electronApp = await electron.launch({
      executablePath: PACKAGED_EXE,
      env: {
        ...process.env,
        ATLAS_API_BASE_URL: `http://127.0.0.1:${apiPort}/api/v1`,
        NO_PROXY: "127.0.0.1,localhost",
        no_proxy: "127.0.0.1,localhost",
      },
    });

    const page = await electronApp.firstWindow();
    const pageErrors = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    const initialUrl = page.url();
    assert.ok(initialUrl.startsWith("file:///"), `Expected packaged file:// URL, got ${initialUrl}`);

    // Verify /health and /ready render via main-process IPC despite connect-src 'none'
    await page.getByText(/ATLAS 0\.1\.0 \(ok\)/).waitFor({ timeout: 15_000 });
    await page.getByText(/READY/).waitFor({ timeout: 15_000 });

    // Sign In via desktop IPC (/auth/desktop/login)
    await page.getByPlaceholder("you@example.com").fill(email);
    await page.getByPlaceholder("Password").fill(password);
    await page.getByRole("button", { name: "Sign In" }).click();

    await page.getByText("Signed in via Desktop IPC proxy (token pair held in memory).").waitFor({
      timeout: 15_000,
    });
    await page.getByText(email).waitFor({ timeout: 10_000 });

    // M3 Wave 3: Verify minimal Local Execution Bridge panel renders with disconnected state
    await page.getByRole("heading", { name: "Local Execution Bridge" }).waitFor({ timeout: 10_000 });
    const bridgeState = await page.getByTestId("bridge-status-state").textContent();
    assert.equal(bridgeState?.trim(), "disconnected");

    // Security Probe 6: /bridge/ticket remains blocked from renderer IPC proxy
    const ticketProxyRejected = await page.evaluate(async () => {
      try {
        await window.atlasDesktop.apiRequest({
          method: "POST",
          path: "/bridge/ticket",
          body: "{}",
        });
        return false;
      } catch {
        return true;
      }
    });
    assert.equal(ticketProxyRejected, true, "/bridge/ticket must remain blocked from renderer IPC");

    // Security Probe 7: strict method + exact regex allowlist blocks disallowed routes/methods
    const strictMatrixRejected = await page.evaluate(async () => {
      const blocked = [
        { method: "POST", path: "/dashboard/summary", body: "{}" },
        { method: "PATCH", path: "/users/me/preferences", body: "{}" },
        { method: "POST", path: "/agents", body: "{}" },
        { method: "PATCH", path: "/tools/doc.generate/1.0.0", body: "{}" },
        { method: "GET", path: "/realtime/tickets" },
        { method: "GET", path: "/admin/users" },
        { method: "GET", path: "/tasks/not-a-uuid" },
      ];
      for (const req of blocked) {
        try {
          await window.atlasDesktop.apiRequest(req);
          return false;
        } catch {
          // Expected strict allowlist rejection
        }
      }
      return true;
    });
    assert.equal(
      strictMatrixRejected,
      true,
      "Disallowed HTTP methods and paths must be rejected by strict desktop IPC allowlist",
    );

    // 4-Workspace Live Navigation Probe (URL stays pinned to file:///, zero web storage)
    await page.getByRole("button", { name: "Missions", exact: true }).click();
    await page.getByRole("heading", { name: "Launch Mission" }).waitFor({ timeout: 10_000 });
    await page.getByRole("button", { name: "Approvals", exact: true }).click();
    await page.getByText(/approvals in queue|Select an approval request/i).first().waitFor({ timeout: 10_000 });
    await page.getByRole("button", { name: "Health & Session", exact: true }).click();
    await page.getByText("Security Posture & Diagnostics").waitFor({ timeout: 10_000 });
    await page.getByRole("button", { name: "Bridge", exact: true }).click();
    await page.getByRole("heading", { name: "Local Execution Bridge" }).waitFor({ timeout: 10_000 });
    assert.equal(page.url(), initialUrl, "4-workspace navigation must keep renderer URL pinned");

    const storageCounts = await page.evaluate(() => ({
      local: window.localStorage.length,
      session: window.sessionStorage.length,
    }));
    assert.equal(storageCounts.local, 0, "Desktop localStorage must remain empty");
    assert.equal(storageCounts.session, 0, "Desktop sessionStorage must remain empty");

    // Rotate Token (/auth/desktop/refresh)
    await page.getByRole("button", { name: "Rotate Token" }).click();
    await page.getByText("Desktop session token rotated.").waitFor({ timeout: 15_000 });

    // Security Probe 1: encoded & control-char traversal blocked by pre/post-normalization IPC validation
    const traversalRejected = await page.evaluate(async () => {
      for (const badPath of [
        "/auth/%2e%2e/%2e%2e/admin",
        "/auth/desktop/login\t/../../admin",
      ]) {
        try {
          await window.atlasDesktop.apiRequest({
            method: "GET",
            path: badPath,
          });
          return false;
        } catch {
          // Expected rejection
        }
      }
      return true;
    });
    assert.equal(traversalRejected, true, "IPC encoded and control-char path traversal must reject");

    // Security Probe 2: renderer spoofing transport header rejected
    const spoofRejected = await page.evaluate(async () => {
      try {
        await window.atlasDesktop.apiRequest({
          method: "POST",
          path: "/auth/desktop/login",
          headers: { "x-atlas-desktop-client": "spoof" },
          body: "{}",
        });
        return false;
      } catch {
        return true;
      }
    });
    assert.equal(spoofRejected, true, "Renderer transport header override must reject");

    // Security Probe 3: direct renderer fetch() blocked by connect-src 'none' CSP
    const directFetchBlocked = await page.evaluate(async (port) => {
      try {
        await fetch(`http://127.0.0.1:${port}/api/v1/health`);
        return false;
      } catch {
        return true;
      }
    }, apiPort);
    assert.equal(directFetchBlocked, true, "Direct renderer fetch must be blocked by CSP connect-src 'none'");

    // Security Probe 4: zero cookies persisted in Electron session
    const cookies = await electronApp.evaluate(async ({ session }) =>
      session.defaultSession.cookies.get({}),
    );
    assert.equal(cookies.length, 0, "Electron desktop session must store zero cookies");

    // Sign Out (/auth/desktop/logout)
    await page.getByRole("button", { name: "Sign Out" }).click();
    await page.getByText("Signed out.").waitFor({ timeout: 10_000 });
    await page.getByRole("button", { name: "Sign In" }).waitFor({ timeout: 10_000 });

    // Security Probe 5: window.open and navigation outside packaged renderer are denied
    const popupOpened = await page.evaluate(() => Boolean(window.open("https://example.com")));
    assert.equal(popupOpened, false, "window.open must be denied");

    await page.evaluate(() => {
      window.location.href = "https://example.com";
    });
    await delay(500);
    assert.equal(page.url(), initialUrl, "Main window must stay on packaged renderer file:// URL");

    assert.deepEqual(pageErrors, []);
    console.log(`[PASS] Packaged Windows Electron E2E passed for ${email} (${PACKAGED_EXE})`);
  } catch (err) {
    console.error(`Backend logs:\n${backendLogs}`);
    throw err;
  } finally {
    if (electronApp) await electronApp.close();
    await killProcessTree(backendProc);
    await cleanupTestUsers(createdEmails);
  }
}

await main();
