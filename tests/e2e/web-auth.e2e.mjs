import assert from "node:assert/strict";
import { spawn } from "node:child_process";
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
          if (fs.existsSync(candidate)) {
            return candidate;
          }
        }
      }
    }
  }
  throw new Error("Unable to locate local Playwright Chromium executable.");
}

async function waitForHttp(url, timeoutMs = 45_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.status < 500) {
        return res;
      }
    } catch (err) {
      lastError = err;
    }
    await delay(300);
  }
  throw new Error(`Timed out waiting for ${url}: ${String(lastError)}`);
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

function startBackendServer(port) {
  const proc = spawn(
    "uv",
    ["run", "--directory", BACKEND_DIR, "uvicorn", "atlas.main:app", "--host", "127.0.0.1", "--port", String(port)],
    {
      cwd: ROOT_DIR,
      env: {
        ...process.env,
        APP_ENV: "development",
        RATE_LIMIT_ENABLED: "true",
        RATE_LIMIT_AUTH_REQUESTS: "100",
        EMAIL_PROVIDER: "mock",
        CORS_ORIGINS: JSON.stringify([
          "http://127.0.0.1:3011",
          "http://localhost:3011",
          "http://127.0.0.1:3012",
          "http://localhost:3012",
        ]),
      },
      stdio: ["ignore", "pipe", "pipe"],
      shell: false,
    },
  );
  return proc;
}

function startNextServer(mode, port, apiPort) {
  const nextBin = path.join(WEB_DIR, "node_modules", "next", "dist", "bin", "next");
  const args = [nextBin, mode, "--hostname", "127.0.0.1", "--port", String(port)];
  const proc = spawn(process.execPath, args, {
    cwd: WEB_DIR,
    env: {
      ...process.env,
      ATLAS_INTERNAL_API_BASE_URL: `http://127.0.0.1:${apiPort}/api/v1`,
      NO_PROXY: "127.0.0.1,localhost",
      no_proxy: "127.0.0.1,localhost",
      NODE_ENV: mode === "start" ? "production" : "development",
    },
    stdio: ["ignore", "pipe", "pipe"],
    shell: false,
  });
  return proc;
}

async function runModeSuite(browser, mode, webPort, apiPort, createdEmails) {
  const nextProc = startNextServer(mode, webPort, apiPort);
  let nextLogs = "";
  nextProc.stdout?.on("data", (d) => (nextLogs += d.toString()));
  nextProc.stderr?.on("data", (d) => (nextLogs += d.toString()));

  const baseUrl = `http://127.0.0.1:${webPort}`;
  try {
    await waitForHttp(`${baseUrl}/`, 60_000);
    await waitForHttp(`${baseUrl}/api/v1/health`, 30_000);

    const context = await browser.newContext();
    const page = await context.newPage();

    const pageErrors = [];
    const consoleErrors = [];
    const failedRequests = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("requestfailed", (req) => {
      failedRequests.push(`${req.url()} -> ${req.failure()?.errorText ?? "failed"}`);
    });

    const refreshObservations = [];
    const pendingResponseReads = [];
    let registerResponseJson = null;

    page.on("response", (res) => {
      const url = res.url();
      if (url.endsWith("/api/v1/auth/refresh")) {
        const readTask = (async () => {
          let parsed = null;
          try {
            parsed = await res.json();
          } catch {
            parsed = null;
          }
          refreshObservations.push({ status: res.status(), body: parsed });
        })();
        pendingResponseReads.push(readTask);
      } else if (url.endsWith("/api/v1/auth/register")) {
        const readTask = (async () => {
          try {
            registerResponseJson = await res.json();
          } catch {
            registerResponseJson = null;
          }
        })();
        pendingResponseReads.push(readTask);
      }
    });

    await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
    try {
      await page.getByText("ATLAS (ok)").waitFor({ timeout: 20_000 });
      await page.getByText("READY").waitFor({ timeout: 20_000 });
    } catch (waitErr) {
      const snapshot = await page.evaluate(() => document.body.innerText).catch(() => "");
      console.error("Page snapshot:", snapshot);
      console.error("Page errors:", pageErrors);
      console.error("Console errors:", consoleErrors);
      console.error("Failed requests:", failedRequests);
      throw waitErr;
    }

    // Initial anonymous mount should reject unauthenticated silent refresh cleanly once
    await Promise.all(pendingResponseReads);
    pendingResponseReads.length = 0;
    assert.equal(refreshObservations.length, 1);
    assert.equal(refreshObservations[0].status, 401);

    const email = `pw-${mode}-${Date.now()}@example.com`;
    const password = "PlaywrightPass123!";
    createdEmails.push(email);

    await page.getByRole("button", { name: "Create Account" }).click();
    await page.getByPlaceholder("Ada Lovelace").fill(`PW ${mode}`);
    await page.getByPlaceholder("you@example.com").fill(email);
    await page.getByPlaceholder("Minimum 10 characters with letters & numbers").fill(password);
    await page.getByRole("button", { name: "Register" }).click();

    await page.getByRole("region", { name: "Goal Launcher" }).waitFor({ timeout: 15_000 });
    await Promise.all(pendingResponseReads);
    pendingResponseReads.length = 0;
    assert.match(page.url(), /\/dashboard$/, "Expected redirect to /dashboard after registration");
    assert.ok(registerResponseJson, "Expected /auth/register JSON response");
    assert.equal("refresh_token" in registerResponseJson, false, "Web JSON must never leak refresh_token");

    // Verify storage contains zero tokens and cookies are host-only + HttpOnly refresh
    const storageCounts = await page.evaluate(() => ({
      local: window.localStorage.length,
      session: window.sessionStorage.length,
      docCookie: document.cookie,
    }));
    assert.equal(storageCounts.local, 0);
    assert.equal(storageCounts.session, 0);
    assert.ok(storageCounts.docCookie.includes("atlas_csrf_token="));
    assert.equal(storageCounts.docCookie.includes("atlas_refresh_token="), false);

    const cookies = await context.cookies();
    const refreshCookie = cookies.find((c) => c.name === "atlas_refresh_token");
    assert.ok(refreshCookie, "Expected atlas_refresh_token cookie in browser context");
    assert.equal(refreshCookie.httpOnly, true);
    assert.equal(refreshCookie.domain, "127.0.0.1", "Expected host-only cookie without leading dot");

    // Reload under active React StrictMode (in next dev) or next start: must not trigger token reuse
    refreshObservations.length = 0;
    pendingResponseReads.length = 0;
    await page.reload({ waitUntil: "networkidle" });
    await page.getByRole("region", { name: "Goal Launcher" }).waitFor({ timeout: 15_000 });
    await Promise.all(pendingResponseReads);
    pendingResponseReads.length = 0;
    assert.equal(refreshObservations.length, 1, `Expected single refresh on ${mode} reload`);
    assert.equal(refreshObservations[0].status, 200);
    assert.equal("refresh_token" in refreshObservations[0].body, false);

    // Wait past StrictMode 1500ms dedup cache expiry -> verify subsequent legitimate refresh occurs
    await delay(1700);
    refreshObservations.length = 0;
    pendingResponseReads.length = 0;
    await page.reload({ waitUntil: "networkidle" });
    await page.getByRole("region", { name: "Goal Launcher" }).waitFor({ timeout: 15_000 });
    await Promise.all(pendingResponseReads);
    pendingResponseReads.length = 0;
    assert.equal(refreshObservations.length, 1, `Expected second refresh after TTL on ${mode}`);
    assert.equal(refreshObservations[0].status, 200);

    // Proof (Amendment 1): Browser JavaScript cannot obtain desktop-mode refresh tokens
    const sameOriginProbe = await page.evaluate(
      async ({ targetEmail, targetPassword }) => {
        const res = await fetch("/api/v1/auth/desktop/login", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-ATLAS-Desktop-Client": "electron-ipc",
          },
          body: JSON.stringify({ email: targetEmail, password: targetPassword }),
        });
        return { status: res.status, json: await res.json() };
      },
      { targetEmail: email, targetPassword: password },
    );
    assert.equal(sameOriginProbe.status, 403);
    assert.equal(sameOriginProbe.json?.error?.code, "DESKTOP_BROWSER_ORIGIN_FORBIDDEN");
    assert.equal("refresh_token" in sameOriginProbe.json, false);

    const crossOriginProbe = await page.evaluate(
      async ({ targetEmail, targetPassword, port }) => {
        try {
          const res = await fetch(`http://127.0.0.1:${port}/api/v1/auth/desktop/login`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-ATLAS-Desktop-Client": "electron-ipc",
            },
            body: JSON.stringify({ email: targetEmail, password: targetPassword }),
          });
          const data = await res.json();
          return { blocked: res.status === 403 && !("refresh_token" in data), status: res.status };
        } catch {
          return { blocked: true, status: 0 };
        }
      },
      { targetEmail: email, targetPassword: password, port: apiPort },
    );
    assert.equal(crossOriginProbe.blocked, true);

    // Sign Out clears session and cookies
    await page.getByRole("button", { name: "Sign Out", exact: true }).click();
    await page.getByText("Signed out.").waitFor({ timeout: 15_000 });
    await page.getByRole("button", { name: "Sign In", exact: true }).first().waitFor({ timeout: 15_000 });
    const cookiesAfterLogout = await context.cookies();
    assert.equal(
      cookiesAfterLogout.some((c) => c.name === "atlas_refresh_token" && c.value !== ""),
      false,
    );
    assert.equal(
      cookiesAfterLogout.some((c) => c.name === "atlas_oauth_state" && c.value !== ""),
      false,
    );

    // Navigate back to public entry page for live HTTP 503 /ready degradation check
    await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "Refresh Status" }).waitFor({ timeout: 15_000 });

    // Malformed HTTP 503 /ready response must degrade safely without uncaught React crash
    await page.route("**/api/v1/ready", async (route) => {
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ detail: "Service Unavailable" }),
      });
    });
    await page.getByRole("button", { name: "Refresh Status" }).click();
    await page.getByText("Unavailable").waitFor({ timeout: 10_000 });
    await page.unroute("**/api/v1/ready");
    await page.getByRole("button", { name: "Refresh Status" }).click();
    await page.getByText("READY").waitFor({ timeout: 10_000 });

    assert.deepEqual(pageErrors, []);
    await context.close();
    console.log(`[PASS] Playwright Chromium E2E (${mode}) passed for ${email}`);
  } catch (err) {
    console.error(`[FAIL] Playwright Chromium E2E (${mode}) logs:\n${nextLogs}`);
    throw err;
  } finally {
    await killProcessTree(nextProc);
  }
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

async function buildNextApp(apiPort) {
  const nextBin = path.join(WEB_DIR, "node_modules", "next", "dist", "bin", "next");
  await new Promise((resolve, reject) => {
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

async function main() {
  const apiPort = 8011;
  const backendProc = startBackendServer(apiPort);
  let backendLogs = "";
  backendProc.stdout?.on("data", (d) => (backendLogs += d.toString()));
  backendProc.stderr?.on("data", (d) => (backendLogs += d.toString()));

  const createdEmails = [];
  let browser = null;
  try {
    await waitForHttp(`http://127.0.0.1:${apiPort}/api/v1/health`, 45_000);
    const executablePath = findChromiumExecutable();
    browser = await chromium.launch({
      executablePath,
      headless: true,
      args: ["--no-proxy-server"],
    });

    // Run against live `next dev` (React StrictMode enabled), rebuild .next, then run `next start`
    await runModeSuite(browser, "dev", 3011, apiPort, createdEmails);
    await buildNextApp(apiPort);
    await runModeSuite(browser, "start", 3012, apiPort, createdEmails);
  } catch (err) {
    console.error(`Backend logs:\n${backendLogs}`);
    throw err;
  } finally {
    if (browser) await browser.close();
    await killProcessTree(backendProc);
    await cleanupTestUsers(createdEmails);
  }
}

await main();
