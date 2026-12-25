# ATLAS — Milestone 7: Product Experience Transformation — Architecture & Implementation Plan

> **Document Status:** **COMPLETE** — Milestone 7 Verified & Approved for Final Commit (No Remote Push)
> **Scope Executed:** M6-7 Closure (`3b5a3c8`) + Wave 5b Capabilities Hub (`e3a10c4`) + Wave 7 Electron Desktop (`8784464`) + Wave 8 Verification, UX Fixes & Final Closure Gate
> **Git Baseline:** Branch `main` at commit `87844643f07ccd9a309bb9fab1c51262abb5b582` (followed by final M7 verification & Desktop UX polish commit)
> **Alembic Migration Head:** `0005_m6_memory_knowledge (head)` (verified live against PostgreSQL 17)
> **Cross-References:**
> - [ATLAS_TECHNICAL_BLUEPRINT.md](./ATLAS_TECHNICAL_BLUEPRINT.md)
> - [ATLAS_PRODUCT_EXPERIENCE_AUDIT.md](./ATLAS_PRODUCT_EXPERIENCE_AUDIT.md)
> - [ATLAS_PRODUCT_EXPERIENCE_BLUEPRINT.md](./ATLAS_PRODUCT_EXPERIENCE_BLUEPRINT.md)
> - [ATLAS_M6_IMPLEMENTATION_PLAN.md](./ATLAS_M6_IMPLEMENTATION_PLAN.md)

---

## 1. Executive Summary & Repository Reality Audit

Before designing M7 implementation waves, the live repository was audited rather than assuming previous milestone reports matched current disk state. Two critical findings govern how M7 must execute:

1. **M6 Completion Gate Is NOT Yet Closed (M6-7 Pending):**
   Phases **M6-0 through M6-6** are committed and verified on `main` (head commit `e023f17`). However, **Phase M6-7** (PostgreSQL lexical OR-fallback + noise guardrails, isolated temp `KNOWLEDGE_DIR` in E2E, `HybridSearchPanel` badge polish, opt-in live Gemini smoke test, and closure update of `docs/ATLAS_M6_IMPLEMENTATION_PLAN.md`) has **not** been implemented yet. Per the non-negotiable completion gate rule, **M6-7 must be executed and committed before M7 code work begins**.
2. **Most Requested Web M7 Surfaces (Waves 1–4, Agent Studio, Memory Hub & Account) Are Already Built:**
   Prior committed work (`018a02b`, `54bac33`, `e023f17`) already delivered the **Obsidian Telemetry** design system, adaptive shell, Command Center, Mission Studio + SVG DAG, Approval Center + authoritative `DecisionPanel`, Execution Explorer, Agent Studio, Memory & Knowledge Hub (`/memory`), and polished Account/Settings/Sessions/Admin views inside `apps/web`. Rebuilding those surfaces from scratch would create unnecessary churn and regression risk. The genuine unbuilt M7 deliverables are:
   - **Capabilities Hub (`/capabilities`)** in `apps/web` (Tools catalog + admin toggle, Paired Devices, Authorized Workspaces).
   - **Electron Desktop Transformation (`apps/desktop`)** (Obsidian Telemetry renderer parity, strict `method + regex path` IPC allowlist expansion preserving all 6 security invariants, and 4 unified hybrid workspaces).
   - **Final Cross-Surface Verification & Independent UX Review (Wave 8)**.

### 1.1 Verified Commit History on `main`

| Commit | Scope Delivered |
|---|---|
| `018a02b` | `feat(web): complete waves 0-4 product experience transformation` (Obsidian Telemetry tokens/theme, Adaptive AppShell, CommandPalette, SystemStatusPill, ToastProvider, Command Center `/dashboard`, Mission Studio `/tasks/new` & `/tasks/[taskId]`, MissionDagCanvas, Approval Center `/approvals`, Execution Explorer `/executions`) |
| `54bac33` | `feat(web): complete wave 5 agent studio and account polish` (`/agents`, `/agents/[agentId]`, `/profile`, `/settings`, `/sessions`, `/admin`) |
| `6f3e839` | `feat(m6): add memory and knowledge foundation schema and pgvector migration` (M6-0 plan + M6-1 schema, `VectorCompat(768)`, `gemini-embedding-001`, Alembic `0005_m6_memory_knowledge`) |
| `5e9ee14` | `feat(m6): implement privacy-aware memory engine and hybrid retrieval` (M6-2) |
| `5fd37ea` | `feat(m6): implement secure knowledge document pipeline` (M6-3) |
| `f43dbbc` | `feat(m6): implement lightweight conversations backend` (M6-4) |
| `a06fca3` | `feat(m6): integrate memory with intelligence and task planning` (M6-5 + `retry_task` forwarding remediation) |
| `e023f17` | `feat(m6): add web memory and knowledge hub` (M6-6: `@atlas/shared-types`, `api-client.ts`, `/memory`, `RetrievedContextPanel`, opt-in memory toggles, nav integration) |

### 1.2 Already-Implemented vs. Remaining M7 Delta Truth Table

| Nominal M7 Wave | Surface / Area | Actual Repository Status | Planned Action |
|---|---|---|---|
| **Wave 0** | Foundation & Plan (`docs/ATLAS_M7_IMPLEMENTATION_PLAN.md`) | **Complete** | Updated with Wave 8 verification evidence below |
| **Wave 1** | Obsidian Telemetry Design System & Adaptive Shell (`apps/web`) | **Complete (`018a02b`)** — `globals.css`, `theme-context.tsx`, `AppShell.tsx`, `CommandPalette.tsx`, `SystemStatusPill.tsx`, `ToastProvider.tsx`, `ShellStatusContext.tsx`, `components/ui/*` | Audited in Wave 8 (zero regressions) |
| **Wave 2** | Command Center & Entry Experience (`/`, `/login`, `/register`, `/dashboard`) | **Complete (`018a02b`, updated `e023f17`)** — `/dashboard` default post-auth redirect with sanitized `?next=`, `GoalLauncher` w/ opt-in memory toggle, `TaskLifecycleBar`, `SummaryCards`, `RecentActivity`, `SystemIntelligencePanel` | Audited in Wave 8 (`1440` dark/light screenshots verified) |
| **Wave 3** | Mission Studio & Mission DAG (`/tasks`, `/tasks/new`, `/tasks/[taskId]`) | **Complete (`018a02b`, updated `e023f17`)** — `MissionDagCanvas`, `MissionNodeInspector`, `IntentBriefCard`, `FailureRecoveryCard`, `RetrievedContextPanel`, WS ticket stream | Audited in Wave 8 (regression + E2E passing) |
| **Wave 4** | Approval Center & Execution Explorer (`/approvals*`, `/executions*`) | **Complete (`018a02b`)** — split-pane triage, authoritative `DecisionPanel`, `policy-reasons.ts`, safe click-to-reveal viewers, artifact download | Audited in Wave 8 (regression + E2E passing) |
| **Wave 5** | Agent Studio (`/agents*`) & Capabilities Hub (`/capabilities`) | **Complete (`54bac33` + `e3a10c4`)** — Agent Studio + `/capabilities` Hub (`CapabilitiesHub`, `ToolCatalogPanel`, `ToolDetailDrawer`, `DevicesPanel`, `WorkspacesPanel`) | Verified via Vitest, E2E, and 4-viewport dark/light screenshots |
| **Wave 6** | Memory & Knowledge Hub (`/memory`) & Account (`/profile`, `/settings`, `/sessions`, `/admin`) | **Complete (`54bac33`, `e023f17`, `3b5a3c8`)** — M6-7 retrieval fallback, E2E temp storage isolation & `HybridSearchPanel` badge polish closed | Verified via live PG17 + M6 E2E |
| **Wave 7** | Electron Desktop (`apps/desktop`) | **Complete (`8784464` + 2 Wave 8 UX fixes)** — strict `method + regex` allowlist, Obsidian Telemetry dark/light CSS (`connect-src 'none'`), 4 hybrid workspaces (`Bridge`, `Missions`, `Approvals`, `Health & Session`) | Verified via 40 Vitest tests, packaged `ATLAS Desktop.exe`, 7 security probes & screenshots |
| **Wave 8** | Final Regression, Visual/A11y Audit & Independent UX Review | **COMPLETE** | See Section 11 below |

---

## 2. M6 Completion Gate Assessment (Prerequisite Before M7 Code Work)

### 2.1 Verified M6-0 through M6-6 Baseline
- Latest commit: `e023f17` (`feat(m6): add web memory and knowledge hub`).
- Live Alembic status: `0005_m6_memory_knowledge (head)`.
- Baseline verification recorded at `e023f17`: backend pytest `165/165` + Ruff `0` errors; web Vitest `23/23` files (`163/163` tests); desktop Vitest `6/6` files (`28/28` tests); `pnpm build:web` (`21/21` pages); `web-auth`, `web-m5`, and `web-m6-memory` E2E passing.

### 2.2 Remaining M6-7 Items (Must Complete & Commit Before Starting M7 Wave 5b / Wave 7)

| # | Item | Target File(s) | Exact Requirement |
|---|---|---|---|
| **M6-7.1** | **PostgreSQL Lexical Retrieval OR-Fallback & Noise Guardrails** | `apps/backend/src/atlas/memory/retrieval.py` + integration/unit tests | Replace single-tier `plainto_tsquery('english', query)` AND-only behavior (which returns 0 lexical hits whenever a natural-language objective contains an extra token absent from stored memories/chunks) with a safe **3-tier FTS fallback**: Tier 1 exact AND → Tier 2 sanitized `[a-z0-9_]+` stopword-stripped OR with minimum overlap/rank guardrails and `0.5` score discount → Tier 3 short-query ILIKE fallback, maintaining SQLite parity and live PG17 integration coverage. |
| **M6-7.2** | **E2E Upload Isolation & Script Wiring** | `tests/e2e/web-m6-memory.e2e.mjs`, root `package.json` | Pass an isolated temporary `KNOWLEDGE_DIR` env var and remove it in `finally` so `apps/backend/data/` is never created in the repository; update the E2E mission objective to a realistic extra-word natural-language query exercising Tier 2 fallback; add `"test:e2e:web:m6"` script to root `package.json`. |
| **M6-7.3** | **Hybrid Search Badge Polish** | `apps/web/src/components/memory/HybridSearchPanel.tsx` | Currently renders `retrieval_mode` pill (`"Lexical Only"`) right next to `<EmbeddingStatusBadge status={result.embedding_status} />`, which can display two identical `"LEXICAL ONLY"` pills side by side. Label `retrieval_mode` distinctly (e.g., `Mode: Hybrid RRF` / `Mode: Lexical Only`) from embedding status. |
| **M6-7.4** | **Opt-In Live Gemini Smoke Test** | `apps/backend/tests/integration/test_gemini_live_opt_in.py` | Gated strictly behind `ATLAS_RUN_LIVE_GEMINI_TESTS=1` so offline CI stays deterministic; verifies live `gemini-embedding-001` (`output_dimensionality=768`) embedding and extraction calls against configured API key without weakening fail-closed privacy rules. |
| **M6-7.5** | **M6 Closure Documentation** | `docs/ATLAS_M6_IMPLEMENTATION_PLAN.md` | Update document status header (currently still reads *Authorized Scope: M6-0 + M6-1 Only*) and record final M6 verification evidence table including M6-7 results. |

> [!IMPORTANT]
> **Gate Rule:** Do **not** begin Wave 5b (`/capabilities`) or Wave 7 (`apps/desktop`) code edits until M6-7 passes verification and is reviewed/committed.

---

## 3. Existing Architecture Assessment

### 3.1 Web Application (`apps/web`)
- **Stack:** Next.js 15 App Router, React 19, TypeScript, Tailwind CSS v4, `@atlas/shared-types`.
- **API Client:** `apps/web/src/lib/api-client.ts` (1,340 lines, `AtlasApiClient`). Already wraps Auth, M2 Users/Admin, Approvals, Executions + Artifact Downloads, Tasks, Agents (including create/edit/version/validate), Tools (`listTools`), Devices (`listDevices`), Workspaces (`listWorkspaces`), Dashboard Summary, Realtime Tickets, Memories, Knowledge Documents, and Task Context.
- **Routes (22 existing `page.tsx` files):**
  `/`, `/admin`, `/agents`, `/agents/[agentId]`, `/approvals`, `/approvals/[approvalId]`, `/auth/callback/google`, `/dashboard`, `/executions`, `/executions/[executionId]`, `/forgot-password`, `/login`, `/memory`, `/profile`, `/register`, `/reset-password`, `/sessions`, `/settings`, `/tasks`, `/tasks/new`, `/tasks/[taskId]`, `/verify-email`.
- **Component Domains (8 directories under `apps/web/src/components/`):** `agents`, `approvals`, `dashboard`, `executions`, `memory`, `shell`, `tasks`, `ui`.
- **Auth & Realtime Security:** In-memory access token, HttpOnly `atlas_refresh_token` cookie, `atlas_csrf_token` double-submit header on cookie-authenticated/M6 mutations, single-use realtime tickets via `POST /realtime/tickets` (no tokens in WS URLs).

### 3.2 Backend (`apps/backend`)
- **Stack:** Python 3.13 + FastAPI modular monolith, SQLAlchemy 2 (async), Alembic (`0005_m6_memory_knowledge (head)`), PostgreSQL 17 (`pgvector/pgvector:pg17`), Redis 7 + ARQ workers.
- **Capabilities Endpoints Already Implemented (Zero Backend Changes Required for M7):**
  - `apps/backend/src/atlas/api/v1/tools.py`:
    - `GET /api/v1/tools` (`tools:read`) — query params `category`, `enabled_only`.
    - `GET /api/v1/tools/{name}` (`tools:read`) — optional `version` query param.
    - `PATCH /api/v1/tools/{name}/{version}` (`tools:manage`) — body `{ is_enabled: boolean }`, records `tool.availability_updated` audit log.
  - `apps/backend/src/atlas/api/v1/devices.py`:
    - `POST /api/v1/devices`, `GET /api/v1/devices`, `POST /api/v1/devices/{device_id}/revoke` (`devices:manage:own`).
    - `POST /api/v1/workspaces`, `GET /api/v1/workspaces`, `DELETE /api/v1/workspaces/{workspace_id}` (`workspaces:manage:own`).
    - `POST /api/v1/bridge/ticket` (`bridge:connect:own` — desktop main-process internal only).
- **Important Security Observation:** `tools.py` and `devices.py` mutations authenticate via `Authorization: Bearer` header (`require_permissions`) and do not call `enforce_csrf_if_cookie_present`. This is safe against cookie-based CSRF when Bearer tokens are sent, and `api-client.ts` will pass `includeCsrf: true` consistently only when appropriate (note: existing M3–M5 methods in `api-client.ts` omit `includeCsrf`, while M2/M6 methods include it).

### 3.3 Electron Desktop (`apps/desktop`)
- **Stack:** Electron 35, `electron-vite` 3.1, React 19, Tailwind CSS v4, `@atlas/shared-types`.
- **Source Footprint (14 files under `apps/desktop/src/`):**
  - `main/index.ts` (362 lines) — window creation, navigation/window-open guards, IPC handlers (`atlas:get-app-info`, `atlas:open-external`, `atlas:api-request`, `atlas:bridge-get-status`, `atlas:bridge-connect`, `atlas:bridge-disconnect`, `atlas:workspace-pick-directory`, `atlas:workspace-list-local`, `atlas:workspace-remove-local`, `atlas:workspace-clear-local`).
  - `main/window-security.ts` (305 lines) — `getSecureWebPreferences`, `isAllowedExternalUrl`, `isAllowedNavigationUrl`, `isTrustedSenderFrameUrl`, prefix-based `isAllowedApiSubPath`, `validateApiRequest`, `buildValidatedApiUrl`, `validateWorkspaceAccessMode`, `validateRootPathHash`, `buildInternalMainApiUrl`.
  - `main/bridge/` (`device-identity.ts`, `local-executor.ts`, `protocol.ts`, `workspace-guard.ts`, `ws-client.ts`).
  - `preload/index.ts` (85 lines) — typed `contextBridge.exposeInMainWorld("atlasDesktop", ...)`.
  - `renderer/index.html` — strict CSP `default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'none';`.
  - `renderer/src/styles.css` — currently 1 line (`@import "tailwindcss";`).
  - `renderer/src/App.tsx` (622 lines) — single-pane M1/M3 login + Local Execution Bridge utility (`max-w-2xl`), with no missions, approvals, or Obsidian Telemetry shell.
  - `renderer/src/bridge-controller.ts`, `desktop-logout.ts`, `main.tsx`.
- **Existing Verified Security Baseline:**
  - `apps/desktop/tests/window-security.test.ts` (223 lines; part of 28 passing desktop Vitest tests).
  - `tests/e2e/desktop-packaged.e2e.mjs` (272 lines; 6 live packaged Electron security probes against `ATLAS Desktop.exe`).

---

## 4. M7 Architecture & Component Breakdown (Delta-Focused)

```mermaid
flowchart LR
    subgraph Shared["packages/shared-types"]
        Types["Shared DTOs & Contracts\n(ToolDefinitionItem, DeviceItem,\nWorkspaceItem, Task, Approval, Agent)"]
    end

    subgraph Web["apps/web (Next.js 15 — Obsidian Telemetry)"]
        ExistingWeb["Existing Verified Surfaces\n• Shell, Command Center (/dashboard)\n• Mission Studio (/tasks*) + DAG\n• Approvals (/approvals*) & Executions (/executions*)\n• Agent Studio (/agents*), Memory (/memory)\n• Account (/profile, /settings, /sessions, /admin)"]
        CapHub["NEW in M7 Wave 5b:\nCapabilities Hub (/capabilities)\n• ToolCatalogPanel + ToolDetailDrawer\n• DevicesPanel\n• WorkspacesPanel"]
    end

    subgraph Desktop["apps/desktop (Electron 35 — Obsidian Telemetry)"]
        ShellD["NEW in M7 Wave 7:\nDesktopShell (4 Hybrid Workspaces)\n• MissionsView\n• ApprovalsView\n• BridgeWorkspacesView\n• HealthSessionView"]
        IPC["Hardened IPC Proxy\n(Method + Exact Regex Allowlist\nconnect-src 'none' · Zero Cookies)"]
        Bridge["Main-Process Ed25519 WS Bridge\n(/bridge/ticket internal only)"]
    end

    API["FastAPI Backend /api/v1 (M1–M6 Unchanged)"]

    Types --> ExistingWeb & CapHub & ShellD
    ExistingWeb --> API
    CapHub --> API
    ShellD --> IPC --> API
    ShellD --> Bridge --> API
```

### 4.1 Module A — Capabilities Hub (`/capabilities`) in `apps/web` (Wave 5b)
Reuses existing M3 endpoints and Obsidian Telemetry primitives (`EmptyState`, `ErrorState`, `LoadingState`, `ConfirmDialog`, `useToast`):

- `apps/web/src/app/capabilities/page.tsx`
  - Client page wrapped in `AppShell` and auth check. Gates access on `tools:read || devices:manage:own || workspaces:manage:own` (renders clean permission-denied state if user holds none).
- `apps/web/src/components/capabilities/CapabilitiesHub.tsx`
  - Tabbed workspace supporting URL-synced tab selection (`?tab=tools|devices|workspaces`, defaulting to the first tab the user has permission to read).
  - Compact telemetry strip summarizing real backend counts (enabled tools / total tools, online devices / enrolled devices, active workspaces).
- `apps/web/src/components/capabilities/ToolCatalogPanel.tsx` & `ToolDetailDrawer.tsx`
  - Displays all canonical tools returned by `GET /tools?enabled_only=false` (with fallback to `enabled_only=true` if needed), filterable by `category`, `default_target`, `default_risk_class`, and enabled state, plus client-side search over `display_name`, `name`, and `description`.
  - `ToolDetailDrawer` displays description, allowed targets, required permissions, `timeout_seconds`, `max_timeout_seconds`, `max_output_bytes`, `requires_workspace`, `supports_cancellation`, `network_access`, `is_prohibited_autonomous`, and collapsed-by-default JSON `input_schema` / `output_schema` + `schema_hash`.
  - **RBAC-gated mutation:** Enable/Disable toggle calls `PATCH /tools/{name}/{version}` **only** when user holds `tools:manage` (confirmed via `ConfirmDialog`, with clear toast feedback and state refresh). Standard users remain strictly read-only.
- `apps/web/src/components/capabilities/DevicesPanel.tsx`
  - Lists enrolled desktop devices (`GET /devices`), showing name, platform, `status` badge (`online`/`offline`/`revoked`), `last_seen_at`, created timestamp, and expandable technical fingerprint (`public_key_fingerprint`, `id`).
  - `ConfirmDialog`-gated **Revoke Device** button calling `POST /devices/{device_id}/revoke` (disabled when already `revoked`).
- `apps/web/src/components/capabilities/WorkspacesPanel.tsx`
  - Lists active authorized local workspaces (`GET /workspaces`), showing `label`, `display_path`, `access_mode` badge (`read_only` / `read_write`), associated device name/ID, and `created_at`.
  - `ConfirmDialog`-gated **Remove Workspace** button calling `DELETE /workspaces/{workspace_id}`.
- **Shell Integration:**
  - `apps/web/src/components/AppShell.tsx`: Add `{ href: "/capabilities", label: "Capabilities", icon: <IconCapabilities /> }` under the `Capabilities` section (gated on `tools:read || devices:manage:own || workspaces:manage:own`), plus `resolveSectionLabel` mapping `/capabilities` → `"Capabilities Hub"`.
  - `apps/web/src/components/shell/CommandPalette.tsx`: Add `Capabilities Hub` navigation entry under the same permission guard.

### 4.2 Module B — Electron Desktop Transformation (`apps/desktop`) (Wave 7)
Transforms the minimal M1/M3 foundation shell into a cohesive Obsidian Telemetry hybrid desktop client while preserving **every** existing Electron security invariant and E2E selector contract.

- **Main-Process IPC Allowlist Upgrade (`apps/desktop/src/main/window-security.ts`):**
  - Replace prefix-only `isAllowedApiSubPath(pathOnly)` with strict **`method + exact regex path` matching** (`isAllowedApiRoute(method, pathOnly)`), validated both pre-normalization (`validateApiRequest`) and post-normalization (`buildValidatedApiUrl`, receiving `method`).
  - Keep existing `API_REQUEST_TIMEOUT_MS = 10_000`, `MAX_API_BODY_BYTES = 65_536`, `MAX_API_RESPONSE_BYTES = 262_144`, `ALLOWED_API_REQUEST_HEADERS`, and `X-ATLAS-Desktop-Client` main-only injection untouched.
- **Renderer Styling & CSP (`apps/desktop/src/renderer/src/styles.css`, `index.html`):**
  - Port Obsidian Telemetry dark/light CSS custom properties into `styles.css` (using `[data-theme="dark" | "light"]`).
  - **Zero external font fetches** — keep `index.html` CSP verbatim (`default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'none';`) and map `--atlas-font-sans` / `--atlas-font-mono` to crisp offline system sans and monospace stacks matching Inter/JetBrains Mono metrics.
- **Modular Renderer Architecture (`apps/desktop/src/renderer/src/`):**
  - `lib/desktop-api.ts`: Typed wrapper over `window.atlasDesktop.apiRequest`, automatic explicit Bearer attachment, single-flight 401 token refresh via `POST /auth/desktop/refresh` (tokens kept strictly in React memory), safe error envelope parsing, and graceful `POST /tasks/{id}/plan` timeout recovery (polls `GET /tasks/{id}` when planning exceeds `API_REQUEST_TIMEOUT_MS` rather than duplicating tasks).
  - `components/DesktopShell.tsx`: Unauthenticated Obsidian Telemetry Sign-In screen + live backend liveness/readiness telemetry bar (`ATLAS 0.1.0 (ok)`, `READY`, `Check Backend`). Authenticated compact left rail with 4 in-app views (React state only — never alters `file://` URL):
    1. **Missions** (`MissionsView`)
    2. **Approvals** (`ApprovalsView`, with live pending count badge via visibility-aware IPC polling)
    3. **Local Bridge & Workspaces** (`BridgeWorkspacesView`)
    4. **Health & Session** (`HealthSessionView`)
  - `components/MissionsView.tsx`: Goal creation (`POST /tasks` with idempotency key + `POST /tasks/{id}/plan`), own-scope task list (`GET /tasks?user_id=<self>`), mission detail (`GET /tasks/{id}`), step list with status indicators, event timeline (`GET /tasks/{id}/events`), and `execute` / `cancel` / `retry` controls. Resolves agent names read-only via `GET /agents`.
  - `components/ApprovalsView.tsx`: Own-scope approval queue (`GET /approvals?user_id=<self>`), risk badge, expiration timestamp, collapsed technical payload viewer, full 64-hex `action_hash` inspection, and explicit high-risk confirmation before calling `POST /approvals/{id}/approve` (with exact `expected_action_hash`), `reject`, or `cancel`.
  - `components/BridgeWorkspacesView.tsx`: Styled Obsidian Telemetry upgrade of the existing Local Execution Bridge panel (device status dot, heartbeat, active runs, Connect/Disconnect Bridge, `read_only` / `read_write` access mode selector, Authorize Directory…, workspace list & Remove).
  - `components/HealthSessionView.tsx`: Compact backend health/readiness telemetry (`/health` + `/ready`), user identity & role summary, read-only theme sync from `GET /users/me/preferences` (plus local session toggle), **Rotate Token**, and **Sign Out**.
  - **Backward-Compatibility Contract for `tests/e2e/desktop-packaged.e2e.mjs`:**
    Keep the following strings, roles, and test IDs intact on the authenticated/unauthenticated surfaces:
    - `ATLAS 0.1.0 (ok)` and `READY` visible immediately on launch (without requiring sign-in).
    - Placeholders `you@example.com`, `Password`, and button `Sign In`.
    - Exact notice strings: `"Signed in via Desktop IPC proxy (token pair held in memory)."`, `"Desktop session token rotated."`, `"Signed out."`.
    - Heading `"Local Execution Bridge"` and `data-testid="bridge-status-state"` (either default authenticated view lands on Local Bridge & Workspaces OR renders the bridge status heading cleanly — default landing on **Local Bridge & Workspaces** guarantees zero breakage and surfaces the desktop's primary differentiator immediately).
    - Buttons `"Rotate Token"` and `"Sign Out"` accessible from the shell/header or default authenticated view.

---

## 5. Route & Navigation Structure

### 5.1 Web Routes (`apps/web/src/app` — 22 Existing + 1 New)

| Route | Nav Section | RBAC / Auth Gate | Status |
|---|---|---|---|
| `/` | Operations (`Overview`) | Public / Auth-aware | Existing verified |
| `/dashboard` | Operations (`Dashboard`) | `tasks:read:own` | Existing verified |
| `/tasks` | Operations (`Tasks`) | `tasks:read:own` | Existing verified |
| `/tasks/new` | Top Bar `+ New Mission` / Cmd+K | `tasks:create` | Existing verified |
| `/tasks/[taskId]` | Mission Detail | `tasks:read:own` (owner check) | Existing verified |
| `/approvals` | Operations (`Approvals` + badge) | `approvals:read:own` | Existing verified |
| `/approvals/[approvalId]` | Approval Detail | `approvals:read:own` (owner check) | Existing verified |
| `/executions` | Operations (`Executions`) | `executions:read:own` | Existing verified |
| `/executions/[executionId]` | Execution Detail | `executions:read:own` (owner check) | Existing verified |
| `/agents` | Capabilities (`Agents`) | `agents:read` | Existing verified |
| `/agents/[agentId]` | Agent Studio Detail | `agents:read` (`agents:manage:own` for edits) | Existing verified |
| `/memory` | Capabilities (`Memory`) | `memories:read:own \|\| knowledge:read:own` | Existing verified (`e023f17`; badge polish in M6-7) |
| **`/capabilities`** | **Capabilities (`Capabilities`)** | **`tools:read \|\| devices:manage:own \|\| workspaces:manage:own`** | **NEW in M7 Wave 5b** |
| `/profile` | Account Popover | Authenticated | Existing verified |
| `/settings` | Account Popover | Authenticated | Existing verified |
| `/sessions` | Account Popover | Authenticated | Existing verified |
| `/admin` | Account Popover | `users:list` | Existing verified |
| `/login`, `/register`, `/forgot-password`, `/reset-password`, `/verify-email`, `/auth/callback/google` | Public Auth Header | Public | Existing verified |

### 5.2 Electron Desktop Navigation (`apps/desktop` — Single-Page `file://` Safe Views)

| View Key | Rail Label | Primary Purpose | Backend Calls Used (All via IPC Proxy) |
|---|---|---|---|
| `bridge` *(default after sign-in)* | `Bridge` | Local Execution Bridge status, Ed25519 connect/disconnect, local workspace authorization & revocation | `GET /workspaces`, `DELETE /workspaces/{id}`, plus main-process bridge IPC |
| `missions` | `Missions` | Quick goal submission, active/recent missions, steps, timeline, execute/cancel/retry | `GET /dashboard/summary`, `GET/POST /tasks`, `GET /tasks/{id}`, `POST /tasks/{id}/(plan\|execute\|cancel\|retry)`, `GET /tasks/{id}/events`, `GET /agents` |
| `approvals` | `Approvals` *(badge)* | Own-scope pending approval triage with hash verification & high-risk confirmation | `GET /approvals`, `GET /approvals/{id}`, `POST /approvals/{id}/(approve\|reject\|cancel)` |
| `health` | `Health & Session` | Backend liveness/readiness, user profile/permissions, theme preview, Rotate Token, Sign Out | `GET /health`, `GET /ready`, `GET /users/me`, `GET /users/me/preferences`, `POST /auth/desktop/refresh`, `POST /auth/desktop/logout` |

---

## 6. API Integration Contracts

### 6.1 Required `apps/web/src/lib/api-client.ts` Additions (Wave 5b Only)
All TypeScript DTOs (`ToolDefinitionItem`, `ToolListResponse`, `UpdateToolEnabledRequest`, `DeviceItem`, `WorkspaceItem`) already exist in `packages/shared-types/src/index.ts`. Only 4 client wrapper methods are needed:

| Method Name | HTTP Contract | Permission | Notes |
|---|---|---|---|
| `getToolDefinition(accessToken, name, version?)` | `GET /tools/{name}?version=...` | `tools:read` | Fetches single tool metadata/schema |
| `updateToolEnabled(accessToken, name, version, payload)` | `PATCH /tools/{name}/{version}` | `tools:manage` | Body: `UpdateToolEnabledRequest` (`{ is_enabled }`) |
| `revokeDevice(accessToken, deviceId)` | `POST /devices/{device_id}/revoke` | `devices:manage:own` | Marks device revoked & disconnects bridge |
| `deactivateWorkspace(accessToken, workspaceId)` | `DELETE /workspaces/{workspace_id}` | `workspaces:manage:own` | Deactivates authorized local workspace |

### 6.2 Approved Electron Desktop IPC Allowlist Matrix (`apps/desktop/src/main/window-security.ts`)

Retains all previously allowed routes (upgraded to strict method + exact regex matching) and adds strictly the approved endpoints from `docs/ATLAS_PRODUCT_EXPERIENCE_BLUEPRINT.md` Section 6.2:

| Route Pattern (Regex) | Allowed Methods | Category | Risk / Notes |
|---|---|---|---|
| `^/health$`, `^/ready$` | `GET` | Existing | Liveness & readiness probes |
| `^/auth/me$` | `GET` | Existing | Current identity check |
| `^/auth/logout-all$`, `^/auth/change-password$` | `POST` | Existing | Desktop session/password management |
| `^/auth/desktop/(register\|login\|refresh\|logout)$` | `POST` | Existing | Explicit desktop token-pair channel (zero cookies) |
| `^/auth/sessions$` | `GET` | Existing | List active sessions |
| `^/auth/sessions/[0-9a-fA-F-]{36}$` | `DELETE` | Existing | Revoke specific session |
| `^/auth/oauth/identities$` | `GET` | Existing | List linked OAuth identities |
| `^/auth/oauth/identities/[a-z0-9_-]+$` | `DELETE` | Existing | Unlink OAuth identity |
| `^/tools$` / `^/tools/[a-zA-Z0-9._-]+$` | `GET` | Existing | Read-only tool discovery (`PATCH /tools/*` blocked) |
| `^/executions$` / `^/executions/[0-9a-fA-F-]{36}$` | `GET` | Existing | Read-only execution inspection |
| `^/executions/[0-9a-fA-F-]{36}/(cancel\|retry\|reapproval)$` | `POST` | Existing | Scoped execution controls |
| `^/executions/[0-9a-fA-F-]{36}/artifacts$` | `GET` | Existing | Artifact metadata list |
| `^/approvals$` / `^/approvals/[0-9a-fA-F-]{36}$` | `GET` | Existing | Own-scope approvals |
| `^/approvals/[0-9a-fA-F-]{36}/(approve\|reject\|cancel)$` | `POST` | Existing | Hash-bound decisions |
| `^/devices$` | `GET`, `POST` | Existing | Own device listing/enrollment |
| `^/devices/[0-9a-fA-F-]{36}/revoke$` | `POST` | Existing | Own device revocation |
| `^/workspaces$` | `GET`, `POST` | Existing | Own workspace listing/registration |
| `^/workspaces/[0-9a-fA-F-]{36}$` | `DELETE` | Existing | Own workspace deactivation |
| **`^/dashboard/summary$`** | **`GET`** | **New (M7 Wave 7)** | Own-scope summary (`tasks:read:own`) |
| **`^/users/me$`** | **`GET`** | **New (M7 Wave 7)** | Identity + `permissions[]` (`profile:read:own`) |
| **`^/users/me/preferences$`** | **`GET`** | **New (M7 Wave 7)** | Read-only theme & default autonomy sync (`settings:read:own`) |
| **`^/tasks$`** | **`GET`, `POST`** | **New (M7 Wave 7)** | Own-scope task list (`user_id=<self>`) & goal creation |
| **`^/tasks/[0-9a-fA-F-]{36}$`** | **`GET`** | **New (M7 Wave 7)** | Task detail, plan & steps |
| **`^/tasks/[0-9a-fA-F-]{36}/(plan\|execute\|cancel\|retry)$`** | **`POST`** | **New (M7 Wave 7)** | Task lifecycle controls (policy/RBAC/approval enforced) |
| **`^/tasks/[0-9a-fA-F-]{36}/events$`** | **`GET`** | **New (M7 Wave 7)** | Narrative timeline polling |
| **`^/agents$`, `^/agents/[0-9a-fA-F-]{36}$`** | **`GET`** | **New (M7 Wave 7)** | Read-only agent resolution |

**Explicitly Blocked from Renderer IPC Proxy (Regression-Tested):**
- `/bridge/ticket` (main-process internal only via `buildInternalMainApiUrl`)
- `/realtime/tickets` (no renderer WebSockets under `connect-src 'none'`)
- `/admin`, `/admin/*` (zero admin surface in Desktop)
- `/auth/login`, `/auth/refresh`, `/auth/register`, `/auth/logout` (web cookie routes)
- `/users/me/deactivate`, `/users/me/delete`, `/users/me/security-events`, `PATCH /users/me`, `PATCH /users/me/preferences`
- `POST/PATCH/DELETE /agents*`, `PATCH /tools/*`, `PATCH/DELETE /tasks/*`
- Any percent-encoded, control-char, fragment, backslash, or double-slash path traversal attempt

### 6.3 Backend / Database Impact Confirmation
- **M7 Wave 5b (`/capabilities`) & Wave 7 (`apps/desktop`):** **Zero backend API changes and zero Alembic migrations required.**
- **Only backend change before M7 completion:** M6-7.1 retrieval fallback in `apps/backend/src/atlas/memory/retrieval.py` (closing Milestone 6).

---

## 7. Design System Specification — Obsidian Telemetry

Already implemented in `apps/web/src/app/globals.css` and ported verbatim (CSS variables only, offline-safe font stack) to `apps/desktop/src/renderer/src/styles.css` in Wave 7:

| Token | Signature Dark (Default) | Calibrated Light | Usage |
|---|---|---|---|
| `--atlas-bg-canvas` | `#070A10` | `#F6F8FB` | App backdrop |
| `--atlas-bg-rail` | `#0B0F17` | `#FFFFFF` | Navigation rail & bars |
| `--atlas-bg-surface` | `#101622` | `#FFFFFF` | Primary workspace panels |
| `--atlas-bg-elevated` | `#161E2E` | `#F1F5F9` | Popovers, drawers, hover rows |
| `--atlas-border-subtle` | `rgba(148, 163, 184, 0.12)` | `rgba(15, 23, 42, 0.08)` | Hairline dividers |
| `--atlas-border-strong` | `rgba(148, 163, 184, 0.24)` | `rgba(15, 23, 42, 0.16)` | Interactive controls & active borders |
| `--atlas-text-primary` | `#F1F5F9` | `#0F172A` | Headings & primary copy |
| `--atlas-text-secondary` | `#94A3B8` | `#475569` | Descriptions & metadata (WCAG AA ≥ 5.5:1) |
| `--atlas-text-muted` | `#7C8EA6` | `#64748B` | Captions & timestamps (WCAG AA ≥ 4.5:1) |
| `--atlas-accent-primary` | `#22D3EE` | `#0891B2` | Primary CTAs, active nav, focus rings |
| `--atlas-accent-ai` | `#818CF8` | `#4F46E5` | Reasoning, agents & intelligence cues |
| `--atlas-status-ok` | `#34D399` | `#059669` | Completed, healthy, online |
| `--atlas-status-warn` | `#FBBF24` | `#D97706` | Pending approval, medium risk, reconnecting |
| `--atlas-status-high` | `#FB923C` | `#EA580C` | High risk actions |
| `--atlas-status-danger` | `#F87171` | `#DC2626` | Failed, critical risk, revoked, denied |

- **Typography:** Web loads `Inter` (UI) and `JetBrains Mono` (`tabular-nums`, technical identifiers/hashes/durations/schemas) via `next/font/google`. Electron Desktop uses offline system font stacks (`"Inter", "Segoe UI", system-ui, sans-serif` and `"JetBrains Mono", "Cascadia Code", ui-monospace, monospace`) so zero outbound network requests occur under `connect-src 'none'`.
- **Motion & Accessibility:** Subtle opacity pulse strictly on live active/reconnecting states; 150ms transitions; full `@media (prefers-reduced-motion: reduce)` support; visible focus rings; keyboard-accessible tabs, drawers, and `ConfirmDialog` focus trapping.
- **Responsive Viewport Audit Targets:** `1440×900` (desktop), `1280×800` (laptop), `768×1024` (tablet), `390×844` (mobile) in both dark and light themes.

---

## 8. Delta-Driven Wave-by-Wave Implementation Plan

### Prerequisite Gate — M6-7 Closure
- **Deliverables:** M6-7.1 through M6-7.5 (Section 2.2).
- **Dependencies:** None (existing `e023f17` baseline).
- **Verification:** `uv run --directory apps/backend pytest -v`, PG17 integration tests, `uv run --directory apps/backend ruff check src tests`, `pnpm -r typecheck`, `pnpm test:web`, `node tests/e2e/web-m6-memory.e2e.mjs` (plus optional `ATLAS_RUN_LIVE_GEMINI_TESTS=1` smoke check).
- **Acceptance Criteria:** Zero `apps/backend/data/` residue after E2E; natural-language extra-word queries retrieve matching memories/chunks safely; single non-duplicated badge pair in `HybridSearchPanel`; `docs/ATLAS_M6_IMPLEMENTATION_PLAN.md` updated to closed status.
- **Rollback Strategy:** Isolated to retrieval helper, E2E script, one Web badge line, and opt-in test file — reversible cleanly without touching Alembic schema.

### Wave 0 — M7 Plan Documentation *(Completed Here)*
- **Deliverable:** `docs/ATLAS_M7_IMPLEMENTATION_PLAN.md`.
- **Verification:** `git status --short` shows only `?? docs/ATLAS_M7_IMPLEMENTATION_PLAN.md`.

### Waves 1–4 & 6 — Already-Delivered Web Surfaces (Audit Only — Zero Rewrites)
- Preserves verified Obsidian Telemetry shell, `/dashboard`, `/tasks*`, `/approvals*`, `/executions*`, `/agents*`, `/memory`, `/profile`, `/settings`, `/sessions`, and `/admin`. Only targeted regression checks run during Wave 8.

### Wave 5b — Capabilities Hub (`/capabilities`)
- **Affected Files:**
  - `[MODIFY]` `apps/web/src/lib/api-client.ts` (+4 methods from Section 6.1)
  - `[MODIFY]` `apps/web/src/components/AppShell.tsx` (add `/capabilities` nav link & section label)
  - `[MODIFY]` `apps/web/src/components/shell/CommandPalette.tsx` (add `/capabilities` entry)
  - `[NEW]` `apps/web/src/app/capabilities/page.tsx`
  - `[NEW]` `apps/web/src/components/capabilities/{CapabilitiesHub,ToolCatalogPanel,ToolDetailDrawer,DevicesPanel,WorkspacesPanel}.tsx`
  - `[NEW]` `apps/web/tests/components/capabilities-page.test.tsx`
  - `[NEW]` `tests/e2e/web-m7-capabilities.e2e.mjs`
- **Dependencies:** M6-7 gate closed.
- **Verification:** `pnpm -r typecheck`, `pnpm test:web`, `pnpm build:web`, `node tests/e2e/web-m7-capabilities.e2e.mjs`, 4-viewport dark/light screenshot audit.
- **Acceptance Criteria:** Tools list shows all canonical tools with accurate risk/target/schema drawer; `tools:manage`-only Enable/Disable toggle works with confirmation and audit record; non-admin users see strictly read-only tool controls; Devices & Workspaces list real records with `ConfirmDialog`-gated revoke/remove; empty/error/permission-denied states work cleanly.
- **Rollback Strategy:** Fully additive route + 4 client helpers + 2 nav entries; zero backend or DB changes.

### Wave 7 — Electron Desktop Transformation (`apps/desktop`)
- **Affected Files:**
  - `[MODIFY]` `apps/desktop/src/main/window-security.ts` (strict `method + exact regex path` allowlist)
  - `[MODIFY]` `apps/desktop/tests/window-security.test.ts` (comprehensive positive/negative route & method matrix tests)
  - `[MODIFY]` `apps/desktop/src/renderer/index.html` (preserve CSP verbatim; update body styling classes to Obsidian tokens)
  - `[MODIFY]` `apps/desktop/src/renderer/src/styles.css` (Obsidian Telemetry dark/light tokens, zero external font requests)
  - `[MODIFY]` `apps/desktop/src/renderer/src/App.tsx` (wire `DesktopShell` & state management while preserving all E2E contracts)
  - `[NEW]` `apps/desktop/src/renderer/src/lib/desktop-api.ts`
  - `[NEW]` `apps/desktop/src/renderer/src/components/{DesktopShell,MissionsView,ApprovalsView,BridgeWorkspacesView,HealthSessionView}.tsx`
  - `[NEW]` `apps/desktop/tests/desktop-views.test.tsx` (unit/component coverage for views, timeout recovery, approval hash validation, memory-only auth)
- **Dependencies:** M6-7 gate closed (can run sequentially after Wave 5b or in parallel once approved since file sets are disjoint).
- **Verification:** `pnpm -r typecheck`, `pnpm test:desktop`, `pnpm build:desktop`, `pnpm --filter @atlas/desktop package:dir`, `pnpm test:e2e:desktop`, plus desktop UI screenshot capture in dark/light mode.
- **Acceptance Criteria:** All 6 Electron security probes pass in packaged `ATLAS Desktop.exe`; new allowed IPC routes work while blocked paths/methods reject; `POST /tasks/{id}/plan` timeout recovers cleanly via `GET /tasks/{id}` polling; Approvals enforce 64-hex `expected_action_hash`; zero cookies & zero `localStorage` tokens; Obsidian Telemetry visual parity across all 4 desktop workspaces.
- **Rollback Strategy:** Self-contained inside `apps/desktop/`; zero Web or Backend mutations.

### Wave 8 — Final M7 Verification, Cross-Surface Audit & Independent UX Review
- Full regression sweep across Backend, Web, Desktop, Packaging, and live Docker-backed E2E suites.
- 4-viewport (`1440×900`, `1280×800`, `768×1024`, `390×844`) dark & light visual, overflow, contrast, and keyboard accessibility audit covering Web (`/capabilities` + spot-check of key M1–M6 routes) and Electron Desktop.
- Independent critical UX review identifying remaining polish opportunities vs. defects; fix any introduced regressions before presenting M7 for final commit approval.

---

## 9. Security Considerations

1. **RBAC & Tenant Isolation (F5 / F6):**
   - Web `/capabilities` gates mutations strictly on `tools:manage`, `devices:manage:own`, and `workspaces:manage:own`.
   - Desktop `MissionsView` and `ApprovalsView` always pass explicit `user_id=<self>` (`F5`) and rely on backend owner checks (`F6`).
2. **Approval Hash Integrity:**
   - Web continues using the authoritative `DecisionPanel` unchanged.
   - Desktop `ApprovalsView` must require exact 64-character SHA-256 `expected_action_hash` on `POST /approvals/{id}/approve` and high/critical risk confirmation dialogs — never auto-approve or bypass policy.
3. **Payload & Browser Storage Hygiene (T12 / T13):**
   - Tool schemas, execution outputs, and approval action payloads remain collapsed by default in safe viewers.
   - Zero access/refresh tokens in `localStorage` or `sessionStorage` on Web or Desktop. Web keeps HttpOnly `atlas_refresh_token` cookie; Desktop keeps tokens in React memory only and stores zero cookies.
4. **CSRF Note on Capabilities Endpoints:**
   - `PATCH /tools/{name}/{version}`, `POST /devices/{id}/revoke`, and `DELETE /workspaces/{id}` currently verify `Authorization: Bearer` tokens via `require_permissions` without cookie-CSRF checks. Because Web authenticates them via Bearer headers (never cookies alone), cross-site cookie forgery cannot reach them. Do not alter backend auth contracts in M7.
5. **All 6 Electron Security Invariants Preserved:**
   1. `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`, `allowRunningInsecureContent: false`.
   2. Strict renderer CSP (`connect-src 'none'`) — zero direct `fetch()` or WebSocket from renderer, zero external font fetches.
   3. Zero cookies persisted in Electron `defaultSession`.
   4. `X-ATLAS-Desktop-Client` injected exclusively by main process (blocked from renderer headers).
   5. Dual pre/post-normalization traversal defense + strict `method + exact regex path` allowlist.
   6. `/bridge/ticket` strictly internal to main process; top-level navigation and `window.open` locked to packaged renderer `file://` URL (or dev origin).
6. **Honest Google OAuth Disclosure:**
   - `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are **not** configured in the local `.env` environment. Live Google OAuth sign-in remains **unverified** and explicitly out of M7 scope.

---

## 10. Testing Strategy, Acceptance Criteria, Risks & Out-of-Scope

### 10.1 Exact Verification Commands (PowerShell-Safe)

```powershell
# Backend (M6-7 closure & regression)
uv run --directory apps/backend ruff check src tests
uv run --directory apps/backend pytest -v -m "not integration"
uv run --directory apps/backend pytest -v -m "integration"

# Monorepo Typecheck, Web & Desktop Unit/Build
pnpm -r typecheck
pnpm test:web
pnpm build:web
pnpm test:desktop
pnpm build:desktop

# Electron Packaging & Live E2E Suites
pnpm --filter @atlas/desktop package:dir
pnpm test:e2e:web
pnpm test:e2e:web:m5
node tests/e2e/web-m6-memory.e2e.mjs
node tests/e2e/web-m7-capabilities.e2e.mjs
pnpm test:e2e:desktop
```

### 10.2 Milestone 7 Definition of Done
1. Prerequisite **M6-7** is completed, verified, and committed (`docs/ATLAS_M6_IMPLEMENTATION_PLAN.md` closed; zero `apps/backend/data/` E2E residue).
2. Web **`/capabilities`** Hub is live, RBAC-gated, wired into `AppShell` and `CommandPalette`, verified via Vitest + live E2E + 4-viewport dark/light screenshots.
3. Electron **Desktop** runs all 4 Obsidian Telemetry hybrid workspaces with strict `method + exact regex path` IPC allowlist, passes all 6 live security probes inside packaged `ATLAS Desktop.exe`, and matches Web visual tokens without external font requests.
4. Zero regressions across all existing M1–M6 backend, web, desktop, and E2E suites.
5. Independent UX review completed with no unresolved critical/high defects.
6. Zero remote pushes performed; commits created only after explicit diff review and user approval.

### 10.3 Risk Register & Mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| `POST /tasks/{id}/plan` exceeds Electron `API_REQUEST_TIMEOUT_MS` (`10_000 ms`) | High | Do **not** raise the global IPC proxy timeout unnecessarily; detect timeout in `desktop-api.ts` and poll `GET /tasks/{id}` to recover persisted planning state safely without creating duplicate tasks. |
| Desktop UI refactor breaks `tests/e2e/desktop-packaged.e2e.mjs` selectors | High | Keep required headings, button labels, notice strings, `data-testid="bridge-status-state"`, and default authenticated landing view (`Bridge`) compatible with existing E2E assertions. |
| Electron `connect-src 'none'` blocks webfonts or inline API calls | Medium | Use offline system font stack in `apps/desktop/src/renderer/src/styles.css` and route 100% of API requests through `window.atlasDesktop.apiRequest`. |
| Light/dark theme contrast regressions in new `/capabilities` or Desktop panels | Medium | Use exclusively Obsidian Telemetry `--atlas-*` semantic variables; inspect screenshots at all 4 viewports in both themes. |
| Windows `win-unpacked` packaging file locks during `package:dir` | Low | Ensure no stray `ATLAS Desktop.exe` process is running before rebuilding `release/win-unpacked`. |
| Scope creep into Track B Workflow Studio or backend refactors | Medium | Track B remains strictly deferred; reject any unapproved backend/schema edits outside M6-7. |

### 10.4 Explicitly Out of Scope
- **Track B:** n8n-inspired visual Workflow Studio (`workflows*` tables, APIs, canvas).
- **Evaluation & Verification Engine** (Blueprint Section 5.10).
- **Multi-Agent Delegation / Sub-Agent Spawning**.
- **Local Ollama Provider / Dynamic Model Router**.
- **Dedicated Multi-Turn Chat UI**.
- **Live Google OAuth Verification** (requires real credentials not present in this environment).
- **Remote Git Pushes** or unapproved history modifications.

---

## 11. Wave 8 Final Verification & Independent UX Review Evidence

### 11.1 Commit Trail Verified on `main` (`ahead 3` of `origin/main`, No Push)
- `3b5a3c8` (`3b5a3c8ddd16b7bad3de2bfe2d790fb68c33590f`) — `feat(m6): complete m6-7 retrieval fallback, e2e isolation and verification` (9 files)
- `e3a10c4` (`e3a10c4f69e62951b9c412c8ef027ec7d6b033da`) — `feat(m7): implement capabilities hub` (13 files)
- `8784464` (`87844643f07ccd9a309bb9fab1c51262abb5b582`) — `feat(m7): transform electron desktop experience` (15 files)
- Alembic head verified live: `0005_m6_memory_knowledge (head)`; `apps/backend/data` absent (`False`).

### 11.2 Complete Test Matrix & Build Results

| Verification Check | Exact Result | Notes |
|---|---|---|
| `uv run --directory apps/backend ruff check src tests` | **PASS** (`All checks passed!`) | Zero lint errors |
| `uv run --directory apps/backend pytest -v -m "not integration"` | **159 passed, 35 deselected** (`75.58s`) | Zero failures |
| Live PG17 + Redis integration suite (incl. `test_memory_pgvector_integration.py`, `test_knowledge_pgvector_integration.py`, `test_conversations_pg_integration.py`, `test_task_memory_pg_integration.py`, `test_migrations.py`, `test_postgres_redis_integration.py`, `test_postgres_concurrency.py`, `test_postgres_m3_concurrency.py`, `test_m5_realtime_live.py`, `test_gemini_live_opt_in.py`) | **26 passed, 2 skipped** (`12.05s`) | `test_gemini_live_opt_in.py` skipped cleanly (`ATLAS_RUN_LIVE_GEMINI_TESTS` unset) |
| `uv run --directory apps/backend pytest -v -rs tests/integration/test_m3_live_e2e.py tests/integration/test_planning_live_integration.py tests/integration/test_sandbox_docker_integration.py` | **10 passed** (`27.08s`) | All previously unexecuted Docker/ARQ/WS/planning/Gemini-live tests passed; `0` leftover `atlas.managed=true` containers (corrects earlier miscount of 7) |
| `pnpm typecheck` (`@atlas/shared-types`, `@atlas/web`, `@atlas/desktop`) | **PASS** | Re-verified in Final Closure Gate |
| `pnpm test:web` | **24 files / 171 tests passed** (`9.85s`) | Zero failures (no Web/shared changes since Wave 8) |
| `pnpm test:desktop` | **7 files / 40 tests passed** (`1.57s`) | Re-verified in Final Closure Gate |
| `pnpm build:web` | **PASS** (`22/22` pages) | Shared JS `102 kB`; `/capabilities` `8.54 kB`/`141 kB`, `/memory` `11.5 kB`/`144 kB`, `/dashboard` `10.4 kB`/`155 kB`, `/tasks/new` `937 B`/`175 kB`, `/tasks/[taskId]` `249 B`/`175 kB` |
| `pnpm build:desktop` | **PASS** | `out/main/index.js 46.86 kB`, `out/preload/index.js 1.39 kB`, `index-BD5W4vFz.css 25.77 kB`, `index-30QcQ8N7.js 756.49 kB` |
| `pnpm --filter @atlas/desktop package:dir` | **PASS** | `apps/desktop/release/win-unpacked/ATLAS Desktop.exe` (Electron `35.7.5`, x64; unsigned, missing `author` warning) |
| `pnpm test:e2e:desktop` | **PASS** | All 7 security probes + 4-workspace nav + zero cookies/storage; re-verified in Final Closure Gate |
| `pnpm test:e2e:web` | **PASS** | `dev` + `start` auth flows |
| `pnpm test:e2e:web:m5` | **PASS** | Journeys 1–8 |
| `pnpm test:e2e:web:m6` | **PASS** | Isolated temp `KNOWLEDGE_DIR`, Tier 2 OR-fallback, distinct badges, 4-viewport audit |
| `node tests/e2e/web-m7-capabilities.e2e.mjs` | **PASS** | `10/10` tools, read-only drawer, workspace removal, device revocation, admin toggle `9/10`→`10/10`, 4-viewport dark/light zero overflow |

**Exact Results for the 10 Specialized Backend Integration Tests (All Passed):**
1. `test_m3_live_e2e.py::test_live_arq_execute_tool_job_docker_sandbox_and_artifact_integrity` — **PASSED**
2. `test_m3_live_e2e.py::test_live_arq_expire_approvals_job_transitions_overdue_records` — **PASSED**
3. `test_m3_live_e2e.py::test_live_ws_bridge_cross_instance_redis_pubsub_and_offline_fail_closed` — **PASSED**
4. `test_planning_live_integration.py::test_pg17_planning_composite_ownership_and_restart_survival` — **PASSED**
5. `test_planning_live_integration.py::test_live_arq_docker_multi_step_task_dag_execution` — **PASSED**
6. `test_planning_live_integration.py::test_gemini_live_goal_to_validated_plan` — **PASSED**
7. `test_planning_live_integration.py::test_pg17_concurrent_advance_task_claims_each_step_once` — **PASSED**
8. `test_planning_live_integration.py::test_live_pg17_redis_background_worker_r2_no_lost_sync` — **PASSED**
9. `test_sandbox_docker_integration.py::test_live_docker_kernel_isolation_and_timeout_cleanup` — **PASSED**
10. `test_sandbox_docker_integration.py::test_live_custom_sandbox_images_end_to_end` — **PASSED**

### 11.3 Independent UX Review Findings & Defects Fixed

**Inspected Screenshots (`C:/Users/dapke/.gemini/antigravity/brain/b1bf24ed-dabd-427c-86b6-e5dd37b7c935/screenshots/m7-wave8/`):**
- Web: `web-dashboard-dark-1440.png`, `web-dashboard-light-1440.png`, `web-capabilities-dark-1440.png`, `web-capabilities-light-1440.png`, `web-capabilities-dark-390.png`, `web-capabilities-light-390.png`, `web-capabilities-devices-dark-1440.png`, `web-capabilities-workspaces-dark-1440.png`, `web-capabilities-drawer-dark-1440.png`.
- Desktop (packaged `ATLAS Desktop.exe`): `desktop-login-dark.png`, `desktop-bridge-dark.png`, `desktop-bridge-dark-fixed.png`, `desktop-missions-dark.png`, `desktop-missions-dark-fixed.png`, `desktop-approvals-dark.png`, `desktop-health-dark.png`.

**Real Defects Found & Fixed in Wave 8:**
1. **Literal markdown backticks in Desktop Bridge subtitle (`BridgeWorkspacesView.tsx`):**
   - *Repro:* Sign in to packaged `ATLAS Desktop.exe` and inspect `Authorized Workspaces` subtitle — rendered ``(`read_only` default)``.
   - *Fix:* Replaced raw backticks with `<code className="font-mono text-[11px] text-[var(--atlas-text-secondary)]">read_only</code>`.
   - *Regression test:* Asserted `not.toContain("`read_only`")` and `toContain("<code")` in `apps/desktop/tests/desktop-workspace.test.ts`.
   - *Visual re-check:* Verified clean monospace rendering in `desktop-bridge-dark-fixed.png`.
2. **Missing `Plan Mission` action for `created` missions in Desktop (`MissionsView.tsx`):**
   - *Repro:* Open a task in `created` status (e.g., created without a plan or after a planning error/timeout) in Desktop `Missions` view — only `Cancel` was displayed despite `POST /tasks/{id}/plan` being allowlisted and wrapped by `api.planTaskWithRecovery`.
   - *Fix:* Added `plan` action handler (with timeout recovery messaging) and `Plan Mission` button when `detail.task.status === "created"`, plus optional `initialDetail` prop for deterministic SSR test coverage.
   - *Regression test:* Asserted `Plan Mission` renders for `status === "created"` in `apps/desktop/tests/desktop-workspace.test.ts`.
   - *Visual re-check:* Verified button renders in `desktop-missions-dark-fixed.png` (zero overflow, zero cookies, zero storage, zero page errors).

**Inspected Final Closure Gate Desktop Screenshots (`C:/Users/dapke/.gemini/antigravity/brain/b1bf24ed-dabd-427c-86b6-e5dd37b7c935/screenshots/m7-closure/`):**
- All 4 workspaces × Dark & Light themes captured live against packaged `ATLAS Desktop.exe` (`1280×860`, seeded device, workspace, `created` mission, and real pending `HIGH` risk `terminal.execute` approval):
  - `desktop-bridge-dark.png` · `desktop-bridge-light.png`
  - `desktop-missions-dark.png` · `desktop-missions-light.png`
  - `desktop-approvals-dark.png` · `desktop-approvals-light.png`
  - `desktop-health-dark.png` · `desktop-health-light.png`
- Verified: `urlStartsWithFile: true`, `cookies: 0`, `localStorage: 0`, `sessionStorage: 0`, `overflow: []`, `pageErrors: []`, `consoleErrors: []`.

**Minor Non-Defect Visual Observation (Final Closure Gate):**
- In `DesktopShell`, the outer container uses `min-h-screen` rather than a fixed-height viewport frame (`h-screen overflow-hidden`), so on `Bridge` at `1280×860` the sidebar extends down to match the scrollable main content, placing the footer `"Switch to Light/Dark"` button below the initial fold until scrolled. All typography, spacing, contrast, badges, collapsed hash viewers, and action buttons render cleanly in both Dark and Light themes with zero clipping or horizontal overflow.

**Non-Defect Observations (Documented Honestly):**
- On Desktop sign-in, `GET /users/me/preferences` returns `theme: "system"`; on a Windows host set to Light mode, the app intentionally switches from default Dark (login screen) to Light after sign-in (`Preference Theme: System`). Manual toggle (`Switch to Dark` / `Switch to Light`) works cleanly for the session.
- On Web `/capabilities` at `390px`, tabs wrap cleanly to 2 rows with zero clipping/overflow; at `1440px`, 10 tool cards in a 3-column grid leave 1 card on the 4th row (expected grid behavior).

### 11.4 Security Audit Summary
- **All 6 Electron security invariants preserved** in source and live packaged `ATLAS Desktop.exe` (7 probes passing in `pnpm test:e2e:desktop`).
- **Strict `method + exact regex path` allowlist** enforced pre- and post-normalization in `apps/desktop/src/main/window-security.ts`.
- **CSP `connect-src 'none'`** preserved verbatim; offline system fonts only.
- **Storage hygiene:** `0` cookies, `0` `localStorage`, `0` `sessionStorage` verified live in both Desktop and Web E2E.
- **RBAC, tenant isolation & approval integrity:** Standard users strictly read-only on tools (`tools:manage` required for toggle); Desktop sends explicit `user_id=<self>` and enforces 64-hex `expected_action_hash`; Web retains authoritative `DecisionPanel`.
- **CSRF note:** `tools.py` and `devices.py` authenticate mutations via `Authorization: Bearer` (no cookie-CSRF check on backend); Web `api-client.ts` still forwards `X-CSRF-Token`.

### 11.5 Performance, Reliability & Remaining Limitations
- **Web bundle sizes healthy:** Shared First Load JS `102 kB` (canonical `D:\` build path).
- **Desktop bundle:** Single self-contained offline renderer JS `756.49 kB` + CSS `25.77 kB` + preload `1.39 kB` + main `46.86 kB`.
- **Known remaining limitations:**
  1. Live Google OAuth sign-in remains **unverified** (no `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` configured in `.env`).
  2. Opt-in M6 Gemini embedding/extraction tests (`test_gemini_live_opt_in.py`) remain **skipped** (`ATLAS_RUN_LIVE_GEMINI_TESTS` unset), whereas live Gemini planning (`test_gemini_live_goal_to_validated_plan`) **passed** in the Final Closure Gate.
  3. Packaged Windows executable is **unsigned** and `apps/desktop/package.json` omits `author` (non-fatal `electron-builder` warning).
  4. Electron Desktop uses 30s visibility-aware IPC polling (no renderer WebSocket under `connect-src 'none'`) and read-only theme sync (`PATCH /users/me/preferences` intentionally blocked from IPC allowlist).
  5. Track B (n8n-inspired Workflow Studio) remains deferred outside M7.
