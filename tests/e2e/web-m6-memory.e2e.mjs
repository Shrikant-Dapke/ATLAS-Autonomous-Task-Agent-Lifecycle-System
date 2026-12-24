import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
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

const API_PORT = 8016;
const WEB_PORT = 3016;
const BASE_URL = `http://127.0.0.1:${WEB_PORT}`;
const SCREENSHOT_DIR =
  process.env.ATLAS_M6_SCREENSHOT_DIR ||
  "C:\\Users\\dapke\\.gemini\\antigravity\\brain\\b1bf24ed-dabd-427c-86b6-e5dd37b7c935\\screenshots\\m6-6";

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
    await delay(250);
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

const PYTHON_HARNESS = `
import json, os, uvicorn
from contextlib import asynccontextmanager
from atlas.core.config import Settings
from atlas.main import create_app
from atlas.planning.schemas import ExtractedIntent, LLMProposedExecutionPlan, LLMProposedPlanStep
from atlas.providers.base import LLMProvider, LLMResponse, ProviderHealth, TokenUsage
from atlas.providers.registry import ProviderRegistry

class _M6MockPlannerProvider(LLMProvider):
    provider_name = "mock"
    deployment_scope = "test"

    async def generate(self, request):
        return LLMResponse(
            provider=self.provider_name,
            model="mock-m6-v1",
            content="ok",
            structured_output=None,
            usage=TokenUsage(prompt_tokens=1, completion_tokens=1, total_tokens=2),
        )

    async def generate_structured(self, request, schema):
        if schema is ExtractedIntent or schema.__name__ == "ExtractedIntent":
            item = ExtractedIntent(
                goal_summary="Prepare release checklist summary",
                task_category="document_generation",
                required_capabilities=["document_generation"],
                recommended_agent_slug="document",
                preferred_location="remote",
                requires_workspace=False,
                complexity="simple",
            )
        elif schema is LLMProposedExecutionPlan or schema.__name__ == "LLMProposedExecutionPlan":
            item = LLMProposedExecutionPlan(
                summary="Draft release checklist summary report",
                verification_strategy="Report generated.",
                steps=[
                    LLMProposedPlanStep(
                        step_key="draft-report",
                        title="Draft release report",
                        description="Generate markdown report using doc.generate.",
                        agent_slug="document",
                        tool_name="doc.generate",
                        tool_version="1.0.0",
                        dependencies=[],
                        arguments_json=json.dumps({
                            "title": "Release Checklist",
                            "format": "markdown",
                            "sections": [{"heading": "Checks", "body": "Canary verified."}],
                        }),
                        expected_output="Markdown report",
                        verification_criteria="valid output",
                    )
                ],
            )
        else:
            raise ValueError(f"Unexpected schema: {schema}")
        return LLMResponse(
            provider=self.provider_name,
            model="mock-m6-v1",
            content=item.model_dump_json(),
            structured_output=item,
            usage=TokenUsage(prompt_tokens=10, completion_tokens=15, total_tokens=25),
        )

    async def embed(self, texts, model=None, *, output_dimensionality=None):
        raise NotImplementedError

    async def health_check(self):
        return ProviderHealth(provider=self.provider_name, healthy=True)

cfg = Settings()
app = create_app(cfg)
orig_lifespan = app.router.lifespan_context

@asynccontextmanager
async def e2e_lifespan(app_instance):
    async with orig_lifespan(app_instance):
        reg = ProviderRegistry()
        reg.register(_M6MockPlannerProvider())
        app_instance.state.provider_registry = reg
        yield

app.router.lifespan_context = e2e_lifespan
uvicorn.run(app, host="127.0.0.1", port=int(os.environ["ATLAS_E2E_API_PORT"]), log_level="warning")
`;

function startE2EBackend(apiPort, knowledgeDir) {
  return spawn("uv", ["run", "--directory", BACKEND_DIR, "python", "-c", PYTHON_HARNESS], {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      APP_ENV: "test",
      RATE_LIMIT_ENABLED: "false",
      EMAIL_PROVIDER: "mock",
      LLM_DEFAULT_PROVIDER: "mock",
      MEMORY_CLOUD_EMBEDDINGS_ENABLED: "false",
      KNOWLEDGE_DIR: knowledgeDir,
      ATLAS_E2E_API_PORT: String(apiPort),
      CORS_ORIGINS: JSON.stringify([
        `http://127.0.0.1:${WEB_PORT}`,
        `http://localhost:${WEB_PORT}`,
      ]),
      NO_PROXY: "127.0.0.1,localhost",
      no_proxy: "127.0.0.1,localhost",
    },
    stdio: ["ignore", "pipe", "pipe"],
    shell: false,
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

async function seedProposedMemory(email) {
  const pyCode = [
    "import asyncio, sqlalchemy as sa",
    "from atlas.auth.models import User",
    "from atlas.core.config import Settings",
    "from atlas.db.session import create_engine, create_session_factory",
    "from atlas.memory.service import MemoryService",
    "from atlas.tools.enums import DataClassification",
    "async def main():",
    "    cfg = Settings()",
    "    engine = create_engine(cfg.database_url)",
    "    factory = create_session_factory(engine)",
    "    async with factory() as db:",
    `        user = await db.scalar(sa.select(User).where(User.email == ${JSON.stringify(email)}))`,
    "        assert user is not None",
    "        await MemoryService.create_proposed_memory(",
    "            db,",
    "            user_id=user.id,",
    "            memory_type='semantic',",
    "            title='Canary soak duration',",
    "            content='Hold canary deployments for 15 minutes before promoting.',",
    "            data_classification=DataClassification.INTERNAL,",
    "            confidence=0.88,",
    "            tags=['canary', 'release'],",
    "        )",
    "        await db.commit()",
    "    await engine.dispose()",
    "asyncio.run(main())",
  ].join("\n");

  await new Promise((resolve, reject) => {
    const proc = spawn("uv", ["run", "--directory", BACKEND_DIR, "python", "-c", pyCode], {
      cwd: ROOT_DIR,
      stdio: "inherit",
      shell: false,
    });
    proc.on("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`seedProposedMemory exited with ${code}`));
    });
    proc.on("error", reject);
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
  await delay(150);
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
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  const tempKnowledgeDir = fs.mkdtempSync(
    path.join(os.tmpdir(), "atlas-m6-e2e-knowledge-"),
  );
  const tempUploadDir = fs.mkdtempSync(
    path.join(os.tmpdir(), "atlas-m6-e2e-upload-"),
  );
  const skipBuild = process.env.ATLAS_E2E_SKIP_BUILD === "1";

  if (!skipBuild) {
    console.log("[m6-e2e] Building Next.js production app...");
    await buildNextApp(API_PORT);
  }

  const backendProc = startE2EBackend(API_PORT, tempKnowledgeDir);
  const webProc = startNextServer(WEB_PORT, API_PORT);
  let browser = null;

  try {
    await waitForHttp(`http://127.0.0.1:${API_PORT}/api/v1/health`, 60_000);
    await waitForHttp(`${BASE_URL}/login`, 60_000);

    const execPath = findChromiumExecutable();
    browser = await chromium.launch({ executablePath: execPath, headless: true });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();

    const consoleErrors = [];
    const unexpectedHttpErrors = [];
    const pageErrors = [];
    page.on("response", (res) => {
      if (res.status() >= 400) {
        const pathname = new URL(res.url()).pathname;
        const expectedBootstrapRefresh =
          res.status() === 401 && pathname === "/api/v1/auth/refresh";
        const expectedFavicon =
          res.status() === 404 && pathname === "/favicon.ico";
        if (!expectedBootstrapRefresh && !expectedFavicon) {
          unexpectedHttpErrors.push(`${res.status()} ${pathname}`);
        }
      }
    });
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        const locUrl = msg.location()?.url || "";
        const text = msg.text();
        const isExpectedBootstrapRefresh =
          locUrl.includes("/api/v1/auth/refresh") && text.includes("401");
        const isExpectedFavicon =
          locUrl.includes("/favicon.ico") && text.includes("404");
        if (!isExpectedBootstrapRefresh && !isExpectedFavicon) {
          consoleErrors.push(`${text} (${locUrl})`);
        }
      }
    });
    page.on("pageerror", (err) => pageErrors.push(err.message));

    const email = `m6-e2e-${Date.now()}@example.com`;
    const password = "StrongPassword123!";

    // 1. Register -> lands on /dashboard
    await page.goto(`${BASE_URL}/register`, { waitUntil: "networkidle" });
    await page.getByLabel("Full Name").fill("M6 Operator");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(password);
    await page.getByLabel("Confirm Password", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Register", exact: true }).click();
    await page.waitForURL("**/dashboard", { timeout: 30_000 });

    // Confirm /memory nav link exists in AppShell.
    await page.getByRole("link", { name: "Memory" }).first().click();
    await page.waitForURL("**/memory", { timeout: 15_000 });

    // 2. Seed proposed memory and verify CRUD in /memory.
    await seedProposedMemory(email);

    await page.getByRole("button", { name: "+ Add Memory" }).click();
    await page.getByLabel("Title (optional)").fill("Release checklist policy");
    await page
      .getByLabel("Content")
      .fill("Always include release checklist summary and canary error rates.");
    await page.getByLabel("Tags (comma-separated)").fill("release, checklist");
    await page.getByRole("button", { name: "Create Memory" }).click();
    await page.getByText("Release checklist policy").waitFor({ timeout: 15_000 });

    // Edit memory
    await page.getByRole("button", { name: "Edit" }).first().click();
    await page.getByLabel("Title (optional)").fill("Release checklist policy v2");
    await page.getByRole("button", { name: "Save Changes" }).click();
    await page.getByText("Release checklist policy v2").waitFor({ timeout: 15_000 });

    // 3. Review Queue -> Approve proposed memory
    await page.getByRole("tab", { name: /Review Queue/i }).click();
    await page.getByText("Canary soak duration").waitFor({ timeout: 15_000 });
    await page.getByRole("button", { name: "Approve" }).click();
    await page.getByText("Review queue is clear").waitFor({ timeout: 15_000 });

    // 4. Knowledge Documents -> Upload file & Paste text & view chunks
    await page.getByRole("tab", { name: /Knowledge Docs/i }).click();
    await page.getByRole("button", { name: "Upload File" }).click();
    const tmpMd = path.join(tempUploadDir, "release-runbook.md");
    fs.writeFileSync(
      tmpMd,
      "# Release Runbook\n\nAlways verify canary checklist summary and rollback readiness before release.\n",
      "utf-8",
    );
    await page.setInputFiles('input[type="file"]', tmpMd);
    await page.getByLabel("Title (optional)").fill("Release Runbook");
    await page.getByRole("button", { name: "Upload & Index" }).click();
    await page.getByText("Release Runbook").first().waitFor({ timeout: 20_000 });
    await page
      .getByText(/Always verify canary checklist summary/i)
      .first()
      .waitFor({ timeout: 15_000 });

    // Dismiss stacked transient toasts before capturing screenshots.
    const dismissToasts = async () => {
      for (let i = 0; i < 8; i += 1) {
        const btn = page.getByRole("button", { name: "Dismiss notification" }).first();
        if ((await btn.count()) === 0) break;
        await btn.click().catch(() => {});
      }
    };

    // Multi-viewport dark & light screenshots of /memory (Knowledge Docs view)
    await dismissToasts();
    for (const theme of ["dark", "light"]) {
      await setTheme(page, theme);
      for (const vp of VIEWPORTS) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await delay(120);
        await assertNoHorizontalOverflow(page, `/memory ${theme} ${vp.name}`);
        await page.screenshot({
          path: path.join(SCREENSHOT_DIR, `memory-knowledge-${theme}-${vp.name}.png`),
          fullPage: true,
        });
      }
    }

    // Back to desktop 1440 dark for Hybrid Search screenshot + verification
    await page.setViewportSize({ width: 1440, height: 900 });
    await setTheme(page, "dark");
    await page.getByRole("tab", { name: "Hybrid Search" }).click();
    await page.getByLabel(/Semantic & Lexical Query/i).fill("canary checklist");
    await page.getByRole("button", { name: "Search" }).click();
    await page.getByText(/\d+\s+results?\s+for/i).waitFor({ timeout: 15_000 });
    await page
      .getByText(/Release Runbook|Release checklist policy v2/i)
      .first()
      .waitFor({ timeout: 15_000 });
    const lexicalPills = await page.getByText("Lexical Only", { exact: true }).count();
    assert.equal(lexicalPills, 1, `Expected exactly 1 'Lexical Only' pill, got ${lexicalPills}`);
    await page
      .getByText("Embeddings: Policy Skipped", { exact: true })
      .waitFor({ timeout: 10_000 });
    await dismissToasts();
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "memory-search-dark-1440.png"),
      fullPage: true,
    });
    await setTheme(page, "light");
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "memory-search-light-1440.png"),
      fullPage: true,
    });

    // 5. Launch mission from Goal Launcher with opt-in Memory toggle enabled.
    await setTheme(page, "dark");
    await page.goto(`${BASE_URL}/dashboard`, { waitUntil: "networkidle" });
    const memSwitch = page.getByRole("switch", {
      name: "Use Memory and Knowledge Context",
    });
    await memSwitch.waitFor({ timeout: 10_000 });
    await memSwitch.click();
    assert.equal(await memSwitch.getAttribute("aria-checked"), "true");

    // Realistic natural-language objective containing extra words absent from seeded
    // memory/doc so live PG17 Tier 2 OR-fallback retrieves provenance end-to-end.
    await page
      .getByLabel("Mission objective")
      .fill(
        "Prepare tonight's production release checklist summary with canary error rates and rollback readiness",
      );
    await page.getByRole("button", { name: "Create & Plan Mission" }).click();
    await page.waitForURL("**/tasks/*", { timeout: 30_000 });

    // 6. Mission Studio Retrieved Context Provenance panel collapsed by default -> expand
    const ctxToggle = page.getByRole("button", {
      name: /Retrieved Context Provenance/i,
    });
    await ctxToggle.waitFor({ timeout: 15_000 });
    assert.equal(await ctxToggle.getAttribute("aria-expanded"), "false");
    await ctxToggle.click();
    assert.equal(await ctxToggle.getAttribute("aria-expanded"), "true");
    await ctxToggle.scrollIntoViewIfNeeded();
    await page.getByText(/Release checklist policy v2|Release Runbook/i).first().waitFor({
      timeout: 15_000,
    });
    await dismissToasts();

    // Capture Mission Studio provenance screenshots (dark & light across viewports)
    for (const theme of ["dark", "light"]) {
      await setTheme(page, theme);
      for (const vp of VIEWPORTS) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await ctxToggle.scrollIntoViewIfNeeded();
        await delay(120);
        await assertNoHorizontalOverflow(page, `/tasks/id ${theme} ${vp.name}`);
        await page.screenshot({
          path: path.join(SCREENSHOT_DIR, `mission-provenance-${theme}-${vp.name}.png`),
          fullPage: false,
        });
      }
    }

    // 7. Browser storage & runtime hygiene assertions
    const storageCounts = await page.evaluate(() => ({
      local: window.localStorage.length,
      session: window.sessionStorage.length,
    }));
    assert.equal(storageCounts.local, 0, "localStorage must remain empty");
    assert.equal(storageCounts.session, 0, "sessionStorage must remain empty");
    assert.equal(pageErrors.length, 0, `Uncaught page errors: ${pageErrors.join("; ")}`);
    assert.equal(
      unexpectedHttpErrors.length,
      0,
      `Unexpected HTTP errors: ${unexpectedHttpErrors.join("; ")}`,
    );
    assert.equal(consoleErrors.length, 0, `Console errors: ${consoleErrors.join("; ")}`);

    console.log("[m6-e2e] PASS — all M6-6 flows and 4-viewport dark/light audits succeeded.");
  } finally {
    if (browser) await browser.close();
    await killProcessTree(webProc);
    await killProcessTree(backendProc);
    fs.rmSync(tempKnowledgeDir, { recursive: true, force: true });
    fs.rmSync(tempUploadDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error("[m6-e2e] FAIL:", err);
  process.exit(1);
});
