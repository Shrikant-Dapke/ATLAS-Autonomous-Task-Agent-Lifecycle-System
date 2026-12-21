# ATLAS — Product Experience Audit

> **Audit Scope:** Full read-only inspection of `apps/web` (Next.js 15 + React 19 + Tailwind CSS v4), `apps/desktop` (Electron 35 + Vite + React 19), `apps/backend` (FastAPI + SQLAlchemy + Redis/ARQ), `packages/shared-types`, and automated E2E/unit suites (`tests/e2e/web-auth.e2e.mjs`, `tests/e2e/web-m5.e2e.mjs`, `tests/e2e/desktop-packaged.e2e.mjs`, `apps/web/tests/components/*`, `apps/desktop/tests/*`).
> **Audit Date:** 2026-12-21
> **Governance:** Wave 0 baseline artifact approved alongside `docs/ATLAS_PRODUCT_EXPERIENCE_BLUEPRINT.md`. M1–M5 completed functionality and security guarantees remain preserved; M6 scope is unchanged.
> **Core Verdict:** ATLAS has an impressively engineered M1–M5 backend foundation (Argon2id + rotating HttpOnly refresh sessions, RBAC, deterministic policy engine, SHA-256 hash-bound approvals, non-root Docker sandboxes, Ed25519 outbound desktop bridge, structured intent extraction, and DAG task planning), **but its product experience obscures that intelligence.** Both Web and Desktop currently read like incremental milestone test harnesses bolted together across M2, M3, and M5 rather than a cohesive, futuristic autonomous-agent operating environment.

---

## 1. Executive Summary of Root Failures

| # | Systemic Failure | Severity | Root Evidence |
|---|---|---|---|
| 1 | **Broken Identity & Entry Point (FTUE)** | **Critical** | `/` still renders `"ATLAS v0.2.0 · M2 Authentication & User Management"` (`apps/web/src/app/page.tsx:174`). Signing in or registering redirects users to `/profile` (`apps/web/src/app/login/page.tsx:13`, `apps/web/src/app/register/page.tsx:24,56`) — a raw RBAC permissions dump — instead of a goal-first workspace. |
| 2 | **ATLAS's Intelligence Is Invisible** | **Critical** | The backend extracts rich structured `ExtractedIntent` (`goal_summary`, `task_category`, `required_capabilities`, `recommended_agent_slug`, `preferred_location`, `complexity`, `constraints`, `planning_notes` in `apps/backend/src/atlas/planning/schemas.py:13-32`), yet `apps/web/src/components/tasks/TaskDetailView.tsx` **never renders a single field of `task.intent_json`**. |
| 3 | **Admin CRUD Fragmentation vs. Goal-First Autonomy** | **Critical** | Users cannot express a goal from `/` or `/dashboard`. Instead they navigate up to 10 flat top-bar links (`apps/web/src/components/AppShell.tsx:29-40`), fill a dense 11-control form (`/tasks/new`), jump to `/tasks/[id]`, jump to `/approvals/[id]` to approve, and jump to `/executions/[id]` to view outputs. |
| 4 | **Desktop App Is an Isolated M3 Utility** | **Critical** | `apps/desktop/src/renderer/src/App.tsx` is a single `max-w-2xl` M3 bridge utility (`"ATLAS Desktop · M3 Execution Bridge"`) with zero tasks, goals, approvals, agents, or executions — and `apps/desktop/src/main/window-security.ts:113-146` omits `/tasks`, `/agents`, `/dashboard/summary`, and `/users/me` from the IPC allowlist. |
| 5 | **Artificial Read-Only Agent Catalog** | **High** | `apps/web/src/app/agents/page.tsx:169` states *"Agent management is deferred beyond M5"* even though `apps/backend/src/atlas/api/v1/agents.py` already implements `POST /agents`, `POST /agents/dynamic`, `PATCH /agents/{id}`, `POST /agents/{id}/versions`, and `POST /agents/{id}/validate`. |
| 6 | **Flat Linear Step List Masquerading as a DAG** | **High** | `apps/web/src/components/tasks/StepDependencyView.tsx:23-60` renders a `flex-wrap` list with sequential `→` arrows between adjacent indices regardless of actual `dependencies`, failing to show parallel branches, critical path, or live step-to-step causality. |
| 7 | **No Inline Approvals in Task Workspace** | **High** | When a task pauses at `awaiting_approval`, `apps/web/src/components/tasks/TaskDetailView.tsx:372-415` only links out to `/approvals/[id]`, forcing a context switch away from the task plan, live WebSocket stream, and step state. |
| 8 | **Raw JSON & UUID Overload** | **High** | `apps/web/src/components/executions/ExecutionOverview.tsx:285-385` displays 15 metadata boxes filled with raw UUIDs (`Owner ID`, `Device ID`, `Workspace ID`, `Step ID`, `Agent Version ID`). `apps/web/src/components/tasks/TaskTimeline.tsx` renders raw event codes (`step.dispatched`) with collapsed raw JSON instead of a human-readable execution narrative. |
| 9 | **Zero Design System & Unwired Preferences** | **High** | Both `apps/web/src/app/globals.css` and `apps/desktop/src/renderer/src/styles.css` are 1 line (`@import "tailwindcss";`). No custom typography, no semantic color/surface tokens, no motion language. `UserPreferences` (`theme`, `default_autonomy_level`, `default_execution_location`) saved in `/settings` are **never applied anywhere in the app**. |
| 10 | **System Health & Hybrid Topology Hidden** | **Medium** | `/health` and `/ready` only exist on the legacy M2 `/` page and Desktop; `/dashboard` and `AppShell` show zero backend health, zero connected desktop bridge/device status, and zero LLM provider readiness. |

---

## 2. Capability Truth Table (Strict Ground Truth)

To guarantee ATLAS never invents missing capabilities or fakes execution states, every capability is classified strictly from observed backend code under `apps/backend/src/atlas/`.

### 2.1 Implemented & Functional (Backend Ready Today)

| Domain | Exact Backend Endpoints & Capabilities | Current UI Status |
|---|---|---|
| **Auth & Sessions** | `POST /auth/register`, `/login`, `/refresh`, `/logout`, `/logout-all`, `/auth/desktop/*`, `GET /auth/me`, `POST /auth/verify-email`, `/resend-verification`, `/forgot-password`, `/reset-password`, `/change-password`, `GET /auth/sessions`, `DELETE /auth/sessions/{session_id}`, Google OAuth PKCE (`GET /auth/oauth/google/start`, `/callback`, `/identities`, `DELETE /oauth/identities/{provider}`) | Implemented in Web; partial in Desktop (login/refresh/logout only) |
| **Profile & Preferences** | `GET/PATCH /users/me`, `GET/PATCH /users/me/preferences` (`theme`, `default_autonomy_level`, `default_execution_location`, `data_sharing_opt_in`, email toggles), `GET /users/me/security-events`, `GET /users/me/sessions`, `DELETE /users/me/sessions/{session_id}`, `POST /users/me/deactivate`, `POST /users/me/delete` (`apps/backend/src/atlas/api/v1/users.py`) | Implemented on `/profile` & `/settings`, **but preferences are never consumed by the UI** |
| **RBAC & Admin** | `GET /admin/users`, `GET /admin/users/{user_id}`, `PATCH /admin/users/{user_id}/status`, `PUT /admin/users/{user_id}/roles`, `POST /admin/users/{user_id}/revoke-sessions`, `DELETE /admin/users/{user_id}`, `GET /admin/roles`, `GET /admin/audit-logs` (`apps/backend/src/atlas/api/v1/admin.py`) | Implemented on `/admin` |
| **Tasks & Planning** | `POST /tasks`, `GET /tasks`, `GET /tasks/{task_id}`, `PATCH /tasks/{task_id}`, `POST /tasks/{task_id}/plan` (with `provider` & `replan`), `POST /tasks/{task_id}/execute`, `POST /tasks/{task_id}/cancel`, `POST /tasks/{task_id}/retry` (with `replan`), `GET /tasks/{task_id}/events` (`apps/backend/src/atlas/api/v1/tasks.py`) | Implemented in Web (`PATCH /tasks/{task_id}` unused; `intent_json` unused; historical plan steps unrendered); **completely missing in Desktop** |
| **Realtime Task Streaming** | `POST /realtime/tickets`, `WS /api/v1/ws/tasks/{task_id}` (`apps/backend/src/atlas/api/v1/ws_tasks.py`: Redis pub/sub + sequence replay, ticket-in-first-frame auth, never in URL query) | Implemented in `TaskDetailView`; unused on Dashboard or Desktop |
| **Agents & Versioning** | 4 seeded built-in agents (`research`, `developer`, `data-analyst`, `document` in `apps/backend/src/atlas/agents/builtins.py`), `GET /agents`, `GET /agents/{agent_id}`, **`POST /agents`**, **`POST /agents/dynamic`**, **`PATCH /agents/{agent_id}`**, **`POST /agents/{agent_id}/versions`**, **`POST /agents/{agent_id}/validate`** (`apps/backend/src/atlas/api/v1/agents.py`) | **Only `GET /agents` is wired in Web**; all 5 management/validation endpoints are unused; missing in Desktop |
| **Tools Catalog** | 10 canonical tools (`web.search`, `web.url_reader`, `browser.fetch`, `fs.read`, `fs.write`, `python.execute`, `terminal.execute`, `data.csv_analyze`, `doc.generate`, `git.inspect` in `apps/backend/src/atlas/tools/catalog/definitions.py`), `GET /tools`, `GET /tools/{name}`, `PATCH /tools/{name}/{version}` (`apps/backend/src/atlas/api/v1/tools.py`) | Only fetched invisibly inside `TaskBuilderForm` & `TaskDetailView`; **no Tools Explorer or Admin Tool Toggle UI exists** |
| **Approvals & Policy** | `GET /approvals`, `GET /approvals/{approval_id}`, `POST /approvals/{approval_id}/approve` (requires 64-hex `expected_action_hash`), `/reject`, `/cancel` (`apps/backend/src/atlas/api/v1/approvals.py`); deterministic `PolicyDecisionRecord` with `reason_codes` and `risk_class` | Implemented on `/approvals` & `/approvals/[approvalId]`; **no inline approval inside `/tasks/[taskId]`**; missing in Desktop |
| **Executions & Artifacts** | `POST /executions`, `GET /executions`, `GET /executions/{execution_id}`, `/cancel`, `/retry`, `/reapproval`, `GET /executions/{execution_id}/artifacts`, `GET /executions/{execution_id}/artifacts/{artifact_id}` (`apps/backend/src/atlas/api/v1/executions.py`) | Implemented on `/executions` & `/executions/[executionId]`; direct `POST /executions` not exposed in UI; missing in Desktop |
| **Devices & Local Bridge** | `POST/GET /devices`, `POST /devices/{device_id}/revoke`, `POST/GET /workspaces`, `DELETE /workspaces/{workspace_id}`, `POST /bridge/ticket` (`apps/backend/src/atlas/api/v1/devices.py`), `WS /api/v1/ws/bridge` (`apps/backend/src/atlas/api/v1/ws_bridge.py`: Ed25519 challenge-response, local `fs.read`/`fs.write`/`git.inspect`) | Desktop connects bridge & manages workspaces; **Web has NO Devices & Workspaces management view** (only optional dropdowns in `/tasks/new`) |
| **Dashboard & Health** | `GET /dashboard/summary` (`apps/backend/src/atlas/api/v1/dashboard.py`), `GET /health`, `GET /ready` (`apps/backend/src/atlas/api/v1/health.py`: PostgreSQL + Redis readiness) | `/dashboard/summary` wired on `/dashboard`; `/health` + `/ready` only on legacy `/` & Desktop |

### 2.2 Partially Implemented (Real Constraints to Respect)

| Capability | What Works | Current Limitation |
|---|---|---|
| **LLM Providers** | `MockLLMProvider` + `GeminiAdapter` (`apps/backend/src/atlas/providers/registry.py:27-38`). Planning calls `generate_structured` with `ExtractedIntent` and `LLMProposedExecutionPlan`. | **No `OllamaAdapter`, `OpenAIAdapter`, or `AnthropicAdapter` implemented yet.** No `/providers` or `/model-configs` API endpoint yet. UI must surface real provider/model telemetry (`planner_provider`, `planner_model`) without fabricating local Ollama switches that do not exist yet. |
| **Task Step Plan Revisions** | `GET /tasks/{task_id}` returns `plans[]` (all revisions with `graph_json`) and `steps[]` (current plan's `TaskStep` rows). | Historical superseded plan steps are stored inside `plan.graph_json`, not top-level `steps[]`. Current `apps/web/src/components/tasks/TaskDetailView.tsx:271-274` returns `[]` for non-current revisions instead of reading `plan.graph_json`. |
| **Live Execution Output** | `ExecutionOverview.tsx:244` notes tool output is persisted and displayed upon completion; realtime events stream sequenced lifecycle transitions (`step.dispatched`, `step.awaiting_approval`, `step.resumed`, `step.completed`, `step.failed`). | No token-by-token stdout streaming from inside Docker containers yet. UI must present live step progression cleanly without faking streaming terminal output. |
| **Desktop IPC API Proxy** | Hardened `atlas:api-request` in `apps/desktop/src/main/window-security.ts` with pre- and post-normalization validation, method allowlist, header filtering, body/response size caps (`65_536` / `262_144` bytes), `10_000 ms` timeout, and `connect-src 'none'` CSP. | `isAllowedApiSubPath` currently omits `/tasks`, `/tasks/*`, `/agents`, `/agents/*`, `/dashboard/summary`, `/users/me`, and `/users/me/preferences`. Expanding it must preserve least privilege and upgrade to strict `method + regex path` matching (Section 4). |

### 2.3 Planned / Not Yet Implemented (Do NOT Fabricate in UI)

Inspection of Alembic migrations (`0001_m1_foundation_auth.py` through `0004_intelligence_planning.py`), `apps/backend/src/atlas/api/v1/`, and `apps/backend/src/atlas/rbac/permissions.py` confirms the following Blueprint features have **zero database tables, zero API routes, and zero RBAC permissions** today:
- **Conversations & Multi-turn Chat** (`/conversations`, `/messages`) — not implemented; tasks are standalone objectives (`conversation_id` is nullable).
- **Memory & Knowledge Base** (`/memories`, `/memories/search`, `knowledge_documents`, `document_chunks`, `pgvector` retrieval) — not implemented.
- **Visual Workflow Builder / Workflow Studio Backend** (`workflows`, `workflow_versions`, `workflow_runs`, `workflow_node_runs`, `workflow_run_events`, `/api/v1/workflows*`, `workflows:*` permissions) — not implemented. The only backend match for `"workflow"` is the task category literal in `apps/backend/src/atlas/planning/schemas.py:23`.
- **Model Provider Configuration UI** (`model_configs`, `OllamaAdapter`, `OpenAIAdapter`, `AnthropicAdapter`) — not implemented.
- **In-app Notification Push / Webhooks** — not implemented (polling + per-task WebSocket exist).

---

## 3. Detailed Evaluation Across All 12 Audit Dimensions

### 3.1 First-Time User Experience (FTUE) — **Severity: Critical**
- **Current behaviour:**
  - Unauthenticated `/` (`apps/web/src/app/page.tsx:174`) displays an M2 engineering banner (`"ATLAS v0.2.0 · M2 Authentication & User Management"`), raw `Backend Liveness` / `Infrastructure Readiness` boxes (`page.tsx:191-212`), and an inline Sign In / Create Account card.
  - Registering on `/register` (`apps/web/src/app/register/page.tsx:24,56`) or logging in on `/login` (`apps/web/src/app/login/page.tsx:13`) redirects to **`/profile`**, displaying raw RBAC permission strings (`tasks:read:own`, `tools:execute`, etc.).
  - Logging in on `/` keeps the user on `/` showing `Active & Recent Sessions` and `Change Password` — zero prompt to delegate a task or explore ATLAS.
- **Why it fails:** A new user never experiences ATLAS's core value proposition (goal → intelligent plan → autonomous execution). The first 60 seconds feel like an internal IAM admin portal.
- **Proposed improvement:** Make `/dashboard` (Command Center) the default post-login and post-registration destination (preserving `?next=`). Transform `/` into a focused, futuristic ATLAS entry portal with live backend health status. Add a dismissible **Mission Readiness Checklist** for 0-task users with 1-click starter goals.
- **Dependencies & affected components:** `apps/web/src/app/page.tsx`, `apps/web/src/app/login/page.tsx`, `apps/web/src/app/register/page.tsx`, `apps/web/src/app/dashboard/page.tsx`, E2E alignment in `tests/e2e/web-auth.e2e.mjs` and `tests/e2e/web-m5.e2e.mjs`.

### 3.2 Dashboard Usefulness & Information Hierarchy — **Severity: Critical**
- **Current behaviour:** `apps/web/src/app/dashboard/page.tsx:136-185` renders 5 redundant navigation buttons directly below the navbar and prints raw engineering text `"Auto-refresh 15s (pauses when tab hidden)"`. `apps/web/src/components/dashboard/SummaryCards.tsx:171-234` renders 4 flat stat cards followed by a 12-tile `"Task Lifecycle Distribution"` grid (mostly `0`s) and `"Executions Last 24h Distribution"`. There is no goal input bar, no active mission spotlight, no system health / desktop bridge / agent fleet status, and no urgent attention strip.
- **Why it fails:** High container-to-insight ratio; looks like a generic SaaS reporting template; forces extra clicks before the user can delegate a goal or act on an urgent approval.
- **Proposed improvement:** Rebuild `/dashboard` as the **ATLAS Command Center**: Top Hero Goal Composer, Urgent Attention Strip (only when approvals/failures need action), 4 compact telemetry KPIs + proportional lifecycle bar, and Active Missions / Pending Approvals / Recent Executions split layout — strictly preserving F5 own-scope queries and T12 zero-sensitive-payload rules.
- **Dependencies & affected components:** `apps/web/src/app/dashboard/page.tsx`, `apps/web/src/components/dashboard/SummaryCards.tsx`, `PendingApprovalsPanel.tsx`, `RecentActivity.tsx`, new `GoalHeroComposer.tsx`, `OnboardingChecklist.tsx`.

### 3.3 Navigation & Information Architecture — **Severity: Critical**
- **Current behaviour:** `apps/web/src/components/AppShell.tsx:29-40` renders up to **10 equal-weight flat links** (`Overview`, `Dashboard`, `Tasks`, `Approvals`, `Executions`, `Agents`, `Profile`, `Settings`, `Sessions`, `Admin`) inside a single wrapping horizontal `<nav>` bar. There is no live pending-approval count badge, no collapsible sidebar, no mobile drawer, no global Command Palette (`Ctrl/Cmd+K`), and no top-level Tools / Devices / Workspaces view.
- **Why it fails:** Account settings (`Profile`, `Settings`, `Sessions`) compete directly with operational workflows (`Tasks`, `Approvals`, `Agents`), urgent approvals stay invisible, and medium/mobile viewports wrap awkwardly.
- **Proposed improvement:** Desktop-first **Adaptive Workspace Shell** with collapsible Left Navigation Rail (Operations / Capabilities / Account Footer Popover), mobile slide-over drawer, and 56px Top Command Bar (Breadcrumbs, `Ctrl/Cmd+K` trigger, live System & Bridge Health Pill, `+ New Mission` CTA, and live Approvals count badge).
- **Dependencies & affected components:** `apps/web/src/components/AppShell.tsx`, new `apps/web/src/components/shell/CommandPalette.tsx`, `SystemStatusPill.tsx`, `ToastProvider.tsx`.

### 3.4 Task Creation & Goal Submission — **Severity: High**
- **Current behaviour:** `apps/web/src/components/tasks/TaskBuilderForm.tsx` presents 11 controls at equal visual weight (`Objective`, `Title`, `Priority (0-100)`, `Autonomy Level`, `Data Classification`, `Max Retries`, `Max Replans`, `Local only`, `Desktop Device`, `Workspace`, `Allowed Agents`). It hardcodes defaults (`autonomyLevel = "assisted"`, `dataClassification = "internal"`) instead of loading `UserPreferences`, provides no explanation of what each autonomy level gates, and bolts `PlanPreview` below the form.
- **Why it fails:** Feels like filling out a Jira/database ticket rather than delegating an objective to an intelligent platform.
- **Proposed improvement:** Progressive-disclosure **Mission Composer Studio**: focused natural-language goal canvas with starter mission templates and `?objective=` / `?autonomy=` / `?agent=` prefills, 3 descriptive Autonomy cards seeded from `UserPreferences`, clean Privacy & Execution Scope strip (auto-locking `local_only` for `local_private`), collapsible `"Constraints & Agent Allow-List"` section, and 3-step Mission Flow header (`Define Goal → Review Plan → Launch`).
- **Dependencies & affected components:** `apps/web/src/components/tasks/TaskBuilderForm.tsx`, `apps/web/src/app/tasks/new/page.tsx`, `apps/web/src/app/tasks/page.tsx`.

### 3.5 Agent Discovery, Creation & Management — **Severity: High**
- **Current behaviour:** `apps/web/src/app/agents/page.tsx:169` declares *"Agent management is deferred beyond M5"* even though `apps/backend/src/atlas/api/v1/agents.py` already implements `POST /agents`, `POST /agents/dynamic`, `PATCH /agents/{agent_id}`, `POST /agents/{agent_id}/versions`, and `POST /agents/{agent_id}/validate`. The UI shows single-column cards with no search, no type filter (`builtin` / `custom` / `dynamic`), no `instructions` / `model_policy` / `memory_policy` inspection, and no tool risk metadata.
- **Why it fails:** Users cannot actually create, configure, validate, or version agents — a core pillar of the ATLAS vision — even though the backend already supports it.
- **Proposed improvement:** Full RBAC-gated **Agent Studio** on `/agents` (`agents:manage:own` unlocks Create/Edit/Version/Live-Validate; `agents:read`-only users remain strictly read-only), with search, type filter tabs, Agent Inspector Drawer, `"Delegate with Agent"` shortcut, and companion Tool Registry & Devices/Workspaces hub at `/capabilities`.
- **Dependencies & affected components:** `apps/web/src/app/agents/page.tsx`, `apps/web/src/lib/api-client.ts`, `packages/shared-types/src/index.ts`, new `components/agents/*`, `apps/web/src/app/capabilities/page.tsx`, `apps/web/tests/components/agents-page.test.tsx`, `tests/e2e/web-m5.e2e.mjs`.

### 3.6 Planning & Execution Experience (Mission DAG vs. Workflow Studio) — **Severity: High**
- **Current behaviour:**
  - `task.intent_json` is **completely hidden** across `TaskDetailView.tsx`.
  - `apps/web/src/components/tasks/StepDependencyView.tsx:23-60` draws a linear `flex-wrap` array with sequential `→` arrows between index `i` and `i+1` — factually misleading whenever a DAG has parallel roots or diamond dependencies.
  - `apps/web/src/components/tasks/TaskDetailView.tsx:271-274` returns `[]` for non-current plan revisions instead of reading `plan.graph_json`.
  - Meanwhile, **there is no editable node-based workflow builder backend** (`workflows`, `workflow_versions`, `workflow_runs`, `workflow_node_runs`, conditional branching, explicit approval-gate nodes, or inter-node output mapping do not exist in migrations `0001`–`0004`).
- **Why it fails:** Multi-step autonomous plans look like a debug dump rather than an intelligible live mission blueprint, and conflating the AI-planned `TaskPlan` DAG with an editable n8n-style workflow builder would misrepresent backend capabilities.
- **Proposed improvement:** Upgrade the **Mission DAG** in Track A Wave 3 (`MissionLifecycleStepper`, `IntentBriefCard`, true topological layered SVG `StepDependencyView` synced with `StepList`, and historical revision view from `plan.graph_json`). Explicitly specify the **n8n-inspired Workflow Studio** as Track B (deferred, with dedicated backend persistence, APIs, RBAC, and validation contracts documented in `docs/ATLAS_PRODUCT_EXPERIENCE_BLUEPRINT.md`).
- **Dependencies & affected components:** `apps/web/src/components/tasks/TaskDetailView.tsx`, `PlanPreview.tsx`, `StepDependencyView.tsx`, `StepList.tsx`, new `MissionLifecycleStepper.tsx`, `IntentBriefCard.tsx`.

### 3.7 Execution Monitoring & Activity Visibility — **Severity: High**
- **Current behaviour:** `apps/web/src/components/tasks/TaskTimeline.tsx` renders raw dot-separated event strings (`step.dispatched`, `intent.extracted`, `plan.validated`) + collapsed JSON payload accordions. `apps/web/src/components/executions/ExecutionOverview.tsx:285-385` puts 15 metadata boxes containing raw UUIDs (`Owner ID`, `Device ID`, `Workspace ID`, `Step ID`, `Agent Version ID`) ahead of inputs, outputs, and artifacts.
- **Why it fails:** Users must decode backend event types and UUID walls just to understand what ATLAS did and whether it succeeded.
- **Proposed improvement:** Build a **Human-Readable Narrative Timeline** mapping every emitted event type (`task.created`, `intent.extracted`, `plan.validated`, `plan.rejected`, `step.dispatched`, `step.awaiting_approval`, `step.resumed`, `step.completed`, `step.failed`, `task.verifying`, `task.completed`, `task.failed`, `task.replanning`, `task.retried`, `task.cancelled`, `task.expired`) to clear icons, tone, and plain-English descriptions while preserving `#sequence` and expandable raw JSON. Streamline `ExecutionOverview` with an executive telemetry header, prominent Artifacts & safe click-to-reveal Output (`TextOutputViewer` T12/T13 preserved), and a collapsible `"Technical Identifiers"` drawer for UUIDs.
- **Dependencies & affected components:** `apps/web/src/components/tasks/TaskTimeline.tsx`, `apps/web/src/components/executions/ExecutionOverview.tsx`, `ExecutionDetailView.tsx`, `ArtifactList.tsx`.

### 3.8 Approval Workflows — **Severity: High**
- **Current behaviour:** Security architecture is strong (64-hex `expected_action_hash` verification, expiry countdown, high-risk confirmation dialog, policy `reason_codes`, foreign-user read-only guard, `SUPER_ADMIN` cancel). However: (1) `/tasks/[taskId]` forces users out to `/approvals/[approvalId]` (`TaskDetailView.tsx:372-415`); (2) `/approvals` has no split-pane triage; (3) raw policy `reason_codes` sit at the bottom of `/approvals/[approvalId]` with no plain-English explanation; (4) navigation shows no pending-approval count badge.
- **Why it fails:** Approvals feel like disruptive page hops instead of confident, high-trust human-in-the-loop checkpoints.
- **Proposed improvement:** Add **Inline Approval Gate** (`DecisionPanel` + plain-English policy rationale) inside paused `TaskDetailView`, desktop **Split-Pane Triage** on `/approvals` (keeping `/approvals/[approvalId]` deep links intact), `policy-reasons.ts` translator, and live pending count badge in the navigation rail.
- **Dependencies & affected components:** `apps/web/src/components/approvals/*`, new `policy-reasons.ts`, `apps/web/src/app/approvals/page.tsx`, `apps/web/src/components/tasks/TaskDetailView.tsx`, new `InlineApprovalGate.tsx`.

### 3.9 Error States, Loading States, Empty States, Recovery & Success Feedback — **Severity: Medium**
- **Current behaviour:** `LoadingState.tsx` renders a generic gray card with 3 flat horizontal bars regardless of layout. `EmptyState.tsx` is a plain dashed rectangle without iconography. Notices appear statically in-flow and scroll out of view; there is no global toast system. Failed tasks show collapsed raw `Task Error` JSON and two unexplained buttons (`Retry Failed Steps` vs. `Retry with Replan`).
- **Why it fails:** Jarring loading shifts, silent copy/save actions, and ambiguous recovery choices when execution fails.
- **Proposed improvement:** Add layout-matched skeleton variants (`cards`, `table`, `detail`, `dag`), icon-guided empty states, an accessible `aria-live="polite"` toast tray, and a dedicated **Failure Diagnosis & Recovery Card** naming the failing step, error summary, remaining retry/replan budgets, and clear contrast between *Retry Failed Steps* vs. *Retry with Replan*.
- **Dependencies & affected components:** `apps/web/src/components/ui/*`, new `ToastProvider.tsx`, `FailureRecoveryCard.tsx`, `TaskControls.tsx`.

### 3.10 Desktop & Web Consistency — **Severity: Critical**
- **Current behaviour:** Web has 19 routes spanning Tasks, Approvals, Executions, Agents, Dashboard, Admin, Profile, Settings, and Sessions. Electron Desktop (`apps/desktop/src/renderer/src/App.tsx`) has **1 single-column screen** containing only Health + Sign In + Connect Bridge + Authorize Directory + `"Rotate Token"`. Meanwhile Web has no Devices & Workspaces management page. Both apps share `@atlas/shared-types` for DTOs, but share zero design tokens, styling, or workflow parity.
- **Why it fails:** ATLAS's defining promise is a **hybrid local + cloud operating environment**. Today Desktop feels like a throwaway pairing applet and Web feels blind to the local machine.
- **Proposed improvement:** Mirror the Obsidian Telemetry tokens in `apps/desktop/src/renderer/src/styles.css`, expand `window-security.ts` with the security-audited **method + regex path** allowlist (Section 4), transform Desktop into a unified 4-workspace hybrid app (**Missions**, **Approvals**, **Local Bridge & Workspaces**, **Health & Session**), and add `/capabilities` in Web for Tools, Devices & Workspaces.
- **Dependencies & affected components:** `apps/desktop/src/main/window-security.ts`, `apps/desktop/tests/window-security.test.ts`, `apps/desktop/src/renderer/src/**`, `apps/web/src/app/capabilities/page.tsx`.

### 3.11 Responsiveness & Accessibility — **Severity: Medium**
- **Current behaviour:** Good baseline (`ConfirmDialog` restores focus and handles `Escape`; tables have `md:hidden` card fallbacks; semantic `role="alert"`, `role="status"`, `aria-live="polite"`, and `aria-expanded` are used). Gaps: no skip-to-content link in `AppShell`; 10-link nav wraps awkwardly on `<1024px` with no mobile drawer; `ConfirmDialog` does not trap `Tab` focus inside the modal; `text-slate-500` on `bg-slate-950`/`bg-slate-900` drops below WCAG AA contrast (`~3.8:1`); older M2 pages lack consistent `focus-visible:ring-2`.
- **Why it fails:** Weakens keyboard accessibility, contrast readability, and laptop/tablet/mobile polish.
- **Proposed improvement:** Enforce WCAG AA contrast (`>= 4.5:1` for body/captions via calibrated surface-token muted ink), skip-to-content link, `Tab` focus trap in `ConfirmDialog`, mobile drawer nav, consistent `focus-visible` outlines, keyboard shortcuts (`Ctrl/Cmd+K`, `Escape`), and `prefers-reduced-motion` support.
- **Dependencies & affected components:** `apps/web/src/components/AppShell.tsx`, `apps/web/src/components/ui/ConfirmDialog.tsx`, `apps/web/src/app/globals.css`, M2 pages (`page.tsx`, `profile/page.tsx`, `settings/page.tsx`, `admin/page.tsx`).

### 3.12 Visual Consistency & Interaction Quality — **Severity: High**
- **Current behaviour:** Both `apps/web/src/app/globals.css` and `apps/desktop/src/renderer/src/styles.css` contain only `@import "tailwindcss";`. `apps/web/src/app/layout.tsx` uses raw system fonts, hardcodes `bg-slate-950 text-slate-100`, and still carries the M2 subtitle `"Authentication, RBAC & User Management"`. Border radii and surface opacities drift between M2 and M5 screens (`rounded-lg`/`xl`/`2xl`, `bg-slate-900/50`, `/60`, `/70`). `UserPreferences.theme` (`dark` / `light` / `system`) is stored in PostgreSQL and editable on `/settings`, yet never applied anywhere.
- **Why it fails:** Looks like a generic Tailwind dark-slate prototype with a broken Theme preference.
- **Proposed improvement:** Implement the **Obsidian Telemetry** token system (`Inter` + `JetBrains Mono` with `tabular-nums`, 4 calibrated surface layers, surgical accent roles, real `ThemeProvider` synced to `UserPreferences.theme`, subtle 150ms transitions).
- **Dependencies & affected components:** `apps/web/src/app/globals.css`, `apps/web/src/app/layout.tsx`, new `apps/web/src/lib/theme-context.tsx`, `apps/desktop/src/renderer/src/styles.css`.

---

## 4. Desktop IPC Allowlist Security Audit

Audit of `apps/desktop/src/main/window-security.ts:113-146` against FastAPI routers (`users.py`, `tasks.py`, `agents.py`, `dashboard.py`, `ws_tasks.py`):

### Key Security Findings
1. **Do NOT allow `/users/me/*` wildcard:** `apps/backend/src/atlas/api/v1/users.py:114-161` exposes destructive cookie/CSRF-coupled lifecycle routes (`POST /users/me/deactivate`, `POST /users/me/delete`), plus `/users/me/security-events` and `/users/me/sessions*`. Only `GET /users/me` and `GET /users/me/preferences` are needed in Desktop.
2. **Do NOT allow `/realtime/tickets` in Desktop:** Renderer CSP enforces `connect-src 'none'`, so the renderer cannot open WebSockets. Keeping `/realtime/tickets` blocked alongside `/bridge/ticket` minimizes token-minting exposure; Desktop will use visibility-aware IPC polling.
3. **Do NOT allow `/agents` mutations in Desktop:** Least privilege — Desktop only needs read-only agent metadata (`GET /agents`, `GET /agents/{uuid}`). Agent creation, editing, versioning, and validation stay in Web Agent Studio.
4. **Upgrade from path-only to strict `method + regex path` validation:** Replacing `isAllowedApiSubPath(pathOnly)` with `isAllowedApiRoute(method, pathOnly)` blocks accidental method escalation (such as `PATCH /tools/{name}/{version}` or `POST /dashboard/summary`).
5. **Preserve `API_REQUEST_TIMEOUT_MS = 10_000` (`window-security.ts:38`):** Because `POST /tasks/{id}/plan` can exceed 10s during live Gemini inference, the Desktop renderer handles proxy timeout by polling `GET /tasks/{id}` (matching Web's 504 persisted-plan polling) instead of widening the global IPC timeout.

### Six Existing Electron Security Invariants (Must Remain Intact)
Verified by `apps/desktop/tests/window-security.test.ts` and `tests/e2e/desktop-packaged.e2e.mjs`:
1. `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`, `allowRunningInsecureContent: false`.
2. Direct renderer `fetch()` blocked by CSP `connect-src 'none'`.
3. Zero cookies stored in Electron `defaultSession`.
4. Pre- and post-normalization path traversal (`%2e`, `%2f`, `%5c`, control chars, `..`, fragments) and header spoofing (`X-ATLAS-Desktop-Client`, `Origin`, `Cookie`, `Sec-Fetch-Mode`, `X-Forwarded-For`) strictly rejected.
5. `/bridge/ticket` (and `/realtime/tickets`, `/admin/*`) strictly blocked from renderer IPC proxy.
6. `window.open` denied; navigation locked to dev origin or packaged renderer `file://` URL; external URLs restricted to `https:` or localhost `http:`.

*(The approved minimal `method + regex path` allowlist table and explicitly blocked paths list live in `docs/ATLAS_PRODUCT_EXPERIENCE_BLUEPRINT.md` Section 6.)*

---

## 5. Existing Test & Security Invariant Preservation Map

| Invariant / Test Suite | Exact Contract That Must Stay True | Planned Alignment |
|---|---|---|
| **F5 Own-Scope Queries** | Web/Desktop list calls (`/tasks`, `/approvals`, `/executions`) always pass explicit `user_id=<self>`; `GET /dashboard/summary` stays strictly own-scope even for `ADMIN`. | Unchanged across all Waves. |
| **D4 Owner-Only Decisions** | Only the execution/approval owner may approve or reject; `ADMIN`/`SUPER_ADMIN` see read-only view (`SUPER_ADMIN` may cancel pending approvals only). | Unchanged in `DecisionPanel`, `InlineApprovalGate`, and Desktop `ApprovalsView`. |
| **T12 / T13 Output Safety** | All untrusted outputs/inputs render strictly as escaped text via `TextOutputViewer` (collapsed by default with sensitivity notice); Dashboard never renders raw output/input JSON. | Unchanged across all Waves. |
| **Auth / Cookie / CSRF Hygiene** | Web keeps access tokens in memory only, `atlas_refresh_token` stays HttpOnly, `localStorage` & `sessionStorage` stay empty, React StrictMode single-refresh dedupe holds. | Unchanged; `tests/e2e/web-auth.e2e.mjs` updated only if `/` copy changes while keeping every security assertion intact. |
| **WebSocket Ticket Hygiene** | `WS /api/v1/ws/tasks/{task_id}` URLs never contain `ticket=` or `token=`; tickets sent in first UTF-8 JSON frame; sequence deduplication prevents duplicates across backend restarts. | Unchanged. |
| **Hash-Bound Approvals** | `approveAction` always submits the exact 64-hex `expected_action_hash`; high/critical risk always requires `ConfirmDialog`. | Unchanged across Web inline approval, split-pane triage, and Desktop. |
| **M5 E2E Expectations** | `tests/e2e/web-m5.e2e.mjs` asserts `/register` redirect, read-only `/agents`, and Journeys 1–8. `apps/web/tests/components/agents-page.test.tsx` asserts zero mutation controls. | Approved alignment: update post-auth redirect to `/dashboard`, and test **both** read-only enforcement (without `agents:manage:own`) and full Agent Studio (with `agents:manage:own`). |
