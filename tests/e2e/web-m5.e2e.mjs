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

const API_PORT = 8015;
const WEB_PORT = 3015;
const BASE_URL = `http://127.0.0.1:${WEB_PORT}`;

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
import asyncio, json, os, uvicorn
from contextlib import asynccontextmanager
from atlas.core.config import Settings
from atlas.main import create_app
from atlas.planning.schemas import ExtractedIntent, LLMProposedExecutionPlan, LLMProposedPlanStep
from atlas.providers.base import LLMProvider, LLMResponse, ProviderHealth, TokenUsage
from atlas.providers.registry import ProviderRegistry
from atlas.sandbox.driver import FakeSandboxDriver
from atlas.sandbox.models import SandboxResult
from atlas.tools.registry import ToolRegistry
from atlas.workers.jobs import execute_tool_job

class _E2EMockPlannerProvider(LLMProvider):
    provider_name = "mock"
    deployment_scope = "test"

    async def generate(self, request):
        return LLMResponse(
            provider=self.provider_name,
            model="mock-e2e-v1",
            content="ok",
            structured_output=None,
            usage=TokenUsage(prompt_tokens=1, completion_tokens=1, total_tokens=2),
        )

    async def generate_structured(self, request, schema):
        if schema is ExtractedIntent or schema.__name__ == "ExtractedIntent":
            item = ExtractedIntent(
                goal_summary="Analyze CSV then run sandbox diagnostic",
                task_category="data_analysis",
                required_capabilities=["csv_processing", "script_execution"],
                recommended_agent_slug="data-analyst",
                preferred_location="remote",
                requires_workspace=False,
                complexity="moderate",
            )
        elif schema is LLMProposedExecutionPlan or schema.__name__ == "LLMProposedExecutionPlan":
            item = LLMProposedExecutionPlan(
                summary="Analyze CSV dataset then run sandbox diagnostic check",
                verification_strategy="Both steps complete with exit code 0.",
                steps=[
                    LLMProposedPlanStep(
                        step_key="analyze-csv",
                        title="Analyze CSV",
                        description="Compute summary metrics via data.csv_analyze.",
                        agent_slug="data-analyst",
                        tool_name="data.csv_analyze",
                        dependencies=[],
                        arguments_json=json.dumps({"csv_content": "item,qty\\na,5\\nb,10\\n"}),
                        expected_output="Stats",
                        verification_criteria="row_count == 2",
                    ),
                    LLMProposedPlanStep(
                        step_key="verify-shell",
                        title="Run sandbox diagnostic",
                        description="Run high-risk terminal verification after analysis.",
                        agent_slug="developer",
                        tool_name="terminal.execute",
                        dependencies=["analyze-csv"],
                        arguments_json=json.dumps({"command": "echo verified-terminal-ok"}),
                        expected_output="stdout verified",
                        verification_criteria="exit_code == 0",
                    ),
                ],
            )
        else:
            raise ValueError(f"Unexpected schema: {schema}")
        return LLMResponse(
            provider=self.provider_name,
            model="mock-e2e-v1",
            content=item.model_dump_json(),
            structured_output=item,
            usage=TokenUsage(prompt_tokens=10, completion_tokens=15, total_tokens=25),
        )

    async def embed(self, texts, model=None):
        raise NotImplementedError

    async def health_check(self):
        return ProviderHealth(provider=self.provider_name, healthy=True)

def _sandbox_handler(spec):
    cmd_str = " ".join(spec.command)
    if "python_runner.py" in cmd_str:
        return SandboxResult(
            exit_code=0,
            stdout="",
            stderr="",
            structured_result={
                "row_count": 2,
                "column_count": 2,
                "columns": ["item", "qty"],
                "null_counts": {"item": 0, "qty": 0},
                "numeric_summary": {"qty": {"min": 5, "max": 10}},
                "artifacts": [],
            },
        )
    return SandboxResult(exit_code=0, stdout="verified-terminal-ok\\n", stderr="")

cfg = Settings()
app = create_app(cfg)
orig_lifespan = app.router.lifespan_context
bg_tasks = set()

@asynccontextmanager
async def e2e_lifespan(app_instance):
    async with orig_lifespan(app_instance):
        reg = ProviderRegistry()
        reg.register(_E2EMockPlannerProvider())
        app_instance.state.provider_registry = reg

        fake_sbx = FakeSandboxDriver(cfg, handler=_sandbox_handler)
        tool_registry = ToolRegistry(
            sandbox_driver=fake_sbx,
            bridge_manager=app_instance.state.bridge_manager,
        )
        app_instance.state.tool_registry = tool_registry

        async with app_instance.state.session_factory() as db:
            await tool_registry.sync_to_db(db)
            await db.commit()

        async def enqueue_execution(execution_id):
            async def _run():
                await asyncio.sleep(0.15)
                ctx = {
                    "settings": cfg,
                    "session_factory": app_instance.state.session_factory,
                    "redis": app_instance.state.redis,
                    "bridge_manager": app_instance.state.bridge_manager,
                    "tool_registry": app_instance.state.tool_registry,
                    "artifact_store": app_instance.state.artifact_store,
                    "enqueue_execution": enqueue_execution,
                }
                await execute_tool_job(ctx, str(execution_id))

            t = asyncio.create_task(_run())
            bg_tasks.add(t)
            t.add_done_callback(bg_tasks.discard)

        app_instance.state.enqueue_execution = enqueue_execution
        try:
            yield
        finally:
            if bg_tasks:
                for t in list(bg_tasks):
                    t.cancel()
                await asyncio.gather(*list(bg_tasks), return_exceptions=True)

app.router.lifespan_context = e2e_lifespan
port = int(os.environ["ATLAS_E2E_API_PORT"])
uvicorn.run(app, host="127.0.0.1", port=port, log_level="warning")
`;

function startE2EBackend(apiPort) {
  return spawn("uv", ["run", "--directory", BACKEND_DIR, "python", "-c", PYTHON_HARNESS], {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      APP_ENV: "test",
      RATE_LIMIT_ENABLED: "true",
      RATE_LIMIT_AUTH_REQUESTS: "100",
      EMAIL_PROVIDER: "mock",
      LLM_DEFAULT_PROVIDER: "mock",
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

async function promoteUserToAdmin(email) {
  const pyCode = [
    "import asyncio, os, sqlalchemy as sa",
    "from atlas.auth.models import User",
    "from atlas.core.config import Settings",
    "from atlas.db.session import create_engine, create_session_factory",
    "from atlas.rbac.permissions import RoleName",
    "from atlas.rbac.service import RBACService",
    "async def main():",
    "  email = os.environ['ATLAS_E2E_ADMIN_EMAIL']",
    "  engine = create_engine(Settings().database_url)",
    "  factory = create_session_factory(engine)",
    "  async with factory() as db:",
    "    user = await db.scalar(sa.select(User).where(User.email == email))",
    "    assert user is not None, f'User not found: {email}'",
    "    await RBACService.set_user_roles(db, actor_id=None, target_user_id=user.id, role_names=[RoleName.ADMIN])",
    "    await db.commit()",
    "  await engine.dispose()",
    "asyncio.run(main())",
  ].join("\n");

  await new Promise((resolve, reject) => {
    const proc = spawn("uv", ["run", "--directory", BACKEND_DIR, "python", "-c", pyCode], {
      cwd: ROOT_DIR,
      env: { ...process.env, ATLAS_E2E_ADMIN_EMAIL: email },
      stdio: "inherit",
      shell: false,
    });
    proc.on("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`promoteUserToAdmin exited with code ${code}`));
    });
    proc.on("error", reject);
  });
}

async function cleanupTestUsers(emails) {
  if (!emails.length) return;
  const pyCode = [
    "import asyncio, json, os, sqlalchemy as sa",
    "from atlas.approvals.models import Approval",
    "from atlas.audit.models import AuditLog",
    "from atlas.auth.models import User, UserSession",
    "from atlas.autonomy.models import PolicyDecisionRecord",
    "from atlas.core.config import Settings",
    "from atlas.db.session import create_engine, create_session_factory",
    "from atlas.execution.models import Execution, ExecutionArtifact, ToolInvocation",
    "from atlas.rbac.models import UserRole",
    "from atlas.tasks.models import Task, TaskEvent, TaskPlan, TaskStep",
    "from atlas.users.models import AccountSecurityEvent",
    "async def main():",
    "  emails = json.loads(os.environ['ATLAS_E2E_CLEANUP_EMAILS'])",
    "  engine = create_engine(Settings().database_url)",
    "  factory = create_session_factory(engine)",
    "  async with factory() as db:",
    "    uids = (await db.scalars(sa.select(User.id).where(User.email.in_(emails)))).all()",
    "    if uids:",
    "      tids = (await db.scalars(sa.select(Task.id).where(Task.user_id.in_(uids)))).all()",
    "      eids = (await db.scalars(sa.select(Execution.id).where(Execution.user_id.in_(uids)))).all()",
    "      if eids:",
    "        await db.execute(sa.delete(Approval).where(Approval.execution_id.in_(eids)))",
    "        await db.execute(sa.delete(PolicyDecisionRecord).where(PolicyDecisionRecord.execution_id.in_(eids)))",
    "        await db.execute(sa.delete(ToolInvocation).where(ToolInvocation.execution_id.in_(eids)))",
    "        await db.execute(sa.delete(ExecutionArtifact).where(ExecutionArtifact.execution_id.in_(eids)))",
    "      if tids:",
    "        await db.execute(sa.delete(TaskEvent).where(TaskEvent.task_id.in_(tids)))",
    "        await db.execute(sa.delete(TaskStep).where(TaskStep.task_id.in_(tids)))",
    "        await db.execute(sa.delete(TaskPlan).where(TaskPlan.task_id.in_(tids)))",
    "      if eids:",
    "        await db.execute(sa.delete(Execution).where(Execution.id.in_(eids)))",
    "      if tids:",
    "        await db.execute(sa.delete(Task).where(Task.id.in_(tids)))",
    "      await db.execute(sa.delete(AccountSecurityEvent).where(AccountSecurityEvent.user_id.in_(uids)))",
    "      await db.execute(sa.delete(AuditLog).where(AuditLog.user_id.in_(uids)))",
    "      await db.execute(sa.delete(UserSession).where(UserSession.user_id.in_(uids)))",
    "      await db.execute(sa.delete(UserRole).where(UserRole.user_id.in_(uids)))",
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

async function registerUserViaUi(page, fullName, email, password) {
  await page.goto(`${BASE_URL}/register`, { waitUntil: "domcontentloaded" });
  await page.getByPlaceholder("Ada Lovelace").fill(fullName);
  await page.getByPlaceholder("you@example.com").fill(email);
  await page.getByPlaceholder("Minimum 10 characters with letters & numbers").fill(password);
  await page.getByPlaceholder("Repeat password").fill(password);
  await page.getByRole("button", { name: "Register" }).click();
  await page.getByRole("heading", { name: "Command Center" }).waitFor({ timeout: 15_000 });
  assert.match(page.url(), /\/dashboard$/, "Expected redirect to /dashboard after registration");
}

async function main() {
  let backendProc = startE2EBackend(API_PORT);
  let backendLogs = "";
  const attachBackendLogs = (proc) => {
    proc.stdout?.on("data", (d) => (backendLogs += d.toString()));
    proc.stderr?.on("data", (d) => (backendLogs += d.toString()));
  };
  attachBackendLogs(backendProc);

  let nextProc = null;
  let nextLogs = "";
  let browser = null;
  const createdEmails = [];

  try {
    await waitForHttp(`http://127.0.0.1:${API_PORT}/api/v1/health`, 45_000);
    await buildNextApp(API_PORT);
    nextProc = startNextServer(WEB_PORT, API_PORT);
    nextProc.stdout?.on("data", (d) => (nextLogs += d.toString()));
    nextProc.stderr?.on("data", (d) => (nextLogs += d.toString()));
    await waitForHttp(`${BASE_URL}/`, 45_000);
    await waitForHttp(`${BASE_URL}/api/v1/health`, 30_000);

    const executablePath = findChromiumExecutable();
    browser = await chromium.launch({
      executablePath,
      headless: true,
      args: ["--no-proxy-server"],
    });

    // -----------------------------------------------------------------------
    // User A Context — Full Operational Journey
    // -----------------------------------------------------------------------
    const contextA = await browser.newContext();
    const pageA = await contextA.newPage();
    const pageErrorsA = [];
    const ticketRequests = [];
    const wsUrls = [];
    let capturedApprovePayload = null;
    let capturedApprovalHash = null;

    pageA.on("pageerror", (err) => pageErrorsA.push(err.message));
    pageA.on("websocket", (ws) => wsUrls.push(ws.url()));
    pageA.on("request", (req) => {
      const url = req.url();
      if (url.endsWith("/api/v1/realtime/tickets") && req.method() === "POST") {
        ticketRequests.push(url);
      }
      if (url.includes("/api/v1/approvals/") && url.endsWith("/approve") && req.method() === "POST") {
        try {
          capturedApprovePayload = JSON.parse(req.postData() || "null");
        } catch {
          capturedApprovePayload = null;
        }
      }
    });
    pageA.on("response", async (res) => {
      const url = res.url();
      if (
        /\/api\/v1\/approvals\/[0-9a-f-]+$/i.test(url) &&
        res.request().method() === "GET" &&
        res.status() === 200
      ) {
        try {
          const data = await res.json();
          if (data && typeof data.action_hash === "string") {
            capturedApprovalHash = data.action_hash;
          }
        } catch {
          // ignore
        }
      }
    });

    const ownerEmail = `m5-owner-${Date.now()}@example.com`;
    const otherEmail = `m5-other-${Date.now()}@example.com`;
    const password = "M5PlaywrightPass123!";
    createdEmails.push(ownerEmail, otherEmail);

    // Journey 1: Authentication & Dashboard Access
    await registerUserViaUi(pageA, "M5 Owner", ownerEmail, password);
    const storageA = await pageA.evaluate(() => ({
      local: window.localStorage.length,
      session: window.sessionStorage.length,
      docCookie: document.cookie,
    }));
    assert.equal(storageA.local, 0, "localStorage must remain empty");
    assert.equal(storageA.session, 0, "sessionStorage must remain empty");
    assert.equal(
      storageA.docCookie.includes("atlas_refresh_token="),
      false,
      "refresh token must stay HttpOnly",
    );
    const cookiesA = await contextA.cookies();
    const refreshCookie = cookiesA.find((c) => c.name === "atlas_refresh_token");
    assert.ok(refreshCookie && refreshCookie.httpOnly, "atlas_refresh_token must be HttpOnly");

    await pageA.goto(`${BASE_URL}/dashboard`, { waitUntil: "domcontentloaded" });
    await pageA.getByRole("heading", { name: "Command Center" }).waitFor({ timeout: 15_000 });
    await pageA.getByText("No tasks yet").waitFor({ timeout: 15_000 });
    await pageA.getByText("No pending approvals", { exact: true }).first().waitFor({ timeout: 15_000 });
    const createFirstLink = pageA.getByRole("link", { name: "Create your first task" });
    assert.equal(await createFirstLink.getAttribute("href"), "/tasks/new");
    console.log("[PASS] Journey 1: Auth & empty dashboard verified");

    // Journey 2: RBAC-Gated Agent Hub & Agent Studio (built-ins strictly read-only for USER; custom agent create/validate/version)
    await pageA.goto(`${BASE_URL}/agents`, { waitUntil: "domcontentloaded" });
    await pageA.getByText("Research Agent").waitFor({ timeout: 15_000 });
    await pageA.getByText("Developer Agent").waitFor({ timeout: 10_000 });
    await pageA.getByText("Data Analyst Agent").waitFor({ timeout: 10_000 });
    await pageA.getByText("Document Agent").waitFor({ timeout: 10_000 });

    // Open a built-in agent in Agent Studio and verify zero mutation controls for standard USER
    await pageA.getByRole("link", { name: "Inspect Agent" }).first().click();
    await pageA.waitForURL(/\/agents\/[0-9a-f-]+$/i, { timeout: 15_000 });
    await pageA.getByText("System Built-in (Read-Only)").waitFor({ timeout: 10_000 });
    assert.equal(await pageA.getByRole("tab", { name: /Edit & Validate/i }).count(), 0);
    assert.equal(await pageA.getByRole("button", { name: "Archive Agent" }).count(), 0);

    // Return to Agent Hub, create a custom agent, validate & publish immutable v2
    await pageA.goto(`${BASE_URL}/agents`, { waitUntil: "domcontentloaded" });
    await pageA.getByRole("button", { name: "+ New Agent" }).click();
    const drawer = pageA.getByRole("dialog", { name: "Create Custom Agent" });
    await drawer.getByLabel("Agent Name").fill("E2E QA Specialist");
    await drawer.getByLabel("Description").fill("Validates outputs in Wave 5 E2E.");
    await drawer.getByLabel("System Instructions").fill("Check results carefully and never fabricate metrics.");
    await drawer.getByLabel(/Capabilities/i).fill("qa_review");
    await drawer.getByRole("button", { name: "Add" }).click();
    await drawer.locator("label", { hasText: "data.csv_analyze" }).locator("input[type='checkbox']").check();
    await drawer.getByRole("button", { name: "Create Agent (v1)" }).click();

    await pageA.getByRole("heading", { name: "E2E QA Specialist" }).waitFor({ timeout: 15_000 });
    await pageA.getByRole("link", { name: "Manage in Studio" }).first().click();
    await pageA.waitForURL(/\/agents\/[0-9a-f-]+$/i, { timeout: 15_000 });
    await pageA.getByRole("tab", { name: /Edit & Validate/i }).click();
    const publishV2Btn = pageA.getByRole("button", { name: "Publish Version v2" });
    assert.equal(await publishV2Btn.isDisabled(), true, "Publish must be disabled before validation");
    await pageA.getByLabel("System Instructions").fill("Check results thoroughly and verify every statistic.");
    await pageA.getByRole("button", { name: "Validate Definition" }).click();
    await pageA.getByText(/Definition Validated/i).waitFor({ timeout: 10_000 });
    assert.equal(await publishV2Btn.isDisabled(), false, "Publish must enable after valid server check");
    await publishV2Btn.click();
    await pageA.getByRole("button", { name: "Confirm Publish v2" }).click();
    await pageA.getByText("v2", { exact: true }).first().waitFor({ timeout: 10_000 });
    await pageA.getByText("v1", { exact: true }).first().waitFor({ timeout: 10_000 });
    console.log("[PASS] Journey 2: RBAC-gated Agent Hub & Agent Studio create/validate/version verified");

    // Journey 3: Task Builder (Create, Plan, Preview, Execute)
    await pageA.goto(`${BASE_URL}/tasks/new`, { waitUntil: "domcontentloaded" });
    await pageA.getByText("Allowed Agents").waitFor({ timeout: 15_000 });
    await pageA.getByLabel("Title (optional)").fill("M5 E2E Diagnostic Pipeline");
    await pageA
      .getByLabel(/Task Objective/i)
      .fill("Analyze CSV dataset and run sandbox terminal diagnostic");
    // Exercise D-M5-3 allowed_agent_ids narrowing
    await pageA.locator("label", { hasText: "Data Analyst Agent" }).locator("input[type='checkbox']").check();
    await pageA.locator("label", { hasText: "Developer Agent" }).locator("input[type='checkbox']").check();
    await pageA.getByRole("button", { name: "Create & Plan Task" }).click();

    await pageA.getByText("Plan Revision #1").waitFor({ timeout: 25_000 });
    await pageA.getByText("Analyze CSV", { exact: true }).first().waitFor({ timeout: 10_000 });
    await pageA.getByText("data.csv_analyze").first().waitFor({ timeout: 10_000 });
    await pageA.getByText("Run sandbox diagnostic").first().waitFor({ timeout: 10_000 });
    await pageA.getByText("terminal.execute").first().waitFor({ timeout: 10_000 });

    await pageA.getByRole("button", { name: "Execute Task" }).click();
    await pageA.waitForURL(/\/tasks\/[0-9a-f-]+$/i, { timeout: 20_000 });
    const taskUrl = pageA.url();
    const taskId = taskUrl.split("/").pop();
    assert.ok(taskId && /^[0-9a-f-]+$/i.test(taskId), `Invalid taskId from URL: ${taskUrl}`);
    console.log(`[PASS] Journey 3: Task Builder create/plan/preview/execute verified (${taskId})`);

    // Journey 4: Task Detail & Live WebSocket Stream (Connect, Events, Disconnect, Recover)
    await pageA.getByText("Awaiting Approval").first().waitFor({ timeout: 25_000 });
    // Ensure WS connected and zero tickets/tokens appear in WS URLs
    const wsDeadline = Date.now() + 10_000;
    while (wsUrls.length === 0 && Date.now() < wsDeadline) {
      await delay(200);
    }
    assert.ok(wsUrls.length >= 1, "Expected at least one WebSocket connection on Task Detail");
    for (const u of wsUrls) {
      assert.equal(u.includes(`/api/v1/ws/tasks/${taskId}`), true, `Unexpected WS URL: ${u}`);
      assert.equal(/[?&](ticket|token)=/i.test(u), false, `WS URL must never contain ticket/token: ${u}`);
    }
    const ticketsBeforeRestart = ticketRequests.length;
    assert.ok(ticketsBeforeRestart >= 1, "Expected at least one ticket request before restart");

    // Restart backend process to test WS disconnect & recovery
    await killProcessTree(backendProc);
    backendProc = startE2EBackend(API_PORT);
    attachBackendLogs(backendProc);
    await waitForHttp(`http://127.0.0.1:${API_PORT}/api/v1/health`, 45_000);

    // Wait for client to request a fresh ticket (or stay recovered without crashing)
    const reconnectDeadline = Date.now() + 15_000;
    while (ticketRequests.length <= ticketsBeforeRestart && Date.now() < reconnectDeadline) {
      await delay(300);
    }
    assert.ok(
      ticketRequests.length > ticketsBeforeRestart,
      `Expected fresh ticket request after backend restart (${ticketsBeforeRestart} -> ${ticketRequests.length})`,
    );
    // Verify no duplicate timeline sequence markers
    const seqBadges = await pageA.locator("text=/^#\\d+$/").allTextContents();
    const seqSet = new Set(seqBadges);
    assert.equal(seqSet.size, seqBadges.length, `Duplicate timeline sequence entries detected: ${seqBadges.join(",")}`);
    console.log(
      `[PASS] Journey 4: Live WS stream hygiene, disconnect & fresh-ticket recovery verified (tickets: ${ticketsBeforeRestart} -> ${ticketRequests.length})`,
    );

    // Journey 5: Approval Center (Dashboard badge + inspect + approve with exact hash)
    await pageA.goto(`${BASE_URL}/dashboard`, { waitUntil: "domcontentloaded" });
    await pageA.getByLabel("Pending approvals").getByText("terminal.execute").waitFor({ timeout: 15_000 });
    await pageA.goto(`${BASE_URL}/approvals`, { waitUntil: "domcontentloaded" });
    await pageA.getByText("terminal.execute").first().waitFor({ timeout: 15_000 });
    await pageA.getByRole("link", { name: "Review & Decide" }).first().click();
    await pageA.waitForURL(/\/approvals\/[0-9a-f-]+$/i, { timeout: 15_000 });
    const approvalId = pageA.url().split("/").pop();
    assert.ok(approvalId && /^[0-9a-f-]+$/i.test(approvalId));

    await pageA.getByText("High Risk").first().waitFor({ timeout: 15_000 });
    await pageA.getByText("Policy Decisions").first().waitFor({ timeout: 15_000 });
    await pageA.getByRole("button", { name: "Approve Action" }).click();
    await pageA.getByText("Confirm High-Risk Approval").waitFor({ timeout: 10_000 });
    await pageA.getByRole("button", { name: "Confirm Approval" }).click();
    await pageA.getByText("Decision Recorded").waitFor({ timeout: 15_000 });

    assert.ok(capturedApprovePayload, "Expected captured approve request body");
    assert.ok(
      typeof capturedApprovePayload.expected_action_hash === "string" &&
        /^[0-9a-f]{64}$/i.test(capturedApprovePayload.expected_action_hash),
      "Approve request must submit 64-hex expected_action_hash",
    );
    if (capturedApprovalHash) {
      assert.equal(capturedApprovePayload.expected_action_hash, capturedApprovalHash);
    }

    // Verify task completes cleanly after Step 2 runs
    await pageA.goto(`${BASE_URL}/tasks/${taskId}`, { waitUntil: "domcontentloaded" });
    await pageA.getByText("Completed").first().waitFor({ timeout: 25_000 });
    console.log(`[PASS] Journey 5: Approval Center inspect/decide & hash check verified (${approvalId})`);

    // Journey 6: Execution Explorer (Filtering & Detail Navigation)
    await pageA.goto(`${BASE_URL}/executions`, { waitUntil: "domcontentloaded" });
    await pageA.getByText("data.csv_analyze").first().waitFor({ timeout: 15_000 });
    await pageA.getByText("terminal.execute").first().waitFor({ timeout: 15_000 });
    await pageA.getByLabel("Tool Name").fill("terminal.execute");
    await pageA.getByRole("button", { name: "Apply Filters" }).click();
    await pageA.waitForURL(/tool_name=terminal\.execute/, { timeout: 10_000 });
    await pageA.getByText("data.csv_analyze").waitFor({ state: "hidden", timeout: 10_000 });
    await pageA.getByText("terminal.execute").first().waitFor({ timeout: 10_000 });
    assert.equal(
      await pageA.locator("table tbody tr").count(),
      1,
      "Expected only terminal.execute row after filter",
    );
    await pageA.getByRole("link", { name: "Inspect" }).first().click();
    await pageA.waitForURL(/\/executions\/[0-9a-f-]+$/i, { timeout: 15_000 });
    const execId = pageA.url().split("/").pop();
    assert.ok(execId && /^[0-9a-f-]+$/i.test(execId));

    await pageA.getByText("Policy Decisions").first().waitFor({ timeout: 15_000 });
    await pageA.getByText("Approval Records").first().waitFor({ timeout: 10_000 });
    await pageA.getByText("Approved").first().waitFor({ timeout: 10_000 });
    await pageA.getByRole("button", { name: "Show Execution Output" }).click();
    await pageA.getByText("verified-terminal-ok").first().waitFor({ timeout: 10_000 });
    console.log(`[PASS] Journey 6: Execution Explorer filter & detail verified (${execId})`);

    assert.deepEqual(pageErrorsA, [], `Unexpected User A page errors: ${pageErrorsA.join("; ")}`);
    await contextA.close();

    // -----------------------------------------------------------------------
    // User B Context — Ownership Isolation (T1) & Admin Boundaries (T2/T16/D4)
    // -----------------------------------------------------------------------
    const contextB = await browser.newContext();
    const pageB = await contextB.newPage();
    const pageErrorsB = [];
    pageB.on("pageerror", (err) => pageErrorsB.push(err.message));

    await registerUserViaUi(pageB, "M5 Other User", otherEmail, password);

    // Dashboard & list pages show zero User A items
    await pageB.goto(`${BASE_URL}/dashboard`, { waitUntil: "domcontentloaded" });
    await pageB.getByText("No tasks yet").waitFor({ timeout: 15_000 });
    await pageB.goto(`${BASE_URL}/tasks`, { waitUntil: "domcontentloaded" });
    await pageB.getByText("No tasks yet").waitFor({ timeout: 15_000 });
    await pageB.goto(`${BASE_URL}/approvals`, { waitUntil: "domcontentloaded" });
    await pageB.getByText("No pending approvals").waitFor({ timeout: 15_000 });
    await pageB.goto(`${BASE_URL}/executions`, { waitUntil: "domcontentloaded" });
    await pageB.getByText("No executions yet").waitFor({ timeout: 15_000 });

    // Uniform non-disclosing UI for foreign resources
    await pageB.goto(`${BASE_URL}/tasks/${taskId}`, { waitUntil: "domcontentloaded" });
    await pageB.getByText("Task Not Available").waitFor({ timeout: 15_000 });
    await pageB.goto(`${BASE_URL}/approvals/${approvalId}`, { waitUntil: "domcontentloaded" });
    await pageB.getByText("Approval Not Available").waitFor({ timeout: 15_000 });
    await pageB.goto(`${BASE_URL}/executions/${execId}`, { waitUntil: "domcontentloaded" });
    await pageB.getByText("Execution Not Available").waitFor({ timeout: 15_000 });

    // Direct ticket request for User A's task must return 403
    const ticketProbeStatus = await pageB.evaluate(async (targetTaskId) => {
      const match = document.cookie.match(/(?:^|;\s*)atlas_csrf_token=([^;]+)/);
      const csrf = match ? decodeURIComponent(match[1]) : "";
      const refRes = await fetch("/api/v1/auth/refresh", {
        method: "POST",
        credentials: "include",
        headers: { "X-CSRF-Token": csrf },
      });
      const pair = await refRes.json();
      const tRes = await fetch("/api/v1/realtime/tickets", {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${pair.access_token}`,
        },
        body: JSON.stringify({ task_id: targetTaskId }),
      });
      return tRes.status;
    }, taskId);
    assert.equal(ticketProbeStatus, 403, `Expected 403 for foreign ticket request, got ${ticketProbeStatus}`);

    // Promote User B to ADMIN and verify own-scope (T16/F5) + owner-only decision (T2/D4)
    await promoteUserToAdmin(otherEmail);
    await pageB.reload({ waitUntil: "networkidle" });
    await pageB.goto(`${BASE_URL}/approvals`, { waitUntil: "domcontentloaded" });
    await pageB.getByText("No pending approvals").waitFor({ timeout: 15_000 });
    await pageB.goto(`${BASE_URL}/executions`, { waitUntil: "domcontentloaded" });
    await pageB.getByText("No executions yet").waitFor({ timeout: 15_000 });

    await pageB.goto(`${BASE_URL}/approvals/${approvalId}`, { waitUntil: "domcontentloaded" });
    await pageB.getByText("Read-only view").waitFor({ timeout: 15_000 });
    assert.equal(await pageB.getByRole("button", { name: "Approve Action" }).count(), 0);
    assert.equal(await pageB.getByRole("button", { name: "Reject Action" }).count(), 0);

    const adminApproveProbe = await pageB.evaluate(async ({ targetApprovalId, hash }) => {
      const match = document.cookie.match(/(?:^|;\s*)atlas_csrf_token=([^;]+)/);
      const csrf = match ? decodeURIComponent(match[1]) : "";
      const refRes = await fetch("/api/v1/auth/refresh", {
        method: "POST",
        credentials: "include",
        headers: { "X-CSRF-Token": csrf },
      });
      const pair = await refRes.json();
      const res = await fetch(`/api/v1/approvals/${targetApprovalId}/approve`, {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${pair.access_token}`,
        },
        body: JSON.stringify({ expected_action_hash: hash }),
      });
      return { status: res.status, json: await res.json() };
    }, { targetApprovalId: approvalId, hash: capturedApprovePayload.expected_action_hash });
    assert.equal(adminApproveProbe.status, 403);
    assert.equal(adminApproveProbe.json?.error?.code, "APPROVAL_OWNER_REQUIRED");
    console.log("[PASS] Journey 7 & 8: Ownership isolation (T1), admin own-scope (T16/F5) & D4 owner-only decision verified");

    assert.deepEqual(pageErrorsB, [], `Unexpected User B page errors: ${pageErrorsB.join("; ")}`);
    await contextB.close();
    console.log("[PASS] Playwright Chromium M5 E2E suite completed successfully");
  } catch (err) {
    console.error(`Backend logs:\n${backendLogs}`);
    console.error(`Next logs:\n${nextLogs}`);
    throw err;
  } finally {
    if (browser) await browser.close();
    await killProcessTree(nextProc);
    await killProcessTree(backendProc);
    await cleanupTestUsers(createdEmails);
  }
}

await main();
