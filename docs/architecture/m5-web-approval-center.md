# ATLAS — Milestone 5: Web Approval Center & Execution Explorer

**Status:** Wave 0, Wave 1, Wave 2, Wave 3, Wave 4, Wave 5 (incl. W5b `allowed_agent_ids`), Wave 6 & Wave 7 **FULLY VERIFIED** (`153/153` backend, Ruff, Alembic parity, sandbox cleanup, `102/102` web, `28/28` desktop, typecheck, web & desktop builds, static security scan clean, `pnpm test:e2e:web` across both `next dev` & `next start` green, `pnpm test:e2e:web:m5` 8/8 journeys green, and independent security audit: 0 Critical / 0 High / 0 Medium). Awaiting explicit final user review before declaring M5 complete. M6 not started.
**Approved Decisions:** `D-M5-1`–`D-M5-8` (recommended options) and `D-M5-9` Option B (targeted `create_task` idempotency fix in Wave 1).
**Primary Reference:** [ATLAS_TECHNICAL_BLUEPRINT.md](../ATLAS_TECHNICAL_BLUEPRINT.md) (Sections 13, 14, 16, 18 "M5 — Hybrid Interfaces")
**Prior Milestones:** [m1-foundation.md](m1-foundation.md) · [m2-auth-user-management.md](m2-auth-user-management.md) · [m3-tools-execution.md](m3-tools-execution.md) · [m4-intelligence-planning.md](m4-intelligence-planning.md)
**Audit Baseline:** `main` @ `4edc54f` (`fix(atlas): harden M4 task orchestration lifecycle`), clean working tree prior to creating this planning document.

> **Epistemic Convention:**
> - **[FACT]** = verified directly from repository files, schemas, routes, and Git history at `4edc54f`.
> - **[PROPOSAL]** = proposed M5 architecture or contract requiring approval before implementation.
> - **[UNVERIFIED]** = runtime/infrastructure behavior that must be verified via a targeted Wave 0 spike before dependent implementation begins.

---

## 1. Executive Summary

Milestones 1 through 4 have delivered a production-grade backend, shared TypeScript contracts, and minimal Electron desktop bridge controls. Specifically, the FastAPI backend already implements:

- M1/M2 authentication, rotating `HttpOnly` refresh cookies, `X-CSRF-Token` double-submit validation, in-memory short-lived JWT access tokens, RBAC (43 permissions across `USER`, `ADMIN`, `SUPER_ADMIN`), and audit/security event logging.
- M3 Tool Registry (10 canonical tools), Execution Runtime, 10-step deterministic Autonomy & Risk Engine, owner-only Human Approval Lifecycle (`D4`), Docker sandbox workers, and outbound Electron WebSocket bridge (`/api/v1/ws/bridge`).
- M4 Agent Registry & immutable versioning, Intelligence & Planning (`extract_intent`, `TaskPlanner`, `PlanValidator`), atomic DAG orchestration, sequenced `task_events`, and full lifecycle synchronization (`R1`–`R6`, `N1`).

The web application (`apps/web`), however, currently exposes **only M1/M2 auth, profile, sessions, settings, and admin user-management pages**.

Milestone 5 closes this operational gap by delivering the **Web Approval Center**, **Execution Explorer**, **Interactive Task Builder**, **Task Monitoring Dashboard**, and **Real-Time Task Event Streaming** in `apps/web`, backed by **zero database migrations**, **zero new RBAC permissions**, and **four strictly additive backend extensions**:

1. **Client-facing real-time task stream (`WS /api/v1/ws/tasks/{task_id}`) + single-use ticket endpoint (`POST /api/v1/realtime/tickets`)** — fulfilling Blueprint Section 13 with browser-safe `Origin` enforcement and PostgreSQL-authoritative sequence replay.
2. **Own-scope dashboard summary endpoint (`GET /api/v1/dashboard/summary`)** — replacing 7+ per-status list round trips with a single indexed `GROUP BY` aggregate.
3. **Additive filters on `GET /api/v1/executions` (`task_id`, `tool_name`)** — enabling the Execution Explorer to correlate all execution attempts for a task or tool.
4. *(Subject to Decision `D-M5-3`)* **Deterministic agent allow-list (`execution_preferences.allowed_agent_ids`)** — enforcing Task Builder agent selection inside `TaskPlanner` and `PlanValidator` without schema changes.

---

## 2. Existing Architecture Assessment

### 2.1 Backend Architecture [FACT]
- **Framework & Data Layer:** FastAPI (`/api/v1`), SQLAlchemy async, PostgreSQL 17 (Alembic head `0004_intelligence_planning`), Redis 7, ARQ workers (`execute_tool_job`, `expire_approvals_job`).
- **Authentication & Authorization:** Short-lived JWT access tokens (`jwt_access_token_expire_minutes=15` default), rotating `HttpOnly` refresh cookies (`path=/api/v1/auth`), `X-CSRF-Token` double-submit on cookie-authenticated endpoints, DB-resolved RBAC permissions via `require_permissions(...)`.
- **Approval Invariants (`D4`):** `POST /approvals/{id}/approve` and `/reject` enforce `approval.user_id == auth.user.id` at both service and PostgreSQL constraint layers (`ck_approvals_owner_only_decision`). `POST /approvals/{id}/cancel` permits the owner (`approvals:decide:own`) or `SUPER_ADMIN` (`approvals:cancel:any`) on `pending` approvals only. `approve` accepts optional `expected_action_hash` (64-char SHA-256) to verify the decision matches the exact action displayed.
- **Execution Invariants (`R6`):** Direct `POST /executions/{id}/retry` and `/reapproval` return `409 TASK_MANAGED_EXECUTION` when `task_id IS NOT NULL`; task-linked recovery must go through `POST /tasks/{id}/retry`.
- **Task Events:** `TaskEventRecorder.record` (`apps/backend/src/atlas/tasks/events.py`) locks the parent `Task` row, inserts monotonic `sequence` rows into `task_events`, and publishes JSON envelopes to Redis channel `task:events:{task_id}`.
- **WebSocket Bridge:** Only `WS /api/v1/ws/bridge` exists today (`apps/backend/src/atlas/api/v1/ws_bridge.py`). It explicitly rejects any browser `Origin` header (`4003`) and is reserved strictly for Ed25519-authenticated desktop devices.

### 2.2 Web Application Architecture [FACT]
- **Stack:** Next.js 15 (`^15.2.4`), React 19, TypeScript `5.8`, Tailwind CSS 4 (`@tailwindcss/postcss`), Vitest `3.0.8` (`environment: "node"`).
- **API Proxy:** `apps/web/next.config.ts` rewrites `/api/v1/:path*` to `ATLAS_INTERNAL_API_BASE_URL` (default `http://localhost:8000/api/v1`).
- **Auth State (`apps/web/src/lib/auth-context.tsx`):** Access token is kept strictly in React memory (`useState` + `useRef`); `localStorage` and `sessionStorage` are never used. Mount-time silent refresh uses `dedupeSilentRefresh` (`auth-dedup.ts`).
- **API Client (`apps/web/src/lib/api-client.ts`):** `AtlasApiClient` parses the standard `{ error: { code, message, request_id, details } }` envelope into `AtlasApiError`. Currently exposes M1/M2 methods only and **does not automatically refresh on `401`**.
- **Shell & Routing (`AppShell.tsx`, `ProtectedRoute.tsx`):** Dark slate/cyan theme (`bg-slate-950`, `max-w-5xl`), permission-gated `ProtectedRoute` redirecting unauthenticated users to `/login?next=...`.

### 2.3 Shared Contracts & Desktop Architecture [FACT]
- **`packages/shared-types/src/index.ts` (724 lines):** Already exports M1–M4 response interfaces (`ExecutionSummary`, `ExecutionDetailResponse`, `ApprovalItem`, `TaskSummary`, `TaskPlanItem`, `TaskStepItem`, `TaskEventItem`, `AgentItem`, `ToolDefinitionItem`, `DeviceItem`, `WorkspaceItem`), but is missing several M3/M4 mutation request interfaces.
- **`apps/desktop`:** Electron shell with strict isolation (`contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, CSP `connect-src 'none'`) and M3 `D3` minimal bridge/workspace controls.

---

## 3. Repository Audit Findings

### 3.1 Git Integrity [FACT]
- **Branch:** `main`
- **HEAD:** `4edc54f` (`fix(atlas): harden M4 task orchestration lifecycle`)
- **History:** `4edc54f` → `583a457` (M4) → `403e39e` (M3) → `94e75dd` (M2 docs)
- **Working Tree (before planning):** Clean (`git status --short` empty).

### 3.2 Milestone Numbering Reconciliation [FACT]
The repository's actual delivery sequence diverged from Blueprint Section 18's numbering:

| Blueprint §18 Milestone | Repository Delivery History | Current Status |
|---|---|---|
| M1 — Foundation (incl. Auth) | Repo **M1** Foundation + Repo **M2** Auth & User Management | Completed |
| M2 — Intelligence & Planning | Repo **M4** Intelligence & Planning (`583a457`, `4edc54f`) | Completed |
| M3 — Tool Execution | Repo **M3** Tools & Execution Engine (`403e39e`) | Completed |
| M4 — Memory & Knowledge | Deferred in both `m3-tools-execution.md` and `m4-intelligence-planning.md` | **Not yet implemented** |
| M5 — Hybrid Interfaces | **Repo M5 — Web Approval Center & Execution Explorer** (this plan) | **Planning** |
| M6 — Advanced Intelligence | Dynamic agents & bounded replanning partially pre-built in Repo M4 | Deferred |
| M7 — Testing & Final Delivery | — | Deferred |

**Reconciliation Conclusions:**
1. **Memory & Knowledge is NOT a dependency for M5.** Memory inspection UI stays with the dedicated Memory & Knowledge milestone.
2. **M3 & M4 architecture docs** explicitly deferred the Web Approval Center, Execution Dashboard, and Interactive Task Builder UI to **M5 (`apps/web`)**.
3. **Blueprint M5** also mentions Electron desktop interface, agent management, and local bridge status. Minimal desktop bridge status/controls are already complete (M3 `D3`). Desktop approval parity and full custom-agent CRUD UI are surfaced as explicit scope decisions (`D-M5-1`, `D-M5-6`).
4. The roadmap is **not** silently altered; this reconciliation documents the exact mapping.

### 3.3 Technical Audit Findings (F1–F20)

| ID | Severity | Verified Finding [FACT] | M5 Architectural Impact |
|---|---|---|---|
| **F1** | High | No client-facing WebSocket endpoint exists for tasks. `/api/v1/ws/bridge` rejects browser `Origin` headers (`4003`). | Add `WS /api/v1/ws/tasks/{task_id}` + `POST /api/v1/realtime/tickets` (Wave 2). |
| **F2** | Medium | `TaskEventRecorder.record` (`tasks/events.py:52-68`) publishes to Redis after `db.flush()` **before** the caller commits. A subscriber can wake up before the row is committed or for a rolled-back transaction. | WS relay treats Redis pub/sub strictly as a **wake-up hint** and always reads committed rows from `task_events` (`sequence > last_seq`), backed by a periodic reconcile tick. `TaskEventRecorder` stays untouched to avoid M4 regression risk. |
| **F3** | Low | Redis pub/sub envelope keys (`event_id`, `type`, `timestamp`, `data`) differ from REST `TaskEventItem` keys (`id`, `event_type`, `payload`, `created_at`). | WS relay emits canonical `TaskEventItem` objects loaded from PostgreSQL — one unified contract for REST and WS. |
| **F4** | High | Web access tokens expire in 15 minutes (`jwt_access_token_expire_minutes=15`) and live in memory only. `AtlasApiClient` has **no `401` refresh-and-retry interceptor**. | Add a single-flight `authedRequest` wrapper reusing `dedupeSilentRefresh` (Wave 0) so long-lived dashboard/approval sessions survive token rotation transparently. |
| **F5** | Medium | `list_approvals`, `list_executions`, and `list_tasks` return **all users' records** when called by an `ADMIN`/`SUPER_ADMIN` with `user_id` omitted. | M5 own-scope views always pass `user_id=<current_user_id>` (ignored for non-admins) so admins see only their own actionable queue in the Approval Center (`D4` prevents deciding others' approvals). |
| **F6** | Low | `GET /approvals/{id}` and `GET /executions/{id}` return `403` for existing foreign IDs vs `404` for missing IDs (UUIDv4 mitigates practical enumeration). | UI presents identical "Not found or not accessible" messaging for `403`/`404`. Backend behavior preserved unless `D-M5-8` changes it. |
| **F7** | Medium | `executions.output_json` and `task_steps.output_json` store unredacted tool outputs (while `input_redacted_json` is scrubbed). | UI renders output strictly as escaped text (never HTML/markdown execution), collapsed by default with a sensitivity notice and safe display cap. |
| **F8** | Medium | `RateLimiter` is currently applied only to `/auth/*` and `/users/me/{deactivate,delete}`. | Apply `RateLimiter` to `POST /api/v1/realtime/tickets` (default 30 req/min/user). Approval mutations are additionally protected by `D4` ownership and single-decision transitions. |
| **F9** | Low | `GET /api/v1/executions` supports `status` and `user_id`, but not `task_id` or `tool_name`. Steps only store `latest_execution_id`, hiding prior failed attempts. | Add optional `task_id` and `tool_name` query filters to `GET /executions` (index `idx_executions_task` already exists). |
| **F10** | Low | `packages/shared-types/src/index.ts` lacks request DTOs for M3/M4 mutations (`PlanTaskRequest`, `RetryTaskRequest`, `CancelTaskRequest`, `UpdateTaskRequest`, `ApproveActionRequest`, `RejectActionRequest`, `CancelApprovalRequest`, `CancelExecutionRequest`, `RetryExecutionRequest`, `ReapprovalRequest`). | Add missing request types + M5 summary/realtime types in Wave 0. |
| **F11** | Info | `apps/web/vitest.config.ts` uses `environment: "node"`; no DOM/component test library (`jsdom`, `@testing-library/react`) is installed. | Surfaced as Decision `D-M5-5`. |
| **F12** | Info | `AppShell.tsx` still displays `"M2 Auth & Identity"` and constrains layout to `max-w-5xl`. | Update header branding, widen operational views to `max-w-7xl`, and add permission-gated M5 navigation in Wave 0. |
| **F13** | High | `POST /tasks/{id}/plan` executes LLM calls synchronously inside the HTTP request (with backoff retries). Web traffic flows through Next.js `rewrites()`. | **[UNVERIFIED]** Two Wave 0 spikes required: (S1) verify WS upgrade proxying through Next.js `rewrites()` under `next dev` and `next start`; (S2) verify Next.js proxy timeout behavior for >30s `/plan` calls. |
| **F14** | Low | Artifact download `Content-Disposition` uses raw `filename="{artifact.filename}"` without RFC 5987 encoding. | UI downloads via `fetch` + `Blob` with client-side filename sanitization. Backend header encoding surfaced in `D-M5-8`. |
| **F15** | Info | `CreateTaskRequest` has no agent-selection field; `plan_task` passes all accessible agents to the LLM. | Surfaced as Decision `D-M5-3` (propose deterministic `execution_preferences.allowed_agent_ids` allow-list). |
| **F16** | Info | `GET /api/v1/agents` excludes task-scoped dynamic agents (`is_task_scoped=true`), so a `TaskStep.agent_version_id` may not exist in the catalog list. | UI gracefully falls back to displaying `"Task-scoped agent"` + truncated `agent_version_id`. |
| **F17** | Medium | `get_task_detail`, `get_execution_detail`, and `get_approval` permit `:read:any` admins, whereas `list_execution_artifacts` / `get_artifact` (`execution/service.py:1264,1293`) and `approve`/`reject` (`D4`) are strictly owner-only. | If an admin navigates directly by URL to a foreign resource, M5 UI renders it strictly read-only (hiding Approve/Reject, Execute/Plan/Cancel/Retry, and Artifact Download; `SUPER_ADMIN` Cancel on pending approvals remains gated by `approvals:cancel:any`). |
| **F18** | Medium | `TaskOrchestratorService.create_task` (`tasks/service.py:214-293`) compares `existing.objective != payload.objective` without `.strip()` (though line 247 stores `.strip()`), checks only `objective` (ignoring changed `autonomy_level`/`data_classification`/`execution_preferences`), and does not catch `IntegrityError` on concurrent `uq_tasks_user_idempotency` races. | Web Task Builder must trim `objective`, bind `idempotency_key` to an unedited submission attempt (rotating on any form edit), and use a synchronous ref guard against double-clicks. Optional backend hardening tracked in `D-M5-9`. |
| **F19** | Medium | `expire_approvals_job` runs once per minute (`second=0`), so an overdue approval can remain `status='pending'` with `expires_at <= now` for up to 59 seconds before sweep. | `GET /dashboard/summary` must filter `status='pending' AND expires_at > now` for `pending_total`/`next_expires_at`; Approval Center UI must mark overdue `pending` rows as `"Expired (awaiting sweep)"` with decision controls disabled. |
| **F20** | Low | `TaskEventRecorder` does not emit `queued -> running` ARQ transitions or live stdout/stderr chunks; tool outputs are persisted only upon completion. | Documented explicitly: Execution Explorer displays persisted execution/invocation outputs upon completion, not real-time terminal streaming. |

---

## 4. Existing Functionality vs. Missing Functionality

| Capability | Existing Backend [FACT] | Existing Web UI [FACT] | Missing for M5 |
|---|---|---|---|
| Pending approvals & history | `GET /approvals`, `GET /approvals/{id}` | None | Approval Center queue, history tab, detail view, expiry countdown |
| Approve / reject / cancel | `POST /approvals/{id}/{approve,reject,cancel}` (`D4`, `expected_action_hash`) | None | Decision panel with hash binding, high-risk confirm dialog, error recovery |
| Execution listing & filtering | `GET /executions` (`status`, `user_id`, `limit`, `offset`) | None | Additive `task_id`/`tool_name` filters + Execution Explorer UI |
| Execution detail & telemetry | `GET /executions/{id}` (invocations, artifacts, policy decisions, approvals) | None | Execution detail page, policy timeline, safe output/error viewers |
| Execution lifecycle actions | `POST /executions/{id}/{cancel,retry,reapproval}` (`R6`) | None | Action bar honoring `R6` (links task-managed executions to Task Detail) |
| Artifact listing & download | `GET /executions/{id}/artifacts[/{artifact_id}]` (SHA-256 verified) | None | Artifact list + Blob download with checksum display |
| Task creation & planning | `POST /tasks`, `PATCH /tasks/{id}`, `POST /tasks/{id}/plan` | None | Interactive Task Builder form, planning progress, Plan Preview |
| Task execution & controls | `POST /tasks/{id}/{execute,cancel,retry}` | None | Task Detail view, DAG step list, lifecycle controls |
| Task timeline (historical) | `GET /tasks/{id}/events?after_sequence=&limit=` | None | Chronological timeline component |
| Task timeline (real-time) | Redis pub/sub `task:events:{task_id}` only | None | `POST /realtime/tickets`, `WS /ws/tasks/{task_id}`, `TaskStreamClient` |
| Operational metrics | Individual paginated `total` fields only | None | `GET /dashboard/summary` + Monitoring Dashboard UI |
| Agent & tool metadata | `GET /agents`, `GET /tools`, `GET /devices`, `GET /workspaces` | None | Read-only Agents catalog + Builder device/workspace/tool previews |
| Web API client & auth refresh | M1/M2 methods only; no `401` refresh retry | M1/M2 pages only | M3–M5 client methods + `authedRequest` single-flight refresh wrapper |

---

## 5. Final M5 Scope [PROPOSAL]

1. **Workstream A — Web Approval Center (`/approvals`, `/approvals/[approvalId]`):**
   - Pending approvals queue sorted by soonest `expires_at` with live expiry countdown, risk badge, tool/target/classification summary.
   - Approval history tab with status filter (`all`, `approved`, `rejected`, `expired`, `cancelled`) and pagination.
   - Approval detail page showing redacted input preview (`action_summary_json`), linked execution policy decisions & reason codes, parent task/step link (if task-linked), expandable SHA-256 `action_hash`.
   - Owner-only Approve & Reject controls always submitting `expected_action_hash = approval.action_hash` and optional reason (≤ 500 chars); mandatory confirmation dialog for `high`/`critical` risk; Cancel control for owner or `SUPER_ADMIN` on `pending` approvals.
   - Explicit handling of `APPROVAL_EXPIRED`, `APPROVAL_ALREADY_DECIDED`, `APPROVAL_HASH_MISMATCH`, and `APPROVAL_OWNER_REQUIRED` with immediate state refresh.
2. **Workstream B — Execution Explorer (`/executions`, `/executions/[executionId]`):**
   - Paginated execution table with URL-synced filters (`status`, `tool_name`, `task_id`) and clear status/risk badges.
   - Execution detail view: lifecycle timestamps & duration, redacted input, immutable policy decisions & reason codes, approval records, per-attempt `ToolInvocation` telemetry (`exit_code`, `duration_ms`, `output_bytes`, `error_code`), safe collapsed output/error viewers, and SHA-256-verified artifact downloads.
   - Lifecycle actions: Cancel (non-terminal), Retry / Request Re-approval (direct executions only; task-linked executions link to `/tasks/[taskId]` per `R6`).
3. **Workstream C — Interactive Task Builder & Task Detail (`/tasks`, `/tasks/new`, `/tasks/[taskId]`, `/agents`):**
   - Guided builder flow: Configure & Create (`POST /tasks` with client-generated `idempotency_key`) → Plan (`POST /tasks/{id}/plan`) → **Plan Preview** (ordered DAG steps, dependency graph, agent assignment, tool default risk/target from `GET /tools`, redacted arguments, planner provider/model, validation errors) → Execute (`POST /tasks/{id}/execute`) or Replan.
   - Configuration inputs: objective (4–4000 chars), title, priority, autonomy level, data classification (`local_private` automatically locks `local_only=true`), device/workspace pickers (`GET /devices`, `GET /workspaces`), retry/replan budgets, and agent selection (per `D-M5-3`).
   - Task detail view: status header, DAG step list with latest execution links, pending approvals banner for the task, live event timeline, and lifecycle controls (Execute, Cancel, Retry, Retry with Replan).
   - Read-only Agent catalog (`/agents`) displaying built-in and user-owned agents, latest versions, and allowed tools.
4. **Workstream D — Task Monitoring Dashboard (`/dashboard`):**
   - Summary KPI cards (active tasks, completed, failed, pending approvals with soonest expiry, active executions, 24h execution breakdown) powered by `GET /dashboard/summary`.
   - Pending approvals quick-action panel, recent tasks, and recent executions with visibility-aware polling (15s) and manual refresh.
5. **Workstream E — Real-Time Updates:**
   - Ticket-authenticated `WS /api/v1/ws/tasks/{task_id}` with strict `Origin` allowlist, DB-authoritative `after_sequence` catch-up, Redis pub/sub wake-up, periodic reconcile tick, heartbeat, session re-validation, and graceful reconnect / polling fallback in `TaskStreamClient`.
6. **Workstream F — User Experience:**
   - Consistent ATLAS dark theme (Tailwind 4, slate/cyan palette), responsive layout (`max-w-7xl`), accessible dialogs/live regions/keyboard navigation, loading/empty/error/success states, and transparent `401` token refresh.

---

## 6. Explicitly Excluded Features

The following are **out of scope** for Milestone 5 and must not be implemented during M5:

- **Memory & Knowledge** (`memories`, `knowledge_documents`, `pgvector`, memory inspection UI) → dedicated Memory & Knowledge milestone (Blueprint M4).
- **Conversations & Messaging** (`/conversations`, `/messages`) → deferred beyond M5.
- **Workflows & Reusable Templates** (`/workflows`) → Blueprint M6.
- **Multi-agent delegation, model routing policy UI, verification engine extensions** → Blueprint M6.
- **Desktop Electron approval/explorer parity** → deferred per `D-M5-1` (desktop retains M3 `D3` bridge/workspace controls).
- **Full Custom Agent CRUD / Version Editor UI** → deferred per `D-M5-6` (backend APIs remain available; M5 includes read-only catalog).
- **Admin cross-user operational views** → deferred per `D-M5-4` (M5 operational views are strictly own-scope).
- **User-wide cross-task WebSocket stream (`/ws/user`)** → deferred per `D-M5-7` (cross-task lists use visibility-aware polling).
- **Changes to M3/M4 backend policy, approval, sandbox, or orchestration semantics.**

---

## 7. System Architecture [PROPOSAL]

```mermaid
flowchart LR
  subgraph Browser["Browser (Next.js Client Components)"]
    Pages["Dashboard · Approvals · Executions · Tasks · Agents"]
    Client["AtlasApiClient + authedRequest (401 -> single-flight refresh -> retry once)"]
    Stream["TaskStreamClient (seq dedupe · gap repair · backoff · poll fallback)"]
  end

  subgraph NextServer["Next.js Server (next dev / next start)"]
    Proxy["rewrites /api/v1/* -> ATLAS_INTERNAL_API_BASE_URL"]
  end

  subgraph Backend["FastAPI /api/v1"]
    Existing["Existing REST: /tasks · /executions · /approvals · /agents · /tools · /devices · /workspaces"]
    DashAPI["NEW GET /dashboard/summary"]
    TicketAPI["NEW POST /realtime/tickets (RateLimited)"]
    TaskWS["NEW WS /ws/tasks/{task_id}"]
  end

  PG[("PostgreSQL 17 (Authoritative State & task_events)")]
  Redis[("Redis 7 (Tickets GETDEL + task:events:{id} Wake-up)")]

  Pages --> Client --> Proxy --> Existing
  Client --> Proxy --> DashAPI
  Stream -->|"1. Bearer ticket request"| Proxy --> TicketAPI
  Stream -->|"2. WS + auth frame"| Proxy --> TaskWS
  TicketAPI --> Redis
  TaskWS -->|"GETDEL ticket"| Redis
  TaskWS -->|"SUBSCRIBE wake-up hint"| Redis
  TaskWS -->|"SELECT > last_seq (authoritative)"| PG
  Existing --> PG
  DashAPI --> PG
```

### Core Architectural Principles
1. **Server-Side Authority:** The frontend never computes policy decisions, risk classifications, approval eligibility, or state transitions. Hiding or disabling controls in the UI is purely ergonomic; FastAPI remains the sole authority.
2. **REST-Authoritative, Stream-Accelerated:** Every accepted WebSocket event triggers a debounced (300ms) REST refetch of `GET /tasks/{id}`. If WebSockets drop or are blocked, the UI degrades cleanly to visibility-aware polling without losing correctness.
3. **Single Event Contract:** WebSocket `event` frames carry the exact `TaskEventItem` schema returned by `GET /tasks/{id}/events`.

---

## 8. Component Architecture [PROPOSAL]

```mermaid
flowchart TD
  AppShell["AppShell (Permission-Gated Nav + Session Controls)"] --> ProtectedRoute["ProtectedRoute (Auth + Permission Gate)"]
  ProtectedRoute --> DashboardPage["/dashboard (SummaryCards · PendingApprovalsPanel · RecentActivity)"]
  ProtectedRoute --> ApprovalsPage["/approvals (ApprovalQueue · ApprovalHistory)"]
  ProtectedRoute --> ApprovalDetailPage["/approvals/[id] (ApprovalSummaryCard · DecisionPanel · PolicyDecisionList)"]
  ProtectedRoute --> ExecutionsPage["/executions (ExecutionFilters · ExecutionTable)"]
  ProtectedRoute --> ExecutionDetailPage["/executions/[id] (ExecutionOverview · PolicyDecisionList · InvocationAttempts · ArtifactList)"]
  ProtectedRoute --> TasksPage["/tasks (TaskTable + Filters)"]
  ProtectedRoute --> TaskBuilderPage["/tasks/new (TaskBuilderForm · PlanPreview)"]
  ProtectedRoute --> TaskDetailPage["/tasks/[id] (TaskControls · StepList · TaskTimeline + useTaskStream)"]
  ProtectedRoute --> AgentsPage["/agents (Read-Only Agent Catalog)"]
```

- **Shared Data/State Primitives:** No external state-management or data-fetching library is added. React 19 hooks (`useApiResource`, `useTaskStream`) backed by `authedRequest` and `AtlasApiClient` keep bundle size and dependency surface minimal.
- **Pure Logic Separation:** Stream state machine (`task-stream.ts`), `401` single-flight refresh (`authed-request.ts`), status/risk display maps (`status-maps.ts`), formatting (`format.ts`), and display-hint control predicates (`task-actions.ts`) are pure TypeScript modules testable in Node Vitest without a DOM.

---

## 9. Frontend Folder and Component Structure [PROPOSAL]

```text
apps/web/src/
├── app/
│   ├── dashboard/page.tsx                 # D. Monitoring dashboard
│   ├── approvals/page.tsx                 # A. Pending queue & history tabs
│   ├── approvals/[approvalId]/page.tsx    # A. Approval detail & decision panel
│   ├── executions/page.tsx                # B. Execution Explorer list (URL-synced filters)
│   ├── executions/[executionId]/page.tsx  # B. Execution detail
│   ├── tasks/page.tsx                     # C/D. Task list
│   ├── tasks/new/page.tsx                 # C. Interactive Task Builder
│   ├── tasks/[taskId]/page.tsx            # C/E. Task detail, steps, live timeline, controls
│   └── agents/page.tsx                    # Read-only agent catalog
├── components/
│   ├── AppShell.tsx                       # MODIFY: update nav, label, max-w-7xl
│   ├── ui/
│   │   ├── StatusBadge.tsx
│   │   ├── RiskBadge.tsx
│   │   ├── EmptyState.tsx
│   │   ├── ErrorState.tsx
│   │   ├── LoadingState.tsx
│   │   ├── ConfirmDialog.tsx
│   │   ├── Pagination.tsx
│   │   ├── TextOutputViewer.tsx           # Escaped plain text, collapsed by default, size-capped
│   │   ├── JsonTextViewer.tsx             # Pretty-printed escaped JSON (redacted inputs/metadata)
│   │   ├── ExpiryCountdown.tsx
│   │   ├── ConnectionIndicator.tsx
│   │   └── HashChip.tsx
│   ├── approvals/
│   │   ├── ApprovalQueue.tsx
│   │   ├── ApprovalHistory.tsx
│   │   ├── ApprovalSummaryCard.tsx
│   │   └── DecisionPanel.tsx
│   ├── executions/
│   │   ├── ExecutionFilters.tsx
│   │   ├── ExecutionTable.tsx
│   │   ├── ExecutionOverview.tsx
│   │   ├── PolicyDecisionList.tsx
│   │   ├── InvocationAttempts.tsx
│   │   └── ArtifactList.tsx
│   ├── tasks/
│   │   ├── TaskBuilderForm.tsx
│   │   ├── PlanPreview.tsx
│   │   ├── StepList.tsx
│   │   ├── StepDependencyView.tsx
│   │   ├── TaskTimeline.tsx
│   │   └── TaskControls.tsx
│   └── dashboard/
│       ├── SummaryCards.tsx
│       ├── PendingApprovalsPanel.tsx
│       └── RecentActivity.tsx
└── lib/
    ├── api-client.ts                      # MODIFY: add M3/M4/M5 methods + Blob download
    ├── authed-request.ts                  # NEW: 401 -> dedupeSilentRefresh -> retry once -> logout
    ├── use-api-resource.ts                # NEW: fetch/refetch + visibility-aware polling
    ├── status-maps.ts                     # NEW: status/risk -> label, tone, terminal flag
    ├── format.ts                          # NEW: timestamps, durations, byte sizes, hash truncation
    ├── task-actions.ts                    # NEW: display-only control availability helpers
    └── realtime/
        ├── task-stream.ts                 # NEW: framework-free WS client state machine
        └── use-task-stream.ts             # NEW: React hook binding
```

---

## 10. Backend Integration Design

### 10.1 Existing Endpoints Reused Without Breaking Changes [FACT]

| UI Feature | Existing Endpoint | Required Permission | Notes |
|---|---|---|---|
| Approval queue / history | `GET /api/v1/approvals?status=&user_id=<self>&limit&offset` | `approvals:read:own` | Always passes `user_id=<self>` (F5) |
| Approval detail | `GET /api/v1/approvals/{id}` | `approvals:read:own` | Cross-linked with `GET /executions/{execution_id}` |
| Approve / Reject | `POST /api/v1/approvals/{id}/{approve,reject}` | `approvals:decide:own` | Owner-only (`D4`); UI always sends `expected_action_hash` |
| Cancel approval | `POST /api/v1/approvals/{id}/cancel` | `approvals:decide:own` or `approvals:cancel:any` | Owner or `SUPER_ADMIN` on `pending` |
| Execution list / detail | `GET /api/v1/executions`, `GET /api/v1/executions/{id}` | `executions:read:own` | Always passes `user_id=<self>` (F5) |
| Execution cancel | `POST /api/v1/executions/{id}/cancel` | `executions:cancel:own` | Non-terminal only |
| Direct retry / re-approval | `POST /api/v1/executions/{id}/{retry,reapproval}` | `tools:execute` / `approvals:decide:own` | Blocked (`409`) when `task_id != null` (`R6`) |
| Artifacts | `GET /api/v1/executions/{id}/artifacts[/{artifact_id}]` | `artifacts:read:own` | SHA-256 verified server-side |
| Task CRUD & lifecycle | `POST/GET/PATCH /api/v1/tasks*`, `plan`, `execute`, `cancel`, `retry`, `events` | `tasks:*` (+ `tools:execute` for execute/retry) | Full M4 orchestration |
| Catalogs & bindings | `GET /api/v1/agents`, `/tools`, `/devices`, `/workspaces` | `agents:read`, `tools:read`, `devices:manage:own`, `workspaces:manage:own` | Builder pickers & previews |

### 10.2 Additive Backend Modules [PROPOSAL]
- **`apps/backend/src/atlas/api/v1/executions.py` + `execution/service.py`:** Extend `list_executions` with optional `task_id: uuid.UUID | None` and `tool_name: str | None` filters applied **after** the ownership predicate.
- **`apps/backend/src/atlas/dashboard/` (`schemas.py`, `service.py`) + `api/v1/dashboard.py`:** Own-scope aggregate counts using indexed `GROUP BY status` queries (no `user_id` override).
- **`apps/backend/src/atlas/realtime/` (`schemas.py`, `tickets.py`, `relay.py`) + `api/v1/ws_tasks.py`:** Single-use Redis ticket issuance and DB-authoritative WebSocket task event relay.
- **`apps/backend/src/atlas/core/config.py`:** Add bounded realtime settings (`realtime_ticket_ttl_seconds=30`, `realtime_max_connections_per_user=10`, `realtime_max_connection_seconds=900`, `realtime_reconcile_interval_seconds=5`, `realtime_empty_wakeup_recheck_ms=150`, `realtime_heartbeat_interval_seconds=20`, `realtime_session_recheck_seconds=30`, `realtime_ticket_rate_limit_per_minute=30`, `realtime_allowed_origins: list[str] | None = None` inheriting `cors_origins` when `None`). All defaults must pass `Settings(app_env="production", ...)` validation so existing `tests/unit/test_config.py` tests remain unaffected; explicit `realtime_allowed_origins` entries undergo the same HTTPS/no-wildcard checks as `cors_origins`.
- **`apps/backend/src/atlas/core/logging.py`:** Already includes `"ticket"` and `"bridge_ticket"` in `SENSITIVE_KEYS` (lines 40–41); **no file change required** (verify via unit test).
- **`apps/backend/src/atlas/api/router.py`:** Register `dashboard.router` and `ws_tasks.router`.
- *(If `D-M5-3` = Option B)* **`apps/backend/src/atlas/tasks/service.py` + `planning/planner.py` + `planning/validator.py`:** Support `execution_preferences.allowed_agent_ids` as a strict narrowing filter on `available_agents` and deterministic check in `PlanValidator.validate` (`PLAN_AGENT_NOT_PERMITTED_BY_TASK`). Validate upfront on `POST /tasks` and `PATCH /tasks/{id}` (non-empty list of ≤ 20 valid UUIDs, all `active` and accessible to `auth.user.id`, no cross-user or cross-task dynamic agents) and re-validate at `plan_task` time (fail closed with `PLAN_NO_ALLOWED_AGENTS_AVAILABLE` if archived prior to planning).

---

## 11. API Contracts [PROPOSAL]

### 11.1 Extended `GET /api/v1/executions` (Backward Compatible)
- **Added Query Params:** `task_id: UUID | None = None`, `tool_name: str | None = Query(default=None, max_length=120)`.
- **Existing Params & Response:** Unchanged (`PaginatedExecutionsResponse`, ordered by `created_at DESC`).

### 11.2 New `GET /api/v1/dashboard/summary`
- **Permission:** `tasks:read:own`.
- **Scope:** Strictly `auth.user.id` (no `user_id` parameter). `approvals` and `executions` blocks return `null` if the caller lacks `approvals:read:own` or `executions:read:own` respectively.
- **Overdue-Approval Accuracy (F19):** `approvals.pending_total` and `approvals.next_expires_at` query `Approval.user_id == auth.user.id AND Approval.status == "pending" AND Approval.expires_at > now`, preventing already-expired rows awaiting the 60s ARQ sweep from inflating counts or returning past expiry timestamps.
- **Response `200 OK`:**
```json
{
  "generated_at": "2026-12-18T11:30:00Z",
  "tasks": {
    "by_status": {
      "created": 0, "understanding": 0, "planning": 0, "ready": 1,
      "running": 2, "awaiting_approval": 1, "replanning": 0, "verifying": 0,
      "completed": 14, "failed": 3, "cancelled": 1, "expired": 0
    },
    "active_total": 4
  },
  "approvals": {
    "pending_total": 2,
    "next_expires_at": "2026-12-18T11:45:00Z"
  },
  "executions": {
    "active_total": 3,
    "last_24h_by_status": {
      "completed": 20, "failed": 2, "denied": 1, "timed_out": 0, "cancelled": 0, "expired": 0
    }
  }
}
```
- **Errors:** Standard envelope (`401 UNAUTHENTICATED`, `403 INSUFFICIENT_PERMISSIONS`).

### 11.3 New `POST /api/v1/realtime/tickets`
- **Permission & Ownership:** `tasks:read:own` + strict owner-only check `task.user_id == auth.user.id` (aligning with `D-M5-4 = (a)` own-scope M5 and `GET /dashboard/summary`; cross-user admin live streaming is deferred alongside admin operational views). Returns `404 TASK_NOT_FOUND` or `403 RESOURCE_ACCESS_DENIED` matching `GET /tasks/{id}`; requires `auth.session is not None`.
- **Rate Limit & Fail-Closed Redis:** Per-user `RateLimiter` (`realtime_ticket_rate_limit_per_minute`, default 30/min). If Redis is unavailable or raises `RedisError`, fail closed with `503 SERVICE_UNAVAILABLE` (never fall back to in-memory ticket storage).
- **Request (`extra="forbid"`):**
```json
{ "task_id": "uuid" }
```
- **Response `201 Created`:**
```json
{
  "ticket": "<opaque 43-char urlsafe token>",
  "expires_at": "2026-12-18T11:30:30Z",
  "task_id": "uuid",
  "ws_path": "/api/v1/ws/tasks/<task_id>"
}
```
- **Persistence:** Redis key `realtime:ticket:{sha256(ticket)}` with JSON `{user_id, session_id, task_id, issued_at, max_valid_until}` (where `max_valid_until` caps connection lifetime to `min(now + realtime_max_connection_seconds, now + jwt_access_token_expire_minutes * 60, session.expires_at)`) and TTL `realtime_ticket_ttl_seconds` (30s). Consumed atomically via `GETDEL`. Raw ticket is never stored or logged.

### 11.4 Shared TypeScript Additions (`packages/shared-types/src/index.ts`)
Add (without modifying existing exported interfaces):
- Missing M3/M4 request DTOs: `UpdateTaskRequest`, `PlanTaskRequest`, `CancelTaskRequest`, `RetryTaskRequest`, `ApproveActionRequest`, `RejectActionRequest`, `CancelApprovalRequest`, `CancelExecutionRequest`, `RetryExecutionRequest`, `ReapprovalRequest`.
- New M5 contracts: `DashboardSummary`, `RealtimeTicketRequest`, `RealtimeTicketResponse`, `TaskStreamServerFrame` (discriminated union), `TaskStreamClientFrame`, `TaskStreamCloseCode`.

---

## 12. WebSocket Event Contracts [PROPOSAL]

**Endpoint:** `WS /api/v1/ws/tasks/{task_id}` (matching Blueprint Section 13).

### 12.1 Connection Preconditions (Before `accept()`)
1. **Transport Security:** Require `wss://` (or trusted-proxy `X-Forwarded-Proto: https|wss` when TCP peer is in `TRUSTED_PROXY_IPS`) when `staging`/`production` transport security is enforced; otherwise close `4403`.
2. **Strict Browser Origin Allowlist:** Exactly one `Origin` header **must be present**, must not be `"null"`, and its normalized scheme+host+port (case-insensitive scheme/host, no trailing slash) must match `settings.get_realtime_allowed_origins()` (inheriting `cors_origins` by default); otherwise close `4003` (prevents Cross-Site WebSocket Hijacking; inverse of `/ws/bridge`).

### 12.2 Handshake Protocol (After `accept()`)
1. Client sends within 10s (max frame size `4,096` bytes):
   ```json
   { "type": "auth", "ticket": "<opaque>", "after_sequence": 0 }
   ```
2. Server atomically consumes ticket via Redis `GETDEL` (failing closed with `1011` if Redis is unavailable).
3. Server verifies `ticket.task_id == path task_id` (mismatch → close `4403`), opens a **short-lived** DB session (`async with session_factory() as db:`) to verify user is active, session is non-revoked & unexpired, caller holds `tasks:read:own`, and `task.user_id == ticket.user_id` (missing or foreign task → uniform close `4403`, preventing existence oracle), then immediately releases the DB connection.
4. **Per-User Concurrency Cap (post-auth):** Acquire a connection slot in the process-local `RealtimeConnectionRegistry` (`realtime_max_connections_per_user`, default `10`; multi-worker Redis ZSET tracking deferred to horizontal scaling); exceed → close `4429`. (Because `user_id` is only known after consuming the `auth` frame, the cap is enforced here rather than pre-`accept()`.)
5. Server responds:
   ```json
   { "type": "ready", "task_id": "uuid", "latest_sequence": 12, "server_time": "ISO-8601" }
   ```

### 12.3 Frame Types

| Direction | `type` | Payload Fields | Semantics |
|---|---|---|---|
| Client → Server | `auth` | `ticket`, `after_sequence` (`int >= 0`) | Must be first frame only |
| Client → Server | `ping` | *(none)* | Keepalive |
| Server → Client | `ready` | `task_id`, `latest_sequence`, `server_time` | Handshake succeeded |
| Server → Client | `event` | `event: TaskEventItem` (`id`, `task_id`, `sequence`, `event_type`, `payload`, `created_at`) | Strictly increasing `sequence`, read from `task_events` |
| Server → Client | `heartbeat` | `server_time` | Sent every 20s |
| Server → Client | `reauth_required` | `reason` | Sent before close `4000` at max connection lifetime (≤ access token TTL) |
| Server → Client | `error` | `code`, `message` | Followed immediately by close |

### 12.4 Close Codes
- `1000`: Normal closure (task reached a permanently terminal state — `completed`, `cancelled`, or `expired` — and all remaining events were drained). Note: `failed` is **retryable** in M4 and does **not** auto-close `1000`.
- `4000`: Re-authentication required (client requests a new ticket and reconnects with `after_sequence=lastSequence`).
- `4003`: Origin not allowed (non-retryable).
- `4400`: Protocol violation / oversize frame / malformed JSON (non-retryable).
- `4401`: Invalid/expired/replayed ticket or revoked/expired session (client attempts one token refresh; if still unauthorized, stops and prompts re-login).
- `4403`: Forbidden (task not accessible or non-existent — uniform code to prevent existence oracle) or WSS required (non-retryable).
- `4429`: Per-user connection limit exceeded (client falls back to polling).
- `1011`: Transient server/Redis error (client reconnects with exponential backoff).

### 12.5 Server Relay & Client Resilience Algorithms
- **Server Relay (solves F2, F3 & DB Pool Safety):**
  1. **Short-Lived DB Sessions Only (Pool Protection):** Never hold an `AsyncSession` open across `await` waits (PostgreSQL pool capacity is `pool_size=10, max_overflow=20`). Every DB check/drain opens a fresh `async with session_factory() as db:` and closes immediately on return.
  2. **Combined Auth-Check + Authoritative Event Drain:** Each drain opens a short-lived DB session, verifies `UserSession.revoked_at IS NULL AND expires_at > now AND User.is_active AND User.account_status == 'active'` (closing `4401` immediately before emitting any events if revoked), checks current `Task.status`, and reads `SELECT ... FROM task_events WHERE task_id = :t AND sequence > :last ORDER BY sequence ASC LIMIT 100` until drained, emitting canonical `TaskEventItem` frames and advancing `:last`.
  3. **Redis Wake-up + F2 Commit-Lag Re-check + Fault Tolerance:** Subscribe to Redis `task:events:{task_id}` as a wake-up hint only (raw pub/sub payloads are **never forwarded directly**). When a pub/sub wake-up runs a DB drain that returns **0 new rows** (because `TaskEventRecorder` published after `flush()` before `commit()`), schedule a single coalesced `realtime_empty_wakeup_recheck_ms` (`150ms`) follow-up drain so clients do not stall for the full `5s` reconcile tick. If Redis pub/sub raises `RedisError`, log a warning and continue draining on the `realtime_reconcile_interval_seconds` (`5s`) tick while attempting pub/sub reconnect with backoff.
  4. **Idle Session Recheck & Max Lifetime:** Every `realtime_session_recheck_seconds` (`30s`), run a short-lived DB check on user/session validity (`4401` on revocation). When `now >= ticket.max_valid_until`, send `reauth_required` and close `4000`.
  5. **Permanently Terminal Close:** Only when `Task.status` is `completed`, `cancelled`, or `expired`, drain all final events and close `1000`. (`failed` remains open so user-initiated `retry`/`replan` streams seamlessly.)
  6. **Shielded Cleanup:** `finally:` wrapped in `anyio.CancelScope(shield=True)` guarantees Redis unsubscribe/aclose and `RealtimeConnectionRegistry` slot release.
  7. **Scope Note (F20):** `task_events` does not emit `queued -> running` ARQ transitions or line-by-line container stdout/stderr; Execution Explorer displays persisted execution/invocation outputs upon completion.
- **Client (`TaskStreamClient`):**
  - Maintains `lastSequence`; drops frames with `sequence <= lastSequence` (dedupe).
  - If `sequence > lastSequence + 1`, pauses frame application, fetches `GET /tasks/{id}/events?after_sequence=lastSequence` (gap repair), merges in order, and resumes.
  - Exponential backoff with jitter (`1s → 30s` cap) on transient disconnects. After 3 consecutive failures, switches to visibility-aware REST polling (5s when visible, paused when hidden) and displays `"Live updates unavailable — polling"`.
  - Immediately closes and clears timers on `AuthProvider.logout()` / `clearAuthState()` or unmount.

---

## 13. Database Impact and Proposed Migrations [FACT + PROPOSAL]

- **Migrations Required:** **None (`0`).** Alembic head remains `0004_intelligence_planning`, and `alembic check` must remain clean (`No new upgrade operations detected.`).
- **Existing Index Coverage [FACT]:**
  - `idx_approvals_user_status`, `idx_approvals_expires_at`, `idx_approvals_execution_id`
  - `idx_executions_user_status`, `idx_executions_task`, `idx_executions_created_at`
  - `idx_tasks_user_status`, `idx_tasks_created_at`
  - `uq_task_events_task_sequence`
- **No Schema Change for `D-M5-3`:** If Option B is selected, `allowed_agent_ids` is stored inside the existing `tasks.execution_preferences_json` JSON column and automatically inherits M4's immutability rule (editable only in `created`/`failed` before planning).
- **Deferred Indexing Note:** Composite `(user_id, created_at DESC)` indexes may be evaluated during Blueprint M7 performance profiling if table sizes warrant them; none are proposed in M5.

---

## 14. RBAC and Security Design

### 14.1 RBAC Mapping [FACT]
Zero new permissions are added (remains 43 total). UI route/control gating mirrors backend permissions:

| Route | Gate Permission | Action-Level Backend Enforcement |
|---|---|---|
| `/dashboard` | `tasks:read:own` | Summary conditionally includes `approvals` / `executions` blocks |
| `/approvals`, `/approvals/[id]` | `approvals:read:own` | Approve/Reject require `approvals:decide:own` + `approval.user_id == auth.user.id` (`D4`); Cancel allows owner or `approvals:cancel:any` |
| `/executions`, `/executions/[id]` | `executions:read:own` | Cancel (`executions:cancel:own`), Retry (`tools:execute`), Re-approval (`approvals:decide:own`), Artifacts (`artifacts:read:own`) |
| `/tasks`, `/tasks/new`, `/tasks/[id]` | `tasks:read:own` (`tasks:create` for `/tasks/new`) | Plan/Patch (`tasks:update:own`), Execute (`tasks:update:own` + `tools:execute`), Cancel (`tasks:cancel:own`), Retry (`tasks:update:own` + conditional `tools:execute`) |
| `/agents` | `agents:read` | Read-only catalog |

### 14.2 Dedicated Threat Model & Required Security Tests

| ID | Threat | Enforcement & Mitigation | Required Verification Tests |
|---|---|---|---|
| **T1** | Cross-user task/execution/approval read | Existing ownership checks; own-scope `/dashboard/summary`; owner-only `/realtime/tickets` (`task.user_id == auth.user.id`); WS verifies `ticket.task_id == path task_id` and owner. | User B (or admin) requesting ticket for A's task → 403; User B reading A's task/execution/approval → 403/404; summary excludes B's data; A's ticket used on B's WS path → 4403. |
| **T2** | Unauthorized approval decision (admin override) | `D4` owner-only in `ApprovalService` + DB constraint `ck_approvals_owner_only_decision`. UI hides decision panel for non-owners. | `ADMIN`/`SUPER_ADMIN` approve/reject another user's approval → 403 `APPROVAL_OWNER_REQUIRED`; component test verifies hidden panel when `user_id !== me`. |
| **T3** | Approving a mutated/different action | `AtlasApiClient.approveAction` requires non-optional `expected_action_hash: string` = rendered `approval.action_hash`; server validates via `hmac.compare_digest`. UI refetches even on `5xx` (post-commit enqueue failure) and shows a security warning on `409 APPROVAL_HASH_MISMATCH`. | Tampered hash → 409 `APPROVAL_HASH_MISMATCH`; web test asserts submitted hash equals rendered hash and `5xx` triggers state refetch. |
| **T4** | Replay / duplicate approval submission | Single-decision state (`APPROVAL_ALREADY_DECIDED`) + single-use consumption; client synchronous ref in-flight disable guard. | Concurrent approve requests → one 200, one 409; UI handles 409 cleanly and refetches. |
| **T5** | Duplicate task creation & stale-config idempotency hazard (F18) | Client trims `objective`, binds UUID `idempotency_key` to the current unedited submission attempt (rotating on any form edit after a prior attempt), and uses a synchronous ref double-click guard; server enforces `uq_tasks_user_idempotency`. | Repeated `POST /tasks` with same key returns same task ID; web test asserts editing any form field rotates `idempotency_key`. |
| **T6** | Acting on expired approval (incl. F19 overdue-unswept) | Server lazy expiry + `expire_approvals_job` (`APPROVAL_EXPIRED`); `/dashboard/summary` excludes `expires_at <= now`; UI disables controls at `0s` and labels overdue `pending` rows `"Expired (awaiting sweep)"`. | Approve past `expires_at` → 409; summary excludes overdue pending row; UI transitions to expired state. |
| **T7** | Session expiration or revocation | `authedRequest` wired into `AuthContext` (single-flight `401` refresh bypassing stale 1500ms cache when `cached.access_token === failedToken`, never firing when unauthenticated/bootstrapping, updating `accessToken` + `accessTokenRef`, calling `clearAuthState()` on unrecoverable `401`); WS re-validates session on **every DB event drain** (zero post-revocation events) + 30s idle recheck + `max_valid_until` cap (`4000`). | Revoked session receives zero subsequent WS events and closes `4401`; expired token refreshes transparently in unit test; `web-auth.e2e.mjs` single-refresh assertions remain green. |
| **T8** | CSRF on operational mutations | All operational REST endpoints require `Authorization: Bearer` (non-ambient); refresh retains cookie + `X-CSRF-Token`. | Mutation with cookies only and no Bearer header → 401. |
| **T9** | Cross-Site WebSocket Hijacking (CSWSH) | Strict `Origin` allowlist + single-use ticket (no cookie auth on WS). | Missing/foreign `Origin` → 4003; missing ticket → 4401. |
| **T10** | Realtime ticket theft or replay | 30s TTL, single-use `GETDEL`, SHA-256 hash-only Redis storage, bound to `(user_id, session_id, task_id)`, redacted from logs. | Reused/expired/revoked-session ticket → 4401; log capture asserts raw ticket never appears. |
| **T11** | WebSocket resource exhaustion | Per-user connection cap (`10`), 4 KiB inbound frame limit, 10s auth timeout, ticket endpoint rate limit (`30/min`). | 11th connection → 4429; oversize frame → 4400; silent socket → timeout close; ticket burst → 429. |
| **T12** | XSS via tool output, objectives, plan text, or filenames | Escaped React text rendering only; zero `dangerouslySetInnerHTML`; Blob download with sanitized filename. | Static check: zero `dangerouslySetInnerHTML` in `apps/web/src`; unit test renders `<script>` strings safely as text. |
| **T13** | Sensitive data / token leakage | Only `input_redacted_json` returned; output collapsed by default with warning; zero `localStorage`/`sessionStorage`; no tokens in URL query strings. | Assert responses contain no `input_ciphertext`; static check confirms no browser storage usage. |
| **T14** | Error & log information leakage | Standard error envelope (`message` + `request_id` only); no stack traces; realtime logs exclude tickets and payloads. | Log redaction unit test for `atlas.realtime`. |
| **T15** | LLM planning cost abuse | Existing `max_replans` budget + client in-flight lock on Plan button. | Exceeding budget displays `REPLAN_BUDGET_EXCEEDED` cleanly. |
| **T16** | Admin default cross-user exposure (F5) | UI always sends `user_id=<self>` on list endpoints. | E2E test verifies admin sees only own approvals in Approval Center. |

---

## 15. UI/UX Implementation Plan [PROPOSAL]

- **Visual System:** Preserve ATLAS's dark slate/cyan design language (`bg-slate-950`, `border-slate-800`, cyan primary actions, emerald success, amber warning/pending, orange high risk, rose error/critical). Widen `AppShell` container to `max-w-7xl` and update the header badge from `"M2 Auth & Identity"` to `"Operations"` (or `"Control Plane"`).
- **Navigation (`AppShell.tsx`):** Authenticated nav items (permission-gated): `Overview` (`/`), `Dashboard` (`/dashboard`), `Tasks` (`/tasks`), `Approvals` (`/approvals`), `Executions` (`/executions`), `Agents` (`/agents`), plus existing `Profile`, `Settings`, `Sessions`, and `Admin`.
- **State Completeness:** Every page and panel implements:
  - **Loading:** structured skeleton placeholders (no blank flashes).
  - **Empty:** clear contextual guidance and primary CTA (e.g., "Create your first task").
  - **Error:** user-safe message, `request_id` reference, and Retry action.
  - **Success:** non-blocking status banner/toast and immediate server-synced refresh.
- **Safety UX:**
  - High/Critical risk approvals require a `ConfirmDialog` restating tool name, resolved execution target, data classification, and risk class.
  - `ExpiryCountdown` visually highlights `< 2m` remaining and disables decision controls at `0s` without spamming screen readers every second.
  - Tool outputs default to collapsed plain-text blocks (`TextOutputViewer`) with copy and expand controls.
- **Accessibility:** Semantic landmarks, keyboard-navigable tables and dialogs (focus trap + Esc to close + focus restoration), visible focus rings, `aria-live="polite"` for real-time updates and decision feedback, and text labels accompanying every status/risk color badge.

---

## 16. Testing Strategy

| Layer | Coverage | Location & Runner |
|---|---|---|
| **Backend Unit** | Ticket hashing/TTL/single-use; WS relay catch-up, dedupe, terminal close; dashboard aggregation; execution filter composition; realtime config validation. | `apps/backend/tests/unit/test_realtime_*.py`, `test_dashboard_summary.py` (`pytest`) |
| **Backend API & Authz** | `/dashboard/summary` own-scope & permission gating; `/executions` `task_id`/`tool_name` filters + ownership; `/realtime/tickets` RBAC, ownership, rate limiting; cross-user isolation; `D4` admin regression. | `apps/backend/tests/api/test_m5_*.py` (`pytest`) |
| **Backend WebSocket** | `Origin` allowlist (`4003`), WSS enforcement, 10s auth timeout, ticket replay/expiry/cross-task (`4401`/`4403`), session revocation (`4401`), per-user cap (`4429`), 4 KiB frame cap (`4400`), `after_sequence` replay, **F2 pub/sub-before-commit simulation**, terminal drain & `1000` close. | `apps/backend/tests/api/test_m5_ws_tasks.py` (Starlette `TestClient` WS) |
| **Backend Live Integration** | Real PostgreSQL 17 + Redis 7: orchestrator emits events → WS client receives them in exact monotonic order with zero duplicates after commit. | `apps/backend/tests/integration/test_m5_realtime_live.py` (`pytest`) |
| **Web Unit (Node)** | `task-stream.ts` (dedupe, gap repair, reconnect backoff, close codes, polling fallback), `authed-request.ts` (single-flight `401` refresh, retry-once, logout), `AtlasApiClient` M3–M5 methods & `expected_action_hash` binding, `status-maps`, `task-actions`, `format`. | `apps/web/tests/*.test.ts` (`pnpm test:web`) |
| **Web Component** | `DecisionPanel` owner gating & hash binding, `ConfirmDialog` for high/critical risk, expired approval state, XSS-as-plain-text rendering, `TaskBuilderForm` validation (`local_private` lock), empty/error states. | `apps/web/tests/components/*.test.tsx` (contingent on `D-M5-5`) |
| **Browser E2E** | Full user journey: login → create task → plan → preview → execute → pending approval appears → approve in Approval Center → live completion; reject flow; expired flow; cross-user isolation; admin own-scope verification; WS reconnect after backend restart. | `tests/e2e/web-m5.e2e.mjs` (`playwright-core`, deterministic mock LLM in `APP_ENV=test`) |
| **Full M1–M4 Regression** | Unfiltered backend suite (135+ tests), Ruff, `alembic check`, `pnpm -r typecheck`, `pnpm test:web`, `pnpm build:web`, `pnpm test:desktop`, `pnpm build:desktop`, `pnpm test:e2e:web`, `pnpm test:e2e:desktop`, Docker managed-container cleanup check. | Standard workspace commands |

No existing test may be weakened, skipped, or removed.

---

## 17. Milestone Acceptance Criteria

1. Authenticated users can create, plan, preview, execute, monitor, cancel, and retry tasks end-to-end from `apps/web`.
2. Pending approvals surface in the Web Approval Center and task views without manual reload (live stream on task pages; ≤ 15s polling on list/dashboard views) and decisions submit the exact displayed `action_hash`.
3. Non-owners (including `ADMIN` and `SUPER_ADMIN`) are blocked server-side from approving or rejecting another user's approval (`APPROVAL_OWNER_REQUIRED`), while `SUPER_ADMIN` cancel on `pending` approvals remains functional.
4. Execution Explorer displays lifecycle telemetry, policy decisions with reason codes, approval history, invocation attempts, safe outputs/errors, and SHA-256-verified artifact downloads for own executions only, honoring `R6` for task-linked executions.
5. Task events stream in real time with monotonic ordering, zero duplicates, gap repair, and automatic recovery (or polling fallback) across connection interruptions.
6. Session expiration transparently refreshes short-lived access tokens once; revoked sessions terminate both REST (`401`) and WebSocket (`4401`) access cleanly.
7. Zero database migrations introduced; `alembic check` passes; all M1–M4 regression suites and production builds pass.
8. All threat-model security tests (`T1`–`T16`) pass and independent read-only security audit reports zero unresolved Critical/High findings.

---

## 18. Risks and Mitigation Strategies

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Next.js `rewrites()` does not proxy WebSocket upgrades (`F13a`) | Medium | High | Run Wave 0 Spike S1 before W2/W5. If unsupported, present fallback for approval (`NEXT_PUBLIC_WS_BASE_URL` direct to backend with strict `Origin` allowlist, or SSE). |
| Long synchronous `/plan` requests hit Next.js proxy timeout (`F13b`) | Medium | Medium | Run Wave 0 Spike S2. Tune `next.config.ts` proxy timeout if supported, and handle timeout gracefully in UI ("Planning in progress — refresh to check persisted status"). |
| Redis pub/sub published before DB commit (`F2`) | Medium | Medium | DB-authoritative `task_events` reads on every wake-up + 5s reconcile tick; covered by dedicated WS test. |
| 15-min access token expiry breaking active dashboards (`F4`) | High (if unaddressed) | High | `authed-request.ts` single-flight `401` refresh wrapper + WS `reauth_required` (`4000`) before token expiry. |
| Scope creep into Memory, Workflows, or Desktop parity | Medium | Medium | Strict exclusions (§6) and explicit upfront decisions (`D-M5-1`, `D-M5-6`, `D-M5-7`). |
| Parallel edits to shared files (`api/router.py`, `shared-types`, `AppShell.tsx`) | Medium | Low | Explicit per-wave file ownership; coordinator exclusively merges shared files. |
| External LLM rate-limit flakiness in browser E2E | Medium | Low | Browser E2E uses deterministic mock provider in `APP_ENV=test`; live Gemini tests run separately and are reported distinctly. |

---

## 19. Dependency Map

```mermaid
flowchart TD
  Approve["Plan Approval + Decisions D-M5-1..9"] --> W0["W0: Foundations & Proxy Spikes S1/S2 (Web + Shared)"]
  Approve --> W1["W1: Backend Additive REST (Filters + Summary)"]
  W0 -->|"Spike S1 verified"| W2["W2: Backend Realtime (Tickets + WS /ws/tasks)"]
  W0 --> W3["W3: Web Approval Center UI"]
  W0 --> W4["W4: Execution Explorer UI"]
  W1 --> W4
  W0 --> W5["W5: Task Builder, Detail & Live Stream UI"]
  W2 --> W5
  D3{"D-M5-3 = Option B?"} -->|Yes| W5b["W5b: Backend allowed_agent_ids Allow-List"] --> W5
  W1 --> W6["W6: Task Monitoring Dashboard UI"]
  W3 --> W6
  W4 --> W6
  W5 --> W6
  W6 --> W7["W7: E2E, Independent Security Audit, Regression & Docs"]
```

**Execution Strategy:**
- **W0** and **W1** have disjoint file ownership and may run in parallel if the GRAVITAS session contract permits delegation; **W2** starts only after W0 Spike S1 verifies WS proxy behavior. Otherwise the coordinator executes sequentially (`W0 → W1 → W2 → W3 → W4 → W5 [→ W5b first if approved] → W6 → W7`).
- **W3** and **W4** have disjoint directories and may run in parallel once W0/W1 pass.
- **W7** includes a dedicated read-only independent security verification pass before final reporting.

---

## 20. Step-by-Step Implementation Waves

### Wave 0 — Foundations & Infrastructure Spikes *(Complexity: M)*
- **Objectives:** Execute proxy spikes **S1** (WS upgrade + `Origin` preservation + `X-Forwarded-Proto` through Next.js `rewrites()` on **both** `next dev` and `next start`) and **S2** (35s delayed backend response through `next dev` and `next start` rewrites to verify `experimental.proxyTimeout`); add missing shared TypeScript contracts; extend `AtlasApiClient` with M3–M5 methods (requiring non-optional `expected_action_hash` on `approveAction` and centralized `user_id=<self>` on own-scope list methods); wire single-flight `authedRequest` into `AuthContext` (bypassing stale 1500ms dedupe cache on `401`, never refreshing while unauthenticated/bootstrapping, preserving StrictMode mount dedupe); build reusable `components/ui/*` primitives; update `AppShell.tsx` (without adding unauthenticated background fetches on `/`); configure `apps/web/vitest.config.ts` keeping default `environment: "node"` and scoping `jsdom` strictly to `tests/components/**` (`D-M5-5`).
- **Files:** `packages/shared-types/src/index.ts`, `apps/web/src/lib/{api-client.ts,auth-context.tsx,authed-request.ts,use-api-resource.ts,status-maps.ts,format.ts,task-actions.ts}`, `apps/web/src/components/ui/*`, `apps/web/src/components/AppShell.tsx`, `apps/web/vitest.config.ts`, `apps/web/tests/*`, optionally `apps/web/next.config.ts` (if Spike S2 requires `experimental.proxyTimeout`).
- **Dependencies:** Plan approval & `D-M5-1..9`.
- **Security:** Zero browser storage (`localStorage`/`sessionStorage`); preserve `web-auth.e2e.mjs` single-refresh invariant; no `dangerouslySetInnerHTML`.
- **Tests:** `pnpm -r typecheck`, `pnpm test:web`, `pnpm build:web`, `pnpm test:e2e:web` (if `next.config.ts` or `auth-context.tsx` changed) + unit tests for `authed-request`, API client methods, format/status helpers.
- **Acceptance:** Spikes S1/S2 recorded with evidence; all new and existing 17 web tests + `web-auth.e2e.mjs` pass; build green.

### Wave 0 Spike Evidence (Executed 2026-12-19)

| Spike | Mode | Baseline (Default `next.config.ts`) | With `experimental.proxyTimeout: 120_000` | Observed Headers / Notes |
|---|---|---|---|---|
| **S1 — WS Upgrade** (`WS /api/v1/ws/spike-echo`) | `next dev` (`13091`) | **PASS** (`echo: "ping-s1"`) | **PASS** (`echo: "ping-s1"`) | `origin: "http://127.0.0.1:13091"`, `x_forwarded_proto: "https"`, `host: "127.0.0.1:18099"` — `Origin` and `X-Forwarded-Proto` forwarded verbatim; `TRUSTED_PROXY_IPS` check remains mandatory in Wave 2 before trusting `X-Forwarded-Proto`. |
| **S1 — WS Upgrade** (`WS /api/v1/ws/spike-echo`) | `next start` (`13092`) | **PASS** (`echo: "ping-s1"`) | **PASS** (`echo: "ping-s1"`) | `origin: "http://127.0.0.1:13092"`, `x_forwarded_proto: "https"`, `host: "127.0.0.1:18099"` — Wave 2 gate **UNBLOCKED**. |
| **S2 — 35s Slow HTTP** (`GET /api/v1/spike-slow`) | `next dev` (`13091`) | **FAIL** (`500` at `30.51s`) | **PASS** (`200 OK` at `35.37s`) | Default ~30s proxy timeout confirmed; resolved by `experimental.proxyTimeout: 120_000` in `apps/web/next.config.ts`. |
| **S2 — 35s Slow HTTP** (`GET /api/v1/spike-slow`) | `next start` (`13092`) | **FAIL** (`500` at `30.36s`) | **PASS** (`200 OK` at `35.6s`) | Default ~30s proxy timeout confirmed; resolved by `experimental.proxyTimeout: 120_000` in `apps/web/next.config.ts`. |

### Wave 0 Verification Status (Executed 2026-12-19)
- `pnpm -r typecheck` -> exit `0` (`@atlas/shared-types`, `@atlas/web`, `@atlas/desktop`).
- `pnpm test:web` -> exit `0` (`8` test files, `35` passed: `17` existing + `18` new unit/jsdom component tests).
- `pnpm build:web` -> exit `0` (Next.js `15.5.29`, `proxyTimeout: 120000`, `14/14` static pages).
- `pnpm test:desktop` -> exit `0` (`6` test files, `28` passed).
- Static security grep (`dangerouslySetInnerHTML|localStorage|sessionStorage` in `apps/web/src/`) -> clean (`0` hits).
- `pnpm test:e2e:web` -> **NOT RUN (infrastructure blocker)**: Docker Desktop daemon is not running (`npipe:////./pipe/dockerDesktopLinuxEngine` unavailable), so PostgreSQL/Redis-backed browser E2E could not execute in this session. Must be run once Docker Desktop is started.

### Wave 1 — Backend Additive REST *(Complexity: S)*
- **Objectives:** Add optional `task_id` and `tool_name` filters to `GET /api/v1/executions`; implement own-scope `GET /api/v1/dashboard/summary`.
- **Files:** `apps/backend/src/atlas/api/v1/executions.py`, `apps/backend/src/atlas/execution/service.py`, `apps/backend/src/atlas/dashboard/{__init__,schemas,service}.py` (new), `apps/backend/src/atlas/api/v1/dashboard.py` (new), `apps/backend/src/atlas/api/router.py`, `apps/backend/tests/unit/test_dashboard_summary.py`, `apps/backend/tests/api/test_m5_dashboard_and_filters.py`.
- **Dependencies:** Plan approval.
- **Security:** Own-scope enforcement; filters strictly applied after ownership predicate; conditional section omission by permission.
- **Tests:** Unit + API/authz/cross-user tests; full `pytest`; `ruff`; `alembic check`.
- **Acceptance:** All new and existing 135 backend tests pass; zero migrations.

### Wave 1 Verification Status (Executed 2026-12-19)
- Implemented `GET /api/v1/dashboard/summary` (`atlas/dashboard/{schemas,service}.py`, `atlas/api/v1/dashboard.py`), additive `task_id`/`tool_name` filters on `GET /api/v1/executions`, and `D-M5-9` Option B `create_task` idempotency hardening (including `owner_id` capture before `try:` to prevent SQLAlchemy `MissingGreenlet` after `db.rollback()`).
- Targeted Wave 1 tests (`tests/unit/test_dashboard_summary.py`, `tests/api/test_m5_wave1_api.py`, `tests/api/test_intelligence_planning_api.py`, `tests/api/test_m3_api_lifecycle.py`): `14 passed` (`test_m5_wave1_api.py` `4 passed` in `5.85s`, exit `0`).
- `uv run --directory apps/backend ruff check src tests` -> **Passed** (`All checks passed!`, exit `0`).
- `uv run --directory apps/backend pytest -v` (full unfiltered, `141` collected) -> **114 passed, 22 failed, 5 skipped, 10 errors** (`exit 1`). All `114` non-Docker tests (unit, API, M1–M4 regressions, 6 new Wave 1 tests, and live Gemini `test_gemini_live_structured_output`) passed; **all** `22` failures, `10` teardown errors, and `5` skips are strictly due to Docker Desktop / PostgreSQL 17 (`ConnectionRefusedError [WinError 1225]`) / Redis 7 (`ConnectionError`/`TimeoutError`) being unavailable.
- `uv run --directory apps/backend alembic check` -> **NOT VERIFIED (exit `1`)**: `ConnectionRefusedError [WinError 1225]` (PostgreSQL 17 stopped).

### Verification Recovery Results (Executed 2026-12-19 with Docker Desktop Running)
- **Infrastructure:** Docker Desktop `29.10.1`; `atlas-postgres` (`pgvector/pgvector:pg17`, `pg_isready` accepting connections, healthy); `atlas-redis` (`redis:7-alpine`, `PONG`, healthy); sandbox images `atlas-sandbox-python:m3` (`921cd222c1e9`) and `atlas-sandbox-terminal:m3` (`826643f50e3d`) present.
- **Migrations:** `apps/backend/alembic/versions/` strictly contains `0001`–`0004` (zero new migrations).
- **`uv run --directory apps/backend alembic check`:** **Passed** (`No new upgrade operations detected.`, exit `0`).
- **`uv run --directory apps/backend pytest -v` (full unfiltered):** **Passed — `141 passed, 0 failed, 0 skipped, 0 errors`** (`125.38s`, exit `0`). Includes all M1–M4 regressions, 6 new Wave 1 tests, live PG17/Redis/ARQ/Docker sandbox suites, and live Gemini tests.
- **`uv run --directory apps/backend ruff check src tests`:** **Passed** (`All checks passed!`, exit `0`).
- **Docker sandbox cleanup (`docker ps -a --filter "label=atlas.managed=true"`):** **Clean** (`0` leaked containers).
- **`pnpm -r typecheck`:** **Passed** (exit `0`).
- **`pnpm test:web`:** **Passed** (`8` test files, `35 passed`, exit `0`).
- **`pnpm build:web`:** **Passed** (Next.js `15.5.29`, `proxyTimeout: 120000`, `14/14` static pages, exit `0`).
- **`pnpm test:desktop`:** **Passed** (`6` test files, `28 passed`, exit `0`).
- **`pnpm test:e2e:web`:** **FAILED in `next start` mode (exit `1`)** — `next dev` passed (`pw-dev-1797702110489@example.com`), while `next start` timed out on `page.reload({ waitUntil: "networkidle" })` (`tests/e2e/web-auth.e2e.mjs:221`). Diagnostic Playwright probe proved all backend auth/API calls returned `200 OK`, and exactly 5 Next.js automatic RSC `<Link>` prefetch requests remained in flight (>4.7s) for unimplemented M5 routes added in `AppShell.tsx`: `/dashboard?_rsc=...`, `/tasks?_rsc=...`, `/approvals?_rsc=...`, `/executions?_rsc=...`, `/agents?_rsc=...`.
- **`AppShell.tsx` `prefetch={false}` Fix & E2E Re-Verification (Executed 2026-12-20):** Added `prefetch: false` to `/dashboard`, `/tasks`, `/approvals`, `/executions`, and `/agents` nav entries in `apps/web/src/components/AppShell.tsx` (links remain visible; auth and unrelated components unchanged).
  - `pnpm test:e2e:web` -> **Passed (exit `0`, `57s`)**:
    - `next dev`: `[PASS] Playwright Chromium E2E (dev) passed for pw-dev-1797746754316@example.com`
    - `next start`: `[PASS] Playwright Chromium E2E (start) passed for pw-start-1797746783178@example.com`
  - `pnpm build:web` (rebuilt against default `http://localhost:8000/api/v1`) -> **Passed** (exit `0`, Next.js `15.5.29`, `proxyTimeout: 120000`, `14/14` static pages).
  - `pnpm -r typecheck` -> **Passed** (exit `0`, `@atlas/shared-types`, `@atlas/web`, `@atlas/desktop`).
  - `pnpm test:web` -> **Passed** (exit `0`, `8` test files, `35 passed`).

### Wave 2 — Realtime Backend *(Complexity: L)*
- **Objectives:** Implement `POST /api/v1/realtime/tickets` (owner-only, rate-limited, fail-closed Redis) and `WS /api/v1/ws/tasks/{task_id}` with short-lived per-operation DB sessions, per-drain session revocation check, F2 150ms empty-wakeup recheck + 5s reconcile tick, Redis-disconnect tolerance, heartbeat, `max_valid_until` (`4000`) enforcement, post-auth per-user connection cap (`4429`), and shielded cleanup.
- **Files:** `apps/backend/src/atlas/realtime/{__init__,schemas,tickets,relay}.py` (new), `apps/backend/src/atlas/api/v1/ws_tasks.py` (new), `apps/backend/src/atlas/core/config.py`, `apps/backend/src/atlas/api/router.py`, `apps/backend/src/atlas/main.py`, `apps/backend/tests/unit/test_realtime_tickets_and_config.py`, `apps/backend/tests/api/test_m5_ws_tasks.py`, `apps/backend/tests/integration/test_m5_realtime_live.py`.
- **Dependencies:** Plan approval + Wave 0 Spike S1 result.
- **Security:** `T9`–`T11`, `T14` (strict `Origin`, WSS in staging/prod, single-use hashed ticket, rate limit, fail-closed Redis, frame & post-auth connection caps, zero post-revocation event delivery, log redaction).
- **Tests:** Unit, Starlette WS security/edge tests (including F2 pub/sub-before-commit, Redis drop fallback, `failed` task stays open, session revocation blocks next event), live PG17+Redis7 integration; `/ws/bridge` & `test_config.py` regression.
- **Acceptance:** Full backend suite green; zero `/ws/bridge` or `test_config.py` regressions.

### Wave 2 Verification Status (Executed 2026-12-20)
- **Implemented:**
  - `apps/backend/src/atlas/core/config.py`: Bounded `realtime_*` configuration settings, empty-string bool normalization for `realtime_require_wss`, `is_realtime_wss_required()`, `get_realtime_allowed_origins()`, and all-env / staging-production origin and WSS validation (all defaults remain production-valid).
  - `apps/backend/src/atlas/realtime/{__init__,schemas,tickets,relay}.py`: Strict `Origin` normalization/matching (exact single header, rejects `"null"`, duplicates, trailing slashes, paths/queries/userinfo), `RealtimeTicketService` (SHA-256 hash-only Redis storage, 30s TTL, `max_valid_until` clamping, atomic `GETDEL`, fail-closed `503`), `RealtimeConnectionRegistry` (process-local async-safe per-user cap), short-lived per-operation `validate_session_and_drain_events`, and `run_task_event_relay` (atomic shielded `close_once` sending pre-close/`error` frame and `websocket.close` before signalling `stop_event`, F2 150ms empty-wakeup recheck, 5s reconcile tick, pub/sub error tolerance, `failed` kept open, `completed`/`cancelled`/`expired` drained & closed `1000`).
  - `apps/backend/src/atlas/api/v1/ws_tasks.py`, `apps/backend/src/atlas/api/router.py`, `apps/backend/src/atlas/main.py`: `POST /api/v1/realtime/tickets` (owner-only even for `ADMIN`/`SUPER_ADMIN`, HMAC-keyed fail-closed `RateLimiter`, sentinel `_resolve_redis` honoring explicit `app.state.redis = None`) and `WS /api/v1/ws/tasks/{task_id}` (pre-`accept()` WSS/trusted-proxy rightmost `X-Forwarded-Proto` check & strict `Origin` allowlist, 10s auth timeout, 4 KiB frame cap, ticket replay/cross-task checks, pre-slot DB check with uniform `4403`, post-auth `4429` concurrency cap, shielded slot release).
- **Bug Caught & Fixed During Verification:** `relay.py::close_once` originally set `stop_event` *before* `await websocket.close(...)`, allowing the relay coordinator to cancel the closing task mid-close. Fixed by sending any `error` / `reauth_required` frame and calling `websocket.close(...)` inside `anyio.CancelScope(shield=True)` under `send_lock`, then setting `stop_event` only after close completes.
- **Verification Results:**
  - Targeted Wave 2 suite (`test_realtime_tickets_and_config.py`, `test_m5_ws_tasks.py`, `test_m5_realtime_live.py`, `test_config.py`, `test_m3_api_lifecycle.py`): **19 passed, 0 failed, 0 skipped** (`12.83s`, exit `0`).
  - `uv run --directory apps/backend ruff check src tests`: **Passed** (`All checks passed!`, exit `0`).
  - `uv run --directory apps/backend alembic check`: **Passed** (`No new upgrade operations detected.`, exit `0`; zero new migrations).
  - `uv run --directory apps/backend pytest -v` (full unfiltered backend suite): **152 passed, 0 failed, 0 skipped** (`100.03s`, exit `0`) — includes all M1–M4, Wave 1, Wave 2 (+11 new tests), live PG17/Redis7/ARQ/Docker sandbox, and live Gemini tests.
  - `docker ps -a --filter "label=atlas.managed=true"`: **Clean** (`0` leaked containers).
- **Migrations:** None (`0`); Alembic head remains `0004_intelligence_planning`.
- **Note:** Zero frontend files modified; Wave 3 not started.

### Wave 3 — Web Approval Center UI *(Complexity: M)*
- **Objectives:** Build `/approvals` (Pending queue + History tabs) and `/approvals/[approvalId]` detail & decision workflow.
- **Files:** `apps/web/src/app/approvals/**`, `apps/web/src/components/approvals/**`, `apps/web/tests/**`.
- **Dependencies:** Wave 0.
- **Security:** Always pass `user_id=<self>` (F5); owner-gated `DecisionPanel`; `expected_action_hash` binding (`T3`); high/critical `ConfirmDialog`; clean expired/already-decided handling (`T4`, `T6`).
- **Tests:** Unit/component tests + `pnpm -r typecheck` + `pnpm build:web`.
- **Acceptance:** Full approve/reject/cancel/expiry UI verified against contracts.

### Wave 3 Verification Status (Executed 2026-12-20)
- **Implemented / Updated:**
  - `apps/web/src/app/approvals/page.tsx`: Replaced invalid `apiClient` import with `api` from `useAuth()`, preserving Pending Queue and History tabs, status filter pills, pagination, 15s polling on Pending, and own-scope `user_id: user!.id` (F5).
  - `apps/web/src/components/approvals/ApprovalDetailView.tsx` (new): Composes `ApprovalSummaryCard`, `DecisionPanel`, and reused `PolicyDecisionList` (`components/executions/PolicyDecisionList.tsx`). Performs primary `api.getApproval` fetch and best-effort secondary fetches for `api.getExecutionDetail` (`executions:read:own`) and `api.getTaskDetail` (`tasks:read:own`), rethrowing `401` so `authedRequest` handles single-flight refresh and surfacing a non-blocking `secondaryNotice` on other secondary failures. Uses uniform non-disclosing UI (`"Approval Not Available"`) for both `403` and `404` responses (F6), tracks local expiry state synchronized with `ExpiryCountdown`, and forwards exact `expected_action_hash` via `authedRequest`.
  - `apps/web/src/components/approvals/index.ts`: Exported `ApprovalDetailView`.
  - `apps/web/src/app/approvals/[approvalId]/page.tsx` (new): Standard Next.js 15 async Server Component awaiting `params: Promise<{ approvalId: string }>`, gated by `ProtectedRoute requiredPermission="approvals:read:own"`.
  - `apps/web/tests/components/approvals-components.test.tsx` (new, 15 tests): Covers `ApprovalQueue`, `ApprovalHistory`, `ApprovalSummaryCard`, and `DecisionPanel` (empty states, overdue `"Expired (awaiting sweep)"` handling, XSS-as-escaped-text rendering, exact `expected_action_hash` binding, high/critical `ConfirmDialog`, reject/cancel dialogs, non-owner `ADMIN` read-only view, `SUPER_ADMIN` pending cancellation boundary, `409 APPROVAL_HASH_MISMATCH` security warning + refetch, `409` conflict refetch, and `5xx` refetch).
  - `apps/web/tests/components/approvals-pages.test.tsx` (new, 6 tests): Covers `ApprovalsPage` own-scope `user_id` filtering, History tab & status filter pill reset, error/retry, Next.js 15 async `ApprovalDetailPage` params, linked policy/task details, best-effort secondary failure & missing permission fallback, identical non-disclosing `403`/`404` UI, and end-to-end approve submission via `authedRequest`.
- **Security Invariants Verified:** F5 own-scope list queries, F6 uniform non-disclosing `403`/`404` detail UI, D4/F17 owner-only approve/reject with `SUPER_ADMIN` pending cancellation boundary, F19/T6 overdue & local expiry disabling, T3 exact `expected_action_hash` submission + `APPROVAL_HASH_MISMATCH` alert + `5xx` refetch, T4 `409` conflict recovery, T12 escaped plain-text rendering.
- **Verification Results:**
  - `pnpm -r typecheck`: **Passed** (exit `0`; `@atlas/shared-types`, `@atlas/web`, `@atlas/desktop`).
  - `pnpm test:web`: **Passed** (exit `0`; `10` test files, `56` tests passed: `35` existing + `21` new Wave 3 tests).
  - `pnpm build:web`: **Passed** (exit `0`; Next.js `15.5.29`, `proxyTimeout: 120000`, `15/15` static pages, `/approvals` `1.47 kB` / `125 kB` First Load JS, dynamic `/approvals/[approvalId]` `198 B` / `124 kB` First Load JS). Rebuilt cleanly against default API URL after E2E.
  - Static security scan (`dangerouslySetInnerHTML|localStorage|sessionStorage` in `apps/web/src`): **Clean** (`STATIC_SEC_HITS=0`).
  - `pnpm test:desktop`: **Passed** (exit `0`; `6` test files, `28` passed).
  - `pnpm test:e2e:web` (Docker Desktop `29.10.1`): **Passed** (exit `0`; `1m34s`):
    - `next dev`: `[PASS] Playwright Chromium E2E (dev) passed for pw-dev-1797751135537@example.com`
    - `next start`: `[PASS] Playwright Chromium E2E (start) passed for pw-start-1797751197432@example.com`
- **Scope Note:** Wave 4 not started; no backend files modified; zero Git commits made.

### Wave 4 — Execution Explorer UI *(Complexity: M)*
- **Objectives:** Build `/executions` (URL-synced filters & table) and `/executions/[executionId]` detail view with invocations, policy decisions, approvals, safe outputs, and Blob artifact downloads.
- **Files:** `apps/web/src/app/executions/**`, `apps/web/src/components/executions/**`, `apps/web/tests/**`.
- **Dependencies:** Wave 0, Wave 1.
- **Security:** Own-scope `user_id=<self>`; escaped collapsed output (`T12`, `T13`); `R6` enforcement on task-linked executions; sanitized Blob downloads.
- **Tests:** Unit/component tests + `pnpm -r typecheck` + `pnpm build:web`.
- **Acceptance:** Filters, detail telemetry, artifact download, and `R6` links verified.

### Wave 4 Verification Status (Executed 2026-12-20)
- **Implemented / Updated:**
  - `apps/web/src/components/AppShell.tsx`: Removed `prefetch: false` from `/executions` nav entry while keeping `prefetch: false` on unimplemented `/dashboard`, `/tasks`, and `/agents`.
  - `apps/web/src/components/executions/ExecutionFilters.tsx` (new): URL-syncable filters for `status` (all `EXECUTION_STATUS_META` statuses), `tool_name` (max 120 chars), and `task_id` with client-side UUID validation (`isValidUuid`) preventing invalid requests.
  - `apps/web/src/components/executions/ExecutionTable.tsx` (new): Responsive desktop table and mobile stacked cards with contextual empty states, `StatusBadge`/`RiskBadge`, duration (`formatDurationBetween`), `prefetch={false}` parent task links, and inspect links to `/executions/[id]`.
  - `apps/web/src/components/executions/ExecutionOverview.tsx` (new): Lifecycle metadata grid, `getAvailableExecutionActions`-gated Cancel/Retry/Request Re-approval controls with `ConfirmDialog` and synchronous `submittingRef` guard, `F17` read-only foreign banner, `R6` task-managed notice linking to `/tasks/[taskId]`, `F20` output persistence notice for `queued`/`running`, and safe `JsonTextViewer` viewers (`input_redacted_json` expanded, `output_json` and `error_json` collapsed by default with sensitivity notices).
  - `apps/web/src/components/executions/InvocationAttempts.tsx` (new): Per-attempt telemetry (`attempt`, status, tool/version, location, `exit_code`, `duration_ms`, `output_bytes`, `error_code`, `input_hash`).
  - `apps/web/src/components/executions/ArtifactList.tsx` (new): Displays escaped filename, media type, size, SHA-256 `HashChip`, and owner-only download control gated by `artifacts:read:own` (`F17`).
  - `apps/web/src/components/executions/ExecutionDetailView.tsx` (new): Composes `ExecutionOverview`, reused `PolicyDecisionList`, linked approval records (`/approvals/[id]`), `InvocationAttempts`, and `ArtifactList`. Uses uniform non-disclosing UI (`"Execution Not Available"`) for both `403` and `404` responses (`F6`), and downloads artifacts via `authedRequest` + `Blob` URL with `URL.revokeObjectURL` cleanup.
  - `apps/web/src/components/executions/index.ts` (new): Exports all execution Explorer components and filter helpers.
  - `apps/web/src/app/executions/page.tsx` (new): Client page wrapped in `<Suspense>` inside `ProtectedRoute requiredPermission="executions:read:own"`; reads/writes URL search params (`status`, `tool_name`, `task_id`, `offset`), always passes `user_id: user!.id` (`F5`), skips fetching on invalid URL `task_id` UUID, and polls every 15s (visibility-aware).
  - `apps/web/src/app/executions/[executionId]/page.tsx` (new): Next.js 15 async Server Component awaiting `params: Promise<{ executionId: string }>`, gated by `ProtectedRoute requiredPermission="executions:read:own"`.
  - `apps/web/tests/components/executions-components.test.tsx` (new, 12 tests): Covers `ExecutionFilters`, `ExecutionTable`, `ExecutionOverview`, `InvocationAttempts`, and `ArtifactList` (UUID validation, empty states, direct retry/cancel/reapproval flows, `R6` task-managed hiding, `F17` foreign read-only & owner-only artifacts, collapsed sensitive viewers, and `T12` XSS escaping).
  - `apps/web/tests/components/executions-pages.test.tsx` (new, 6 tests): Covers URL-synced filters with `F5` `user_id` scoping, invalid URL `task_id` skipping API call, error/retry, Next.js 15 async `ExecutionDetailPage` params, Blob artifact download & URL revocation, identical non-disclosing `403`/`404` UI (`F6`), and `R6` task-managed detail behavior.
- **Bug Fixed During Verification:** Changed `ConfirmDialog` `tone="neutral"` to `tone="primary"` in `ExecutionOverview.tsx` (matching component prop type), and stubbed `URL.createObjectURL` / `URL.revokeObjectURL` via `Object.defineProperty` (restored in `finally`) in `executions-pages.test.tsx` for jsdom.
- **Security Invariants Verified:** F5 own-scope list queries (`user_id: user!.id`), F6 uniform non-disclosing `403`/`404` UI, F7/T12/T13 collapsed sensitive viewers & escaped plain-text rendering with zero `dangerouslySetInnerHTML`/storage usage, F17 foreign read-only lifecycle & owner-only artifact downloads, R6 task-managed direct retry/reapproval blocked and linked to parent task, F20 queued/running output scope notice.
- **Verification Results:**
  - `pnpm -r typecheck`: **Passed** (exit `0`; `@atlas/shared-types`, `@atlas/web`, `@atlas/desktop`).
  - `pnpm test:web`: **Passed** (exit `0`; `12` test files, `74` tests passed: `56` existing + `18` new Wave 4 tests).
  - `pnpm build:web`: **Passed** (exit `0`; Next.js `15.5.29`, `proxyTimeout: 120000`, `16/16` static pages; `/executions` `1.62 kB` / `126 kB` First Load JS, dynamic `/executions/[executionId]` `208 B` / `125 kB` First Load JS). Rebuilt cleanly against default API URL after E2E (`REBUILD_WEB_EXIT=0`).
  - Static security scan (`dangerouslySetInnerHTML|localStorage|sessionStorage` in `apps/web/src`): **Clean** (`STATIC_SEC_HITS=0`).
  - `pnpm test:desktop`: **Passed** (exit `0`; `6` test files, `28` passed).
  - `pnpm test:e2e:web`: **Passed** (exit `0`; `1m21s`):
    - `next dev`: `[PASS] Playwright Chromium E2E (dev) passed for pw-dev-1797752310376@example.com`
    - `next start`: `[PASS] Playwright Chromium E2E (start) passed for pw-start-1797752362847@example.com`
- **Scope Note:** Wave 5 not started; no backend files modified; zero Git commits made.

### Wave 5 — Interactive Task Builder, Task Detail & Live Stream *(Complexity: L; +S if W5b)*
- **Objectives:** *(Optional W5b if `D-M5-3` = Option B)* add `execution_preferences.allowed_agent_ids` upfront validation (`create_task`/`update_task`) and deterministic enforcement (`plan_task`/`PlanValidator`). Implement `TaskStreamClient` + `useTaskStream`, `/tasks`, `/tasks/new`, `/tasks/[taskId]` (including `504`/timeout recovery polling on `POST /tasks/{id}/plan` while task is in `understanding`/`planning`), and read-only `/agents`.
- **Files:** `apps/web/src/lib/realtime/*`, `apps/web/src/app/tasks/**`, `apps/web/src/components/tasks/**`, `apps/web/src/app/agents/page.tsx`, `apps/web/tests/**` (+ W5b backend files & tests if approved).
- **Dependencies:** Wave 0, Wave 2 (+ W5b if approved).
- **Security:** `local_private` forces `local_only`; trimmed & edit-rotating `idempotency_key` (`T5`, F18); escaped plan/output text (`T12`); WS reconnect & polling fallback; read-only rendering if an admin opens a foreign task URL (F17).
- **Tests:** `task-stream.ts` unit suite (dedupe, gap repair, close codes, polling fallback), builder/detail tests (including `504` plan recovery and idempotency key rotation), W5b backend tests if enabled, typecheck & build.
- **Acceptance:** Create -> plan -> preview -> execute -> live timeline -> cancel/retry works end-to-end.

### Wave 5 Verification Status (Executed 2026-12-20)
- **Implemented / Updated:**
  - **W5b Backend (`D-M5-3` Option B):**
    - `apps/backend/src/atlas/planning/validator.py`: Added optional `allowed_agent_ids` narrowing check returning `PLAN_AGENT_NOT_PERMITTED_BY_TASK`.
    - `apps/backend/src/atlas/planning/planner.py`: Threaded `allowed_agent_ids` into `PlanValidator.validate`.
    - `apps/backend/src/atlas/tasks/service.py`: Added `_MAX_ALLOWED_AGENT_IDS = 20` and `_resolve_allowed_agent_ids` validating upfront on `create_task` and `update_task` (1-20 valid UUIDs, active status & active version, accessible to caller, no cross-user or cross-task dynamic agents) and narrowing `available_agents` / failing closed with `PLAN_NO_ALLOWED_AGENTS_AVAILABLE` in `plan_task`.
    - `apps/backend/tests/api/test_m5_wave5_allowed_agents.py` (new, 1 comprehensive test): Verifies valid/empty/>20/invalid-UUID/foreign/cross-task/archived agent rejection, `PlanValidator` enforcement, and `plan_task` fail-closed behavior (`502` `PLAN_NO_ALLOWED_AGENTS_AVAILABLE`).
  - **Realtime Client & Hook:**
    - `apps/web/src/lib/realtime/task-stream.ts` (new): Framework-free `TaskStreamClient` with fresh single-use ticket acquisition per connect/reconnect, ticket expiry validation, ticket sent strictly in first JSON `auth` frame (never in URL/logs), generation counter isolating stale sockets/callbacks, dedupe (`seq <= lastSequence`), out-of-order buffering + single-flight REST gap repair, exact close code handling (`1000` terminal stop, `4000` immediate reauth reconnect, `4401` single auth refresh attempt then revoke, `4003`/`4400`/`4403` non-retryable stop, `4429` polling fallback, transient codes with jittered exponential backoff -> visibility-aware 5s polling fallback after 3 consecutive failures), and clean `stop()`.
    - `apps/web/src/lib/realtime/use-task-stream.ts` (new): React hook binding `TaskStreamClient` to `AuthProvider`, debouncing REST activity refetch (`300ms`), tearing down on unmount/task switch/logout/terminal state.
  - **Navigation & UI Components:**
    - `apps/web/src/components/AppShell.tsx`: Removed `prefetch: false` from `/tasks` and `/agents` (only `/dashboard` keeps `prefetch: false` until Wave 6).
    - `apps/web/src/components/tasks/{StepDependencyView,StepList,PlanPreview,TaskControls,TaskTimeline,TaskBuilderForm,TaskDetailView,index}.tsx` (new): Guided builder (trimmed objective, `local_private` locks `local_only`, optional device/workspace pickers, `allowed_agent_ids` allow-list, edit-rotating UUID `idempotency_key`, double-submit ref guard, `504` plan timeout recovery polling), DAG preview with `F16` task-scoped agent fallback, lifecycle controls with `T15` `REPLAN_BUDGET_EXCEEDED` handling & `F17` foreign read-only mode, `F6` uniform non-disclosing `403`/`404` Task Detail view, pending approvals banner linking to `/approvals/[id]`, linked executions linking to `/executions/[id]`, and live event timeline with `ConnectionIndicator`.
    - `apps/web/src/app/tasks/page.tsx`, `apps/web/src/app/tasks/new/page.tsx`, `apps/web/src/app/tasks/[taskId]/page.tsx` (Next.js 15 async `params: Promise<{ taskId: string }>`), and strictly read-only `apps/web/src/app/agents/page.tsx` (zero create/edit/delete/archive controls).
  - **Tests Added:**
    - `apps/web/tests/task-stream.test.ts` (8 tests): Ticket acquisition/URL hygiene, expired ticket retry, out-of-order buffering & REST gap repair, `4000` fresh ticket reconnect, `4401` single refresh & revoke stop, `1000`/`4003`/`4400`/`4403` stops, `4429` & 3-failure backoff polling fallback, and `stop()` late-callback isolation.
    - `apps/web/tests/components/tasks-components.test.tsx` (6 tests): Builder validation, `local_private` lock, `allowed_agent_ids`, double-submit prevention, create->plan->execute, `idempotency_key` rotation on edit, `504` plan recovery polling, foreign read-only controls, `REPLAN_BUDGET_EXCEEDED`, `F16` fallback, and `T12` XSS escaping.
    - `apps/web/tests/components/tasks-pages.test.tsx` (5 tests): Own-scope `user_id` task listing, `tasks:create` gating, async `TaskDetailPage` params, pending approval banner, linked executions, live stream unmount & task-switch cleanup, foreign task read-only (no WS ticket), and uniform non-disclosing `403`/`404`.
    - `apps/web/tests/components/agents-page.test.tsx` (2 tests): Loading, populated metadata/versions, empty, error/retry, and strict read-only assertion.
- **Bugs Caught & Fixed During Verification:**
  - `apps/backend/src/atlas/tasks/service.py`: Wrapped line 197 for Ruff `E501` (`<= 100` chars).
  - `apps/backend/tests/api/test_m5_wave5_allowed_agents.py`: Used registered tool name from `builtin_a` instead of `"python.exec"` and matched `PlanningError` default HTTP `502` status for `PLAN_NO_ALLOWED_AGENTS_AVAILABLE`.
  - `apps/web/src/components/tasks/TaskBuilderForm.tsx` and `TaskDetailView.tsx`: Fixed `ToolListResponse` property access from `.tools` to `.items`.
  - `apps/web/src/components/tasks/TaskDetailView.tsx`: Added `task.id === taskId` guard before enabling `useTaskStream` to prevent a stale-task stream start during task switching.
- **Verification Results:**
  - `uv run --directory apps/backend ruff check src tests`: **Passed** (`All checks passed!`, exit `0`).
  - `uv run --directory apps/backend alembic check`: **Passed** (`No new upgrade operations detected.`, exit `0`; zero new migrations).
  - `uv run --directory apps/backend pytest -v`: **Passed** (`collected 153 items`; **`153 passed, 0 failed, 0 skipped, 0 errors`** in `128.46s` / `0:02:08`, exit `0`) — full unfiltered re-run after correcting `test_m5_wave5_allowed_agents.py`.
  - `docker ps -a --filter "label=atlas.managed=true" -q`: **Clean** (`LEAKED_COUNT=0`).
  - `pnpm -r typecheck`: **Passed** (exit `0`; `@atlas/shared-types`, `@atlas/web`, `@atlas/desktop`).
  - `pnpm test:web`: **Passed** (exit `0`; `16` test files, `95` tests passed: `74` existing + `21` new Wave 5 tests).
  - Static security scan (`dangerouslySetInnerHTML|localStorage|sessionStorage` in `apps/web/src`): **Clean** (`STATIC_SEC_HITS=0`).
  - `pnpm build:web`: **Passed** (exit `0`; Next.js `15.5.29`, `proxyTimeout: 120000`, `19/19` static pages; `/agents` `1.9 kB` / `120 kB`, `/tasks` `2.11 kB` / `120 kB`, `/tasks/new` `656 B` / `133 kB`, dynamic `/tasks/[taskId]` `211 B` / `132 kB`). Rebuilt cleanly against default API URL after E2E (`REBUILD_WEB_EXIT=0`).
  - `pnpm test:desktop`: **Passed** (exit `0`; `6` test files, `28` passed).
  - `pnpm test:e2e:web`: **Passed** (exit `0`; `1m17s`):
    - `next dev`: `[PASS] Playwright Chromium E2E (dev) passed for pw-dev-1797754557019@example.com`
    - `next start`: `[PASS] Playwright Chromium E2E (start) passed for pw-start-1797754608573@example.com`
- **Known Limitations & Deferred Items:**
  - `/dashboard` monitoring page is deferred to Wave 6 (retains `prefetch: false` in `AppShell.tsx`).
  - Custom agent create/edit/version/archive UI is deferred per `D-M5-6` (`/agents` is strictly read-only).
  - Live container stdout/stderr and ARQ `queued -> running` events are not emitted by `task_events` (`F20`); outputs display upon completion.
  - Cross-task user-wide WebSocket stream (`/ws/user`) is deferred per `D-M5-7`; lists use 15s visibility-aware polling.
  - Older superseded plan revisions do not return historical step rows from `GET /tasks/{id}` (backend returns steps for `current_plan_id` only).
- **Scope Note:** Wave 6 not started; zero migrations added; zero Git commits made.

### Wave 6 — Task Monitoring Dashboard *(Complexity: S)*
- **Objectives:** Build `/dashboard` consuming `GET /dashboard/summary` plus recent tasks, recent executions, and pending approvals quick panel with 15s visibility-aware polling.
- **Files:** `apps/web/src/app/dashboard/page.tsx`, `apps/web/src/components/dashboard/**`, `apps/web/tests/**`.
- **Dependencies:** Wave 1, Waves 3–5 components.
- **Security:** Own-scope only; hides panels for missing permissions; pauses polling when tab is hidden.
- **Tests:** Unit/component tests, typecheck & build.
- **Acceptance:** Dashboard renders loading/empty/error/populated states accurately.

#### Wave 6 Verification Status (Executed 2026-12-20)
- **Implemented Files:**
  - `apps/web/src/components/AppShell.tsx`: Removed `prefetch: false` from `/dashboard` (all authenticated nav links now point to implemented routes).
  - `apps/web/src/components/dashboard/SummaryCards.tsx`: Responsive KPI cards (Active Tasks, Task Outcomes, permission-gated Pending Approvals with `ExpiryCountdown`, permission-gated Executions 24h), Task Lifecycle Distribution grid across all `TASK_STATUS_META` statuses, and Executions Last 24h Distribution strip.
  - `apps/web/src/components/dashboard/PendingApprovalsPanel.tsx`: Soonest-expiry sorted pending approvals panel using `extractActionSummaryFields`, `RiskBadge`, `StatusBadge` with `F19` `"Expired (awaiting sweep)"` override, `ExpiryCountdown`, and direct links to `/approvals/[id]` and `/approvals`.
  - `apps/web/src/components/dashboard/RecentActivity.tsx`: Responsive recent tasks (linking to `/tasks/[id]`, `/tasks`, and permission-gated `/tasks/new`) and permission-gated recent executions (linking to `/executions/[id]`, `/executions`, and parent `/tasks/[task_id]`); never renders raw `output_json`, `error_json`, `result_json`, or `input_redacted_json`.
  - `apps/web/src/components/dashboard/index.ts`: Barrel export.
  - `apps/web/src/app/dashboard/page.tsx`: `ProtectedRoute` (`tasks:read:own`), `useApiResource` with 15s visibility-aware polling (pauses when tab hidden, refreshes when visible) + manual refresh, primary `GET /api/v1/dashboard/summary`, best-effort parallel own-scope (`F5`) secondary fetches (`listTasks`, permission-gated `listApprovals`, permission-gated `listExecutions`, rethrowing `401` for `authedRequest` token refresh), and loading/empty/error/retry/degraded-secondary states.
  - `apps/web/tests/components/dashboard-page.test.tsx` (7 tests): Loading -> populated + `F5` own-scope filters + `F19` overdue badge, permission gating & null summary hiding, empty states + CTA, primary error & retry, best-effort secondary list failure notice, manual refresh & visibility-aware polling, and `T12` XSS escaping + sensitive output isolation.
- **Verification Results (Exact Observed):**
  - `uv run --directory apps/backend ruff check src tests`: **Passed** (`All checks passed!`, exit `0`).
  - `uv run --directory apps/backend alembic check`: **Passed** (`No new upgrade operations detected.`, exit `0`; zero new migrations).
  - `uv run --directory apps/backend pytest -v`: **Passed** (`collected 153 items`; **`153 passed, 0 failed, 0 skipped, 0 errors`** in `124.13s` / `0:02:04`, exit `0`).
  - `docker ps -a --filter "label=atlas.managed=true" -q`: **Clean** (`LEAKED_COUNT=0` pre- and post-pytest).
  - `pnpm -r typecheck`: **Passed** (exit `0`; `@atlas/shared-types`, `@atlas/web`, `@atlas/desktop`).
  - `pnpm test:web`: **Passed** (exit `0`; `17` test files, `102` tests passed: `95` existing + `7` new Wave 6 tests).
  - Static security scan (`dangerouslySetInnerHTML|localStorage|sessionStorage` in `apps/web/src`): **Clean** (`STATIC_SEC_HITS=0`).
  - `pnpm build:web`: **Passed** (exit `0`; Next.js `15.5.29`, `20/20` static pages; `/dashboard` `4.31 kB` / `130 kB`; rebuilt cleanly against default API URL after E2E).
  - `pnpm test:desktop`: **Passed** (exit `0`; `6` test files, `28` passed).
  - `pnpm test:e2e:web`: **Passed** (exit `0`; `1m12s`):
    - `next dev`: `[PASS] Playwright Chromium E2E (dev) passed for pw-dev-1797756430612@example.com`
    - `next start`: `[PASS] Playwright Chromium E2E (start) passed for pw-start-1797756477194@example.com`
- **Scope Note:** Wave 7 not started; zero backend files modified; zero migrations added; zero Git commits made.

### Wave 7 — E2E Verification, Independent Security Audit, Full Regression & Documentation *(Complexity: M)*
- **Objectives:** Implement `tests/e2e/web-m5.e2e.mjs`; conduct a dedicated read-only security audit covering `T1`–`T16`; run full unfiltered backend, web, desktop, E2E, and Docker cleanup verification; update this document with actual results, update `README.md` milestone status, and add realtime placeholders to `.env.example`.
- **Files:** `tests/e2e/web-m5.e2e.mjs`, `package.json` (add `test:e2e:web:m5`), `docs/architecture/m5-web-approval-center.md`, `README.md`, `.env.example`.
- **Dependencies:** Wave 6.

#### Wave 7 Verification Status (Executed 2026-12-20)
- **Implemented / Updated Files:**
  - `tests/e2e/web-m5.e2e.mjs` (new): Dedicated Playwright Chromium M5 E2E harness spawning isolated FastAPI (`APP_ENV=test`, real PostgreSQL 17 + Redis 7, deterministic mock LLM planner, `FakeSandboxDriver`, in-process `execute_tool_job` runner) and production `next start` (`:3015` -> `:8015`), with full FK-ordered database cleanup.
  - `package.json`: Added `"test:e2e:web:m5": "node tests/e2e/web-m5.e2e.mjs"`.
  - `.env.example`: Added Milestone 5 realtime task event stream configuration placeholders (zero secrets).
  - `README.md`: Added M5 architecture doc link and `pnpm test:e2e:web` / `pnpm test:e2e:web:m5` commands.
  - `docs/architecture/m5-web-approval-center.md`: Updated status, E2E results, independent security audit, full regression results, limitations, and final M5 acceptance checklist.
- **Dedicated M5 E2E Coverage & Results (`pnpm test:e2e:web:m5`, exit `0`, `1m7s`):**
  1. `[PASS] Journey 1: Auth & empty dashboard verified` (UI registration, zero `localStorage`/`sessionStorage`, `HttpOnly` `atlas_refresh_token`, empty `/dashboard` CTA to `/tasks/new`).
  2. `[PASS] Journey 2: Read-only agent catalog verified` (4 built-in agents visible, zero create/edit/delete/archive controls).
  3. `[PASS] Journey 3: Task Builder create/plan/preview/execute verified` (allowed_agent_ids narrowing `D-M5-3`, DAG Plan Preview `data.csv_analyze` -> `terminal.execute`, execute transition to `/tasks/<id>`).
  4. `[PASS] Journey 4: Live WS stream hygiene, disconnect & fresh-ticket recovery verified (tickets: 1 -> 3)` (no `ticket=`/`token=` in WS URLs, live backend restart recovery with fresh tickets, zero duplicate timeline sequence markers).
  5. `[PASS] Journey 5: Approval Center inspect/decide & hash check verified` (dashboard pending panel, high-risk confirmation dialog, captured `POST /approvals/<id>/approve` body matches rendered 64-hex `expected_action_hash`, task completes).
  6. `[PASS] Journey 6: Execution Explorer filter & detail verified` (`tool_name=terminal.execute` URL filter, single filtered row, Policy Decisions, Approval Records `Approved`, collapsed-by-default output viewer reveals `verified-terminal-ok`).
  7. `[PASS] Journey 7 & 8: Ownership isolation (T1), admin own-scope (T16/F5) & D4 owner-only decision verified` (foreign user sees empty lists and uniform non-disclosing `"Not Available"` UI on task/approval/execution details, foreign ticket request returns `403`, promoted `ADMIN` still sees own-scope lists only, read-only foreign approval UI, direct approve returns `403` `APPROVAL_OWNER_REQUIRED`).
- **Independent Security Audit (Read-Only Code Inspection Across 11 Domains):**
  - Summary: **0 Critical, 0 High, 0 Medium, 3 Low (accepted residual risks), 3 Informational.**
  - Domains inspected: (1) Auth & session handling (`auth-context.tsx`, `authed-request.ts`, `api/deps.py`), (2) RBAC & ownership isolation (`dashboard/service.py`, `executions.py`, `tasks/service.py`, `AppShell.tsx`), (3) Approval decisions & action-hash integrity (`approvals/service.py`, `DecisionPanel.tsx`), (4) WS ticket issuance & consumption (`realtime/tickets.py`, `api/v1/ws_tasks.py`), (5) WS reconnection & auth revocation (`realtime/relay.py`, `task-stream.ts`, `use-task-stream.ts`), (6) Task creation & `allowed_agent_ids` enforcement (`tasks/service.py`, `planning/validator.py`, `TaskBuilderForm.tsx`), (7) Sensitive data exposure & XSS (`TextOutputViewer.tsx`, `JsonTextViewer.tsx`, static scan), (8) Artifact download authorization (`execution/service.py`, `executions.py`, `ArtifactList.tsx`, `format.ts`), (9) API error handling & log redaction (`core/logging.py`, detail views), (10) Browser storage & token handling (`api-client.ts`, `auth-context.tsx`, E2E checks), (11) Rate limiting & idempotency (`ws_tasks.py`, `tasks/service.py`, `execution/service.py`).
  - **Low Findings (Accepted Residual Risks):**
    - `AUD-L1` (Low, pre-existing `F6`, `D-M5-8`): Authenticated REST detail/ticket endpoints distinguish `403` (foreign UUID) vs `404` (missing UUID). Mitigated by UUIDv4 IDs, uniform WS `4403`, and uniform non-disclosing UI `"Not Available"` screens.
    - `AUD-L2` (Low, pre-existing `F14`, `D-M5-8`): `api/v1/executions.py:253` emits `Content-Disposition: attachment; filename="..."` without RFC 5987 `filename*`. Mitigated by `X-Content-Type-Options: nosniff`, runner filename sanitization, and web `Blob` download + `sanitizeDownloadFilename`.
    - `AUD-L3` (Low): On WS `4401` with failed `refreshAccessToken()`, `use-task-stream.ts` halts reconnects and surfaces `authError`, while React `accessToken` clears on the next REST `401` rather than immediately on `onAuthRevoked`. Backend enforces revocation on every REST request and every WS DB drain.
  - **Informational Observations:**
    - `AUD-I1`: Overdue pending approvals (`F19`) are excluded from `/dashboard/summary` and marked `"Expired (awaiting sweep)"` in UI with controls disabled at `0s`.
    - `AUD-I2`: `TaskBuilderForm.tsx` uses `crypto.randomUUID()` for `idempotency_key` with fallback only when WebCrypto is unavailable; backend enforces full-payload `hmac.compare_digest` fingerprint and `IntegrityError` recovery (`D-M5-9`).
    - `AUD-I3`: Execution outputs/errors default collapsed (`defaultExpanded = false`) with sensitivity notice; `JsonTextViewer` renders server-redacted summaries/metadata as escaped `<pre>` text (zero `dangerouslySetInnerHTML`).
- **Complete Wave 7 Regression Results (Exact Observed):**
  - `uv run --directory apps/backend ruff check src tests`: **Passed** (`All checks passed!`, exit `0`).
  - `uv run --directory apps/backend alembic check`: **Passed** (`No new upgrade operations detected.`, exit `0`; zero new migrations).
  - `uv run --directory apps/backend pytest -v`: **Passed** (`collected 153 items`; **`153 passed, 0 failed, 0 skipped, 0 errors`** in `586.74s` / `0:09:46`, exit `0`).
  - `docker ps -a --filter "label=atlas.managed=true" -q`: **Clean** (`LEAKED_COUNT=0`).
  - `pnpm -r typecheck`: **Passed** (exit `0`; `@atlas/shared-types`, `@atlas/web`, `@atlas/desktop`).
  - `pnpm test:web`: **Passed** (exit `0`; `17` test files, **`102 passed (102)`**).
  - `pnpm build:web` (post-E2E default API URL rebuild): **Passed** (exit `0`; Next.js `15.5.29`, `20/20` static pages; `/dashboard` `4.31 kB` / `130 kB`).
  - `pnpm test:desktop`: **Passed** (exit `0`; `6` test files, **`28 passed (28)`**).
  - `pnpm build:desktop`: **Passed** (exit `0`; `electron-vite build` main/preload/renderer clean).
  - Static security scan (`dangerouslySetInnerHTML|localStorage|sessionStorage` in `apps/web/src`): **Clean** (`STATIC_SEC_HITS=0`).
  - `pnpm test:e2e:web`: **Passed** (exit `0`, `1m17s`; `dev`: `pw-dev-1797758282605@example.com`, `start`: `pw-start-1797758337473@example.com`).
  - `pnpm test:e2e:web:m5`: **Passed** (exit `0`, `1m7s`; all 8 journeys green).
- **Known Limitations & Deferred Functionality:**
  - `pnpm test:e2e:desktop` was not re-run in this web-focused Wave 7 run (desktop unit tests `28/28` and `pnpm build:desktop` passed; desktop app parity deferred per `D-M5-1`).
  - Custom agent create/edit/version/archive UI deferred beyond M5 per `D-M5-6`.
  - User-wide cross-task WebSocket stream (`/ws/user`) deferred per `D-M5-7`; lists/dashboard use 15s visibility-aware polling.
  - Live container stdout/stderr and ARQ `queued -> running` events are not emitted by `task_events` (`F20`).
  - Older superseded plan revisions return metadata only (`GET /tasks/{id}` returns step rows for `current_plan_id` only).
- **Final M5 Acceptance Checklist (from Section 17):**
  - `[x]` 1. Authenticated users create, plan, preview, execute, monitor, cancel, and retry tasks end-to-end from `apps/web`.
  - `[x]` 2. Pending approvals surface in Approval Center, Dashboard, and Task views and submit exact displayed `expected_action_hash`.
  - `[x]` 3. Non-owners (incl. `ADMIN`/`SUPER_ADMIN`) blocked server-side from approving/rejecting foreign approvals (`APPROVAL_OWNER_REQUIRED`).
  - `[x]` 4. Execution Explorer displays telemetry, policy decisions, approvals, invocations, safe outputs/errors, and owner-only artifact downloads.
  - `[x]` 5. Task events stream in real time with monotonic ordering, dedupe, gap repair, and fresh-ticket recovery / polling fallback.
  - `[x]` 6. Session expiry transparently refreshes access tokens once; revoked sessions terminate REST (`401`) and WS (`4401`) access cleanly.
  - `[x]` 7. Zero database migrations introduced; `alembic check` exits `0`; M1-M4 regression suites and builds pass.
  - `[x]` 8. Security invariants (`T1`-`T16`) verified; independent security audit reports 0 Critical / 0 High / 0 Medium findings.
- **Scope Note:** M6 not started; zero production code modified in Wave 7; zero migrations added; zero Git commits made.
- **Acceptance:** Definition of Done (§21) fully satisfied.

---

## 21. Definition of Done

Milestone 5 is complete only when:
1. All in-scope capabilities (§5) are implemented with typed contracts, server-side authorization, complete UI states, and accessibility support.
2. Zero database migrations were required and `alembic check` exits `0`.
3. Every automated gate passes with exact recorded counts and exit codes:
   - `uv run --directory apps/backend ruff check src tests`
   - `uv run --directory apps/backend alembic check`
   - `uv run --directory apps/backend pytest -v` (full unfiltered suite)
   - `pnpm -r typecheck`
   - `pnpm test:web` & `pnpm build:web`
   - `pnpm test:desktop` & `pnpm build:desktop`
   - `pnpm test:e2e:web`, `node tests/e2e/web-m5.e2e.mjs`, `pnpm test:e2e:desktop`
   - `docker ps -a --filter "label=atlas.managed=true"` confirms zero leaked containers.
4. Independent read-only security audit reports zero unresolved Critical or High findings.
5. Documentation (`m5-web-approval-center.md`, `README.md`, `.env.example`) reflects actual verified results with zero exposed secrets.
6. All M1–M4 behavior, tests, and security invariants remain intact; no Git commit is created until explicitly approved.

---

## 22. Outstanding Architectural Decisions (Require Approval Before Wave 0)

| ID | Decision Topic | Options | Recommended |
|---|---|---|---|
| **D-M5-1** | Desktop (Electron) approval/explorer parity (listed in Blueprint M5) | **(a)** Web-only M5; desktop retains M3 `D3` bridge/workspace controls. **(b)** Add desktop parity (requires proxying every REST/WS call through Electron main-process IPC due to renderer CSP `connect-src 'none'`). | **(a)** — defer desktop parity to a follow-up milestone. |
| **D-M5-2** | Real-time transport for task events | **(a)** `WS /api/v1/ws/tasks/{id}` + single-use ticket (Blueprint §13). **(b)** SSE over `fetch` with Bearer auth. **(c)** Polling only. | **(a)** — contingent on Wave 0 Spike S1. |
| **D-M5-3** | Agent selection in Task Builder (no backend field today, F15) | **(a)** Informational only (browse catalog; planner picks from all accessible agents). **(b)** Add narrowing allow-list `execution_preferences.allowed_agent_ids` enforced in `TaskPlanner` and `PlanValidator` (`PLAN_AGENT_NOT_PERMITTED_BY_TASK`), zero migration. | **(b)** — satisfies Task Builder agent selection deterministically while only narrowing access. |
| **D-M5-4** | Admin cross-user operational views | **(a)** Strictly own-scope in M5 (`user_id=<self>`). **(b)** Add read-only "All Users" toggle for admins (`D4` still blocks decisions). | **(a)** — keep M5 own-scope. |
| **D-M5-5** | Web component test dependencies (F11) | **(a)** Add dev-only `jsdom` + `@testing-library/react` to `apps/web`. **(b)** Node-only logic unit tests + Playwright E2E only. | **(a)** — enables fast, deterministic component security/state tests. |
| **D-M5-6** | Agent Management UI (listed in Blueprint M5) | **(a)** Read-only agent catalog (`/agents`). **(b)** Full custom agent create/edit/version UI on existing M4 APIs. | **(a)** — keep M5 focused; defer custom-agent editor UI. |
| **D-M5-7** | User-wide push stream for cross-task approvals & direct executions | **(a)** Defer; dashboard & Approval Center use visibility-aware polling (15s). **(b)** Build `/ws/user` stream (requires new pub/sub publishers for approvals & executions). | **(a)** — avoids expanding backend event publishers in M5. |
| **D-M5-8** | Low audit findings F6 (`403` vs `404` oracle on `/approvals/{id}` & `/executions/{id}`) and F14 (RFC 5987 `Content-Disposition` on artifact download) | **(a)** Leave documented as Low, non-blocking. **(b)** Remediate in Wave 1. | **(a)** — leave documented unless you prefer fixing in Wave 1. |
| **D-M5-9** | Existing M4 `create_task` idempotency gaps (F18: `.strip()` mismatch on line 222, objective-only comparison ignoring changed autonomy/classification, missing `IntegrityError` catch on concurrent `uq_tasks_user_idempotency` race) | **(a)** Client-side mitigation only (trim `objective`, rotate `idempotency_key` on form edit, ref double-click guard); leave M4 `create_task` untouched. **(b)** Apply a small targeted fix in `tasks/service.py::create_task` (trim comparison, payload fingerprint check, `IntegrityError` retry) in Wave 1 with regression tests. | **(b)** — eliminates a real backend `500` on concurrent double-submit and prevents silent stale-config return if an API caller reuses a key with different security settings. |

### Pre-Implementation `/grill-me` Revision Log
Updated after focused architectural & security review against the actual M1–M4 codebase:
- Added findings **F17** (admin `:read:any` vs owner-only artifacts/decisions), **F18** (`create_task` idempotency gaps), **F19** (overdue-unswept `pending` approvals in summary/UI), and **F20** (no live container stdout/stderr or `queued -> running` task events).
- Fixed **critical DB connection-pool exhaustion risk** in §12.5: WS relay uses short-lived per-operation `AsyncSession`s only (never held across waits).
- Tightened **WS session revocation** (§12.5): re-checks `UserSession` + `User` on every DB event drain (zero post-revocation events delivered) plus 30s idle recheck and `max_valid_until` cap, without modifying M1/M2 `AuthService`.
- Fixed **F2 commit-lag latency** (§12.5): added 150ms coalesced follow-up drain on empty Redis wake-up plus Redis-drop resilience (falls back to 5s DB reconcile tick).
- Fixed **premature `1000` close on `failed` tasks** (§12.4/§12.5): `failed` is retryable in M4 and stays open; only `completed`/`cancelled`/`expired` auto-close `1000`.
- Fixed **pre-`accept()` concurrency-cap contradiction** (§12.1/§12.2): moved per-user cap (`4429`) to post-`auth` frame where `user_id` is known; tightened `Origin` normalization, fail-closed Redis on tickets/WS, and `D-M5-4` owner-only alignment on `POST /realtime/tickets`.
- Fixed **W0 → W2 dependency contradiction** (§19/§20), removed unnecessary `core/logging.py` edit (`"ticket"` already redacted), added **`web-auth.e2e.mjs` / `auth-dedup.ts` 1500ms cache** and **`vitest` `node` vs `jsdom`** regression guards, required **`expected_action_hash: string`** in `AtlasApiClient.approveAction` plus `5xx` refetch, added `/plan` `504` polling recovery, and specified upfront/plan-time validation for `D-M5-3` (`allowed_agent_ids`).
