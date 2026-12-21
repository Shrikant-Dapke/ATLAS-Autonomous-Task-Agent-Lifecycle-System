# ATLAS — Product Experience Blueprint

> **Vision:** Transform ATLAS from a fragmented M1–M5 administrative UI into a cohesive, futuristic, desktop-first **Autonomous Mission Control Environment** — where expressing a goal, understanding ATLAS's reasoning and DAG plan, governing risk through high-trust approvals, monitoring live multi-agent execution, and bridging local + cloud capabilities feel effortless, transparent, and intelligent.
> **Companion Audit:** `docs/ATLAS_PRODUCT_EXPERIENCE_AUDIT.md`
> **Technical Architecture Reference:** `docs/ATLAS_TECHNICAL_BLUEPRINT.md`
> **Status:** Wave 0 approved baseline specification. Track A (Waves 0–7) is scoped strictly to M1–M5 backend APIs + hardened Desktop IPC allowlist. Track B (n8n-inspired Workflow Studio) is explicitly blueprinted and **deferred**; M6 scope is untouched.

---

## 1. Core Experience Principles & Approved Governance Decisions

### 1.1 Product Experience Principles
1. **Goal-First Entry, Always:** Expressing an objective is 1 click or keystroke away from anywhere — directly on the Command Center hero, via the global Command Bar (`Ctrl/Cmd+K`), or from an Agent card.
2. **Make Intelligence Legible:** Surface what ATLAS already computes — `ExtractedIntent` (goal summary, category, complexity, recommended agent, capabilities), true topological DAG structure (parallel vs. sequential branches), plain-English policy decision rationale, and human-readable event narratives.
3. **In-Context Governance:** Approvals, retry/replan decisions, and local workspace bindings happen where the user is already working (inline inside Mission Detail + rapid split-pane triage in Approval Center) — never weakening SHA-256 `expected_action_hash`, owner-only decisions, or T12/T13 output escaping.
4. **Unified Hybrid Operating Surface:** Web and Electron Desktop share one visual identity, one mental model, and mutual awareness of local devices, authorized workspaces, and cloud execution.
5. **Precision Over Noise:** Eliminate decorative boxes, redundant nav bars, zero-count status walls, and raw UUID grids. Every surface earns its pixels through clarity, contrast, and calm telemetry.

### 1.2 Approved Decisions (Locked for Track A)
1. **Post-Auth Redirects — APPROVED:** Redirect `/login` and `/register` to `/dashboard` by default (respecting `?next=`) and modernize `/`. Update E2E expectations in `tests/e2e/web-auth.e2e.mjs` and `tests/e2e/web-m5.e2e.mjs` while keeping all auth, cookie, CSRF, StrictMode, and RBAC security assertions intact.
2. **Agent Management — APPROVED:** Implement full RBAC-gated Agent Studio on `/agents` using existing backend endpoints (`POST /agents`, `POST /agents/dynamic`, `PATCH /agents/{id}`, `POST /agents/{id}/versions`, `POST /agents/{id}/validate`). Users lacking `agents:manage:own` remain strictly read-only.
3. **Desktop IPC Allowlist — CONDITIONALLY APPROVED:** Expand `apps/desktop/src/main/window-security.ts` using strict `method + regex path` matching strictly for the audited minimal endpoints in Section 6, preserve all 6 Electron security invariants, and add regression tests in `apps/desktop/tests/window-security.test.ts`.
4. **Repository Documentation & Boundaries — APPROVED:** Persist Audit & Blueprint in `docs/`. Keep Track B (Workflow Studio) deferred. Do **not** modify M6 scope. Do **not** perform Git commits, pushes, or history mutations without explicit approval.

---

## 2. Visual Direction — "Obsidian Telemetry" Design System

### 2.1 Aesthetic Philosophy
- **Mood:** Precision aerospace / autonomous mission control — calm, deeply dark, ultra-legible, high-trust. Not a neon sci-fi gimmick and not a generic SaaS CRUD template.
- **Disciplined Restraint:** Zero random gradients or glowing blur blobs. Subtle directional hairline borders, calibrated luminance steps across 4 surface layers, and surgical accent color reserved strictly for live state, intelligence markers, risk severity, and active focus.

### 2.2 Color & Surface Token Architecture (`apps/web/src/app/globals.css` + `apps/desktop/src/renderer/src/styles.css`)

| Token | Signature Dark (Default) | Calibrated Light (Opt-in via Preferences) | Usage |
|---|---|---|---|
| `--atlas-bg-canvas` | `#070A10` (Deep Obsidian) | `#F6F8FB` | App backdrop |
| `--atlas-bg-rail` | `#0B0F17` | `#FFFFFF` | Navigation rail & sidebars |
| `--atlas-bg-surface` | `#101622` | `#FFFFFF` | Primary workspace panels |
| `--atlas-bg-elevated` | `#161E2E` | `#F1F5F9` | Popovers, dialogs, hover rows |
| `--atlas-border-subtle` | `rgba(148, 163, 184, 0.12)` | `rgba(15, 23, 42, 0.08)` | Hairline dividers |
| `--atlas-border-strong` | `rgba(148, 163, 184, 0.24)` | `rgba(15, 23, 42, 0.16)` | Interactive controls & active panels |
| `--atlas-text-primary` | `#F1F5F9` | `#0F172A` | Primary headings & content |
| `--atlas-text-secondary` | `#94A3B8` | `#475569` | Descriptions & metadata (WCAG AA >= 5.5:1) |
| `--atlas-text-muted` | `#7C8EA6` | `#64748B` | Captions & timestamps (WCAG AA >= 4.5:1) |
| `--atlas-accent-primary` | `#22D3EE` (Telemetry Cyan) | `#0891B2` | Primary CTAs, active step pulse, focus rings |
| `--atlas-accent-ai` | `#818CF8` (Reasoning Indigo) | `#4F46E5` | Intent extraction, planning & agent identity |
| `--atlas-status-ok` | `#34D399` (Emerald) | `#059669` | Completed, Live WebSocket, Healthy |
| `--atlas-status-warn` | `#FBBF24` (Amber) | `#D97706` | Awaiting Approval, Medium Risk, Reconnecting |
| `--atlas-status-high` | `#FB923C` (Signal Orange) | `#EA580C` | High Risk actions |
| `--atlas-status-danger` | `#F87171` (Coral Red) | `#DC2626` | Failed, Critical Risk, Denied, Destructive |

### 2.3 Typography, Spacing & Functional Motion
- **UI Sans:** `Inter` (loaded via `next/font/google` in Web with crisp system fallback for offline/Desktop) — `13px–14px` body, `22px–26px` display titles with `-0.02em` tight tracking.
- **Technical Monospace:** `JetBrains Mono` (`font-variant-numeric: tabular-nums`) — strictly for tool names (`terminal.execute`), SHA-256 hash chips, execution durations, step keys, sequence numbers, and payload viewers.
- **Theme Engine:** Signature Obsidian Dark default, with calibrated Light/System themes applied via `<html data-theme="...">` synced from `UserPreferences.theme` without `localStorage` token leaks.
- **Spacing Rhythm:** 4px base unit; 24px workspace gutters; disciplined density.
- **Functional Motion:** 2s subtle opacity pulse *only* on live WebSocket `Live` dot and currently executing DAG node/stage; 150ms `cubic-bezier(0.16, 1, 0.3, 1)` transitions for drawers, tabs, and selection; full `@media (prefers-reduced-motion: reduce)` disable rule.

---

## 3. Unified Information Architecture & Navigation

```mermaid
flowchart LR
    subgraph Shell["ATLAS Adaptive Workspace Shell"]
        direction TB
        Rail["Left Rail (Collapsible 240px / 68px)"]
        TopBar["Top Command Bar (56px)"]
        Canvas["Fluid Workspace Canvas"]
    end

    Rail --> Ops["OPERATIONS\n• Command Center (/dashboard)\n• Missions (/tasks)\n• Approvals (/approvals) [Live Badge]\n• Executions (/executions)"]
    Rail --> Cap["CAPABILITIES\n• Agent Studio (/agents)\n• Tools & Devices (/capabilities)"]
    Rail --> Acct["ACCOUNT FOOTER\n• User Popover → Profile, Settings, Sessions, Admin, Sign Out"]

    TopBar --> Crumbs["Breadcrumb & Mission Context"]
    TopBar --> CmdK["Quick Command / Goal Launcher (Ctrl+K)"]
    TopBar --> Health["System & Bridge Health Pill"]
    TopBar --> PrimaryCTA["+ New Mission"]
```

### Web Route Map & Compatibility Matrix
| Route | Role in New Experience | Backward-Compatibility Guarantee |
|---|---|---|
| `/` | **Authenticated:** Futuristic ATLAS entry & workspace overview with quick command jump. **Unauthenticated:** Crisp ATLAS welcome/auth portal with live backend health status. | Preserves `ATLAS (ok)`, `READY`, and `Refresh Status` liveness/readiness indicators cleanly. |
| `/dashboard` | **Command Center:** Hero Goal Composer + Urgent Attention Strip + 4 Telemetry KPIs + Proportional Lifecycle Bar + Active Missions + Pending Approvals + Recent Executions. | Preserves RBAC gates, F5 own-scope queries, T12 zero-sensitive-payload rules, and visibility-aware polling. |
| `/tasks` | **Missions Hub:** Status filter pills, inline mission search, progress rows, quick goal launcher. | Preserves pagination, status filter, F5 own-scope. |
| `/tasks/new` | **Mission Composer Studio:** Goal-first prompt, starter templates, visual Autonomy cards seeded from `UserPreferences`, progressive disclosure for advanced constraints & agent allow-list, 3-step flow header. | Preserves `?objective=`/`?autonomy=`/`?agent=` prefills, idempotency-key rotation, and form accessibility labels. |
| `/tasks/[taskId]` | **Live Mission Control:** Lifecycle Stepper + Intelligence Brief (`task.intent_json`) + Inline Approval Gate + True Layered SVG **Mission DAG** + Step Inspector + Human-Readable Narrative Timeline + Failure Recovery Card + Plan Revision History (`graph_json`). | Preserves WebSocket ticket hygiene, sequence deduplication, `TaskControls`, and revision switcher. |
| `/approvals` | **Approval Center (Split-Pane Triage):** Left queue sorted by soonest expiry + right instant inspector & `DecisionPanel`, plus History tab with status filters. | Deep link `/approvals/[approvalId]` stays 100% functional. |
| `/executions` & `/executions/[executionId]` | **Execution Explorer & Inspector:** Streamlined filter bar, executive telemetry header, prominent Artifacts & safe click-to-reveal Output, plain-English Policy Decisions, collapsible `"Technical Identifiers"` UUID drawer. | Preserves URL query filters, `TextOutputViewer` T12/T13 click-to-reveal & XSS escaping, and authenticated artifact downloads. |
| `/agents` | **Agent Studio & Fleet:** Search/filter tabs (`All`, `Built-in`, `Custom`, `Dynamic`), full Inspector Drawer (instructions, policies, tools with risk tags, versions), `"Delegate with Agent"`, plus RBAC-gated (`agents:manage:own`) Create/Edit/Version/Live-Validate (`POST /agents/{id}/validate`). | Users lacking `agents:manage:own` remain strictly read-only. |
| `/capabilities` *(New)* | **Tools, Devices & Local Workspaces:** All 10 canonical tools (risk class, target, timeout, admin enable/disable toggle gated on `tools:manage`) + enrolled Desktop Devices (online/offline, fingerprint, revoke) + authorized Workspaces (access mode, path, revoke). | Uses 100% existing M3 endpoints (`GET /tools`, `PATCH /tools/{name}/{version}`, `GET /devices`, `POST /devices/{id}/revoke`, `GET /workspaces`, `DELETE /workspaces/{id}`). |
| `/profile`, `/settings`, `/sessions`, `/admin` | **Polished Account & Governance Suite:** Unified Obsidian Telemetry tokens, live `ThemeProvider` synced to `UserPreferences.theme`, clear defaults explanation, WCAG AA contrast & focus rings, accessed via User Popover instead of top-nav clutter. | Preserves all M2 auth, OAuth, session revocation, account lifecycle, and RBAC admin workflows. |

---

## 4. Core Architecture Distinction — Mission DAG vs. n8n-Inspired Workflow Studio

> [!IMPORTANT]
> **Mission DAG** and **Workflow Studio** are distinct product surfaces backed by distinct execution models. Track A upgrades the **Mission DAG** using existing M4/M5 APIs. **Workflow Studio** is blueprinted below for **Track B (Deferred)** — zero fake/mocked Workflow Studio canvas will be shipped before its real backend exists, and M6 scope is untouched.

### 4.1 Side-by-Side Comparison

| Dimension | **Mission DAG** (AI-Planned Execution Graph) | **Workflow Studio** (n8n-Inspired Visual Builder) |
|---|---|---|
| **Primary Purpose** | Inspect, govern, and monitor a **one-off execution plan generated by ATLAS** from a natural-language objective. | Author, version, validate, and repeatedly run **deterministic, user-designed multi-step automations**. |
| **Authoring Model** | AI-generated via `POST /tasks/{id}/plan` (modified only via Replan or constraints). | User-authored on an interactive node-and-wire canvas (drag, connect, configure, branch, version). |
| **Graph Semantics** | Strictly acyclic tool-step dependencies (`TaskPlan` + `TaskStep` + `dependencies[]`). | Typed nodes (`Trigger`, `Agent`, `Tool`, `Condition`, `Approval Gate`, `Output`), typed output ports (`main`, `true`/`false`, `approved`/`rejected`, `on_error`), and upstream-to-downstream data mapping. |
| **Backend Status Today** | **Implemented (M4/M5)** — ready for layered SVG DAG + Intent Brief + Inline Approval upgrade in Track A Wave 3. | **Not yet implemented in backend** — zero tables, zero endpoints, zero permissions today. |
| **Delivery Track** | **Track A (Immediate — Wave 3)** using live M4/M5 APIs. | **Track B (Blueprinted & Deferred — Post-Track A)**. |

### 4.2 Why `TaskPlan` / `TaskStep` Cannot Serve as Workflow Studio Backend
Inspection of `apps/backend/alembic/versions/` (`0001`–`0004`), `apps/backend/src/atlas/tasks/models.py`, `apps/backend/src/atlas/planning/validator.py`, `apps/backend/src/atlas/tasks/enums.py`, and `apps/backend/src/atlas/rbac/permissions.py` confirms six concrete gaps:
1. **No Workflow Persistence:** Zero `workflows`, `workflow_versions`, `workflow_runs`, `workflow_node_runs`, or `workflow_run_events` tables exist.
2. **No Workflow API or RBAC:** Zero `/api/v1/workflows` routes and zero `workflows:*` permission codes exist.
3. **Single Step Archetype in `TaskStep`:** Every `TaskStep` requires *both* an `agent_version_id` and a single `tool_name` with static `arguments_json` validated at plan time — it cannot represent standalone Tool Nodes, multi-step Agent Nodes, Condition Nodes, or explicit Approval Gate Nodes.
4. **No Conditional Branching or Branch Skipping:** While `TaskStepStatus.SKIPPED` exists in `apps/backend/src/atlas/tasks/enums.py:39`, `TaskOrchestratorService.advance_task` has no edge-predicate evaluator and no logic to mark untaken conditional branches as `skipped`.
5. **Implicit Approvals Only:** Approvals today are only created when M3 `AutonomyPolicyEngine` classifies a tool execution as `REQUIRE_APPROVAL`; there is no first-class `governance.approval` node for explicit user-placed review checkpoints.
6. **No Inter-Node Data Mapping:** `TaskStep` inputs are static encrypted JSON snapshots rather than runtime-resolved bindings mapping upstream node outputs into downstream tool arguments.

### 4.3 Target Workflow Studio UX Architecture (Track B — Deferred)

```mermaid
flowchart LR
    subgraph Studio["ATLAS Workflow Studio (n8n-Inspired Obsidian Canvas)"]
        Palette["Left Node Palette\n• Triggers\n• Agents (from Registry)\n• Tools (10 Canonical)\n• Logic (IF / Switch)\n• Governance (Approval Gate)\n• Output / Deliverable"]
        Canvas["Interactive Node Canvas\n• Pan / Zoom / Snap Grid / Minimap\n• Typed Ports (main / true / false / approved / rejected / on_error)\n• Bezier Edges + Live Execution Overlay"]
        Inspector["Right Configuration Inspector\n• Schema-Driven Node Parameters\n• Upstream Output Mapper\n• Execution Target & Risk Preview\n• Node Output / Error Viewer"]
    end

    Toolbar["Studio Top Bar\n• Workflow Name & Immutable Version (v1, v2...)\n• Dry-Run Validate | Save Version | Run Workflow\n• Editor Mode ⇄ Live Execution Overlay Mode"]

    Toolbar --> Studio
    Palette --> Canvas
    Canvas --> Inspector
```

#### Node Taxonomy & Port Contracts
| Node Category | Node Types | Ports | Governance / Policy Behavior |
|---|---|---|---|
| **Trigger** | `trigger.manual` (initial; webhook/schedule extensible later) | Out: `main` | Accepts typed runtime input payload validated against workflow `input_schema`. |
| **Agent Node** | `agent.execute` (pinned to immutable `agent_version_id`) | In: `main` · Out: `main`, `on_error` | Respects agent's `allowed_tools`, `execution_limits`, and `model_policy`. |
| **Tool Node** | `tool.invoke` (pinned to `tool_name` + `tool_version`) | In: `main` · Out: `main`, `on_error` | Dispatched via M3 `ExecutionRuntimeService` + `AutonomyPolicyEngine` (inherits tool risk class & sandbox/local isolation). |
| **Conditional Branch** | `logic.if`, `logic.switch` | In: `main` · Out: `true`/`false` (or named cases + `default`) | Deterministic AST-restricted safe expression evaluator (**zero `eval`/`exec`**; allowlisted JSONPath + typed comparisons); untaken paths marked `skipped`. |
| **Approval Gate Node** | `governance.approval` | In: `main` · Out: `approved`, `rejected` | Creates a real M3 `Approval` record bound to a SHA-256 hash of the approval summary + upstream context; pauses run at `awaiting_approval`; routes to `approved`/`rejected`. **Invariant:** Cannot downgrade or bypass M3 policy `DENY`/high-risk gates on downstream nodes. |
| **Output / Deliverable** | `output.result` | In: `main` | Collects verified node outputs and artifact references into the final run result. |

### 4.4 Required Backend Contracts (Track B — Deferred Specification)
Aligned with `docs/ATLAS_TECHNICAL_BLUEPRINT.md` Sections 12–13 without modifying M6 scope:

1. **Persistence Model (Future Alembic Migration):**
   - `workflows`: `id`, `owner_id`, `slug`, `name`, `description`, `status` (`draft | active | archived`), `latest_version_id`, `created_at`, `updated_at` (with composite unique `(id, owner_id)` mirroring M4's ownership-safe FK pattern).
   - `workflow_versions`: `id`, `workflow_id`, `owner_id`, `version` (immutable integer), `definition_json` (canonical nodes, typed edges, input schema, policy defaults), `ui_layout_json` (non-semantic x/y positions & viewport so layout moves never change execution hash), `definition_hash` (SHA-256 of canonical `definition_json`), `is_active`, `created_at`.
   - `workflow_runs`: `id`, `workflow_id`, `workflow_version_id`, `user_id`, `status` (`created | running | awaiting_approval | completed | failed | cancelled`), `autonomy_level`, `data_classification`, `input_redacted_json`, `input_ciphertext`, `result_json`, `error_json`, `started_at`, `finished_at`, `created_at`.
   - `workflow_node_runs`: `id`, `run_id`, `user_id`, `node_key`, `node_type`, `status` (`pending | ready | awaiting_approval | running | completed | failed | skipped | cancelled`), `branch_taken`, `execution_id` (FK → `executions.id`), `approval_id` (FK → `approvals.id`), `input_hash`, `input_redacted_json`, `output_json`, `error_json`, `started_at`, `finished_at`.
   - `workflow_run_events`: monotonically sequenced event log mirroring `task_events` for Redis pub/sub streaming & gap-free replay.

2. **REST & WebSocket API Contracts:**
   - `GET /api/v1/workflows`, `POST /api/v1/workflows` (create workflow + v1)
   - `GET /api/v1/workflows/{id}`, `PATCH /api/v1/workflows/{id}`, `DELETE /api/v1/workflows/{id}`
   - `POST /api/v1/workflows/{id}/versions` (publish immutable new version)
   - `POST /api/v1/workflows/{id}/validate` (deterministic dry-run returning structured node/edge issues & `definition_hash`)
   - `POST /api/v1/workflows/{id}/run` (start run pinned to exact `workflow_version_id` with idempotency key)
   - `GET /api/v1/workflows/runs/{run_id}`, `POST /api/v1/workflows/runs/{run_id}/cancel`, `GET /api/v1/workflows/runs/{run_id}/events`
   - `WS /api/v1/ws/workflows/runs/{run_id}` (reusing M5 ticket-in-first-frame auth & sequence replay)

3. **RBAC Permissions (Additive):** `workflows:read:own`, `workflows:manage:own`, `workflows:execute:own` (`USER`), `workflows:read:any` (`ADMIN`).

4. **Validation & Execution Guarantees:**
   - Kahn's topological acyclicity check (cycles rejected deterministically).
   - Referenced `agent_version_id` and `tool_name@version` verified against `AgentRegistryService`, `ToolRegistry`, enabled status, and caller RBAC permissions.
   - `local_private` data classification enforces `local_desktop` execution targets across all reachable nodes.
   - Data-mapping expressions parsed by an AST-restricted safe resolver (max depth, max output size, zero code execution), validated against Draft 2020-12 JSON Schema, redacted for display, and encrypted at rest before dispatch.
   - Reuses existing ARQ workers, `ExecutionRuntimeService`, `ApprovalService`, `AutonomyPolicyEngine`, and `BridgeConnectionManager`.

---

## 5. Transformation of All 9 Core User Journeys

| # | User Journey | Before | After (Track A) |
|---|---|---|---|
| **1** | **First-Time Onboarding** | Register/login → `/profile` raw RBAC list; `/` looks like M2 auth debug screen. | Clean `/login` & `/register` → `/dashboard` Command Center with dismissible **Mission Readiness Checklist** (email verification, autonomy default, optional Desktop Bridge pairing, 3 one-click starter goals). |
| **2** | **Goal Creation** | 11-field raw form ignoring `UserPreferences`. | Natural-language **Goal Hero Composer** + `Ctrl/Cmd+K` quick launcher + progressive-disclosure `/tasks/new` pre-seeded from `UserPreferences`, 3 visual Autonomy cards, and collapsible Constraints & Agent Allow-List. |
| **3** | **Plan Review & Mission DAG** | `intent_json` hidden; fake sequential `→` arrows; superseded revision shows `[]` steps. | **Intelligence Brief Card** (`task.intent_json`) + **True Layered Topological SVG DAG** (parallel lanes & real edges) synced with `StepList` + historical steps from `plan.graph_json` + auto-run vs. approval-gated preview. |
| **4** | **Approvals** | Forced page hop off `/tasks/[id]`; raw reason codes at bottom. | **Inline Approval Gate** inside paused `/tasks/[id]` + **Split-Pane Triage** on `/approvals` + plain-English policy rationale (`policy-reasons.ts`) + live sidebar count badge (preserving exact 64-hex `expected_action_hash` & owner-only / `SUPER_ADMIN` rules). |
| **5** | **Live Monitoring** | Static stacked cards; raw `step.dispatched` event codes + collapsed JSON. | Live **Mission Lifecycle Stepper** + pulsing active DAG node + **Human-Readable Narrative Timeline** (preserving `#sequence` & expandable raw JSON) driven by existing WebSocket ticket stream. |
| **6** | **History & Results** | 15 raw UUID boxes before output; artifacts buried at bottom. | Completion banner with linked downloadable artifacts on `/tasks/[id]`; `/executions/[id]` leads with concise telemetry, Artifacts, and safe click-to-reveal Output (`TextOutputViewer` T12/T13), tucking raw UUIDs in a collapsible `"Technical Identifiers"` drawer. |
| **7** | **Agent Studio** | Read-only catalog saying *"deferred beyond M5"*. | Search/filter tabs (`All / Built-in / Custom / Dynamic`), full Inspector Drawer (instructions, policies, tool risk tags, versions, `"Delegate with Agent"`), and RBAC-gated (`agents:manage:own`) Create/Edit/Version/Live-Validate drawer. |
| **8** | **Failure Recovery** | Collapsed raw error JSON + unexplained Retry/Replan buttons. | **Failure Diagnosis & Recovery Card** naming failing step and error summary, visual retry/replan budgets, and clear comparison between *Retry Failed Steps* vs. *Retry with Replan*. |
| **9** | **System Health & Hybrid Status** | `/health` & `/ready` stranded on legacy `/` & Desktop; Web blind to local devices. | Always-on **System & Bridge Health Pill** popover (`/health` + `/ready` + online Desktop devices), new `/capabilities` hub (10 Tools + Devices + Workspaces), and unified 4-workspace Electron Desktop app. |

---

## 6. Desktop & Web Unification + Approved Desktop IPC Security Matrix

### 6.1 Electron Desktop Architecture (4 Unified Hybrid Workspaces)

```mermaid
flowchart LR
    subgraph Desktop["ATLAS Desktop (Electron 35 — All 6 Security Invariants Preserved)"]
        Nav["Left Compact Rail\n• Missions\n• Approvals [Badge]\n• Local Bridge & Workspaces\n• Health & Session"]
        Main["Main Workspace Canvas\n(Obsidian Telemetry Tokens)"]
        IPC["Preload IPC Proxy\n(Strict Method + Regex Path Allowlist\nconnect-src 'none' · Zero Cookies)"]
        WS["Main Process Outbound Ed25519 WS Bridge\n(/bridge/ticket internal only)"]
    end

    Nav --> Main
    Main --> IPC
    IPC -->|"Bearer Token Only"| Backend["ATLAS FastAPI Backend"]
    WS -->|"WSS /api/v1/ws/bridge"| Backend
```

- Preserves every existing selector/behavior required by `tests/e2e/desktop-packaged.e2e.mjs` (`ATLAS 0.1.0 (ok)`, `READY`, `Local Execution Bridge`, `data-testid="bridge-status-state"`, `Rotate Token`, `Sign Out`).
- Uses visibility-aware IPC polling (no renderer WebSockets) and handles `POST /tasks/{id}/plan` exceeding `API_REQUEST_TIMEOUT_MS` (`10_000 ms`) gracefully by polling `GET /tasks/{id}`.

### 6.2 Approved Desktop IPC Method + Regex Path Allowlist (`apps/desktop/src/main/window-security.ts`)
Retaining all existing `/health`, `/ready`, `/auth/me`, `/auth/logout-all`, `/auth/change-password`, `/auth/desktop/*`, `/auth/sessions*`, `/auth/oauth/identities*`, `/tools*`, `/executions*`, `/approvals*`, `/devices*`, `/workspaces*` routes, the expansion adds **strictly** the following verified method-bound routes:

| Endpoint Pattern (Exact Regex) | Allowed Methods | Backend Permission & Ownership Check | Risk & Justification |
|---|---|---|---|
| `^/dashboard/summary$` | `GET` | `tasks:read:own`; strictly own-scope `user_id == auth.user.id` even for admins | **Very Low** — compact summary for Desktop Command view. |
| `^/users/me$` | `GET` | `profile:read:own`; own user only | **Very Low** — supplies `permissions[]` for RBAC UI gating. |
| `^/users/me/preferences$` | `GET` | `settings:read:own`; own user only | **Very Low** — read-only sync for `theme`, `default_autonomy_level`, `default_execution_location`. |
| `^/tasks$` | `GET`, `POST` | `tasks:read:own` / `tasks:create`; Desktop always passes own `user_id` (F5) | **Low** — core Desktop mission creation & listing. |
| `^/tasks/[0-9a-fA-F-]{36}$` | `GET` | `tasks:read:own` with owner check | **Low** — inspect mission detail, plan, and steps. |
| `^/tasks/[0-9a-fA-F-]{36}/(plan\|execute\|cancel\|retry)$` | `POST` | `tasks:update:own` (+ `tools:execute` for execute/retry) / `tasks:cancel:own`; owner check | **Low-Medium** — guarded by backend RBAC, autonomy policy, and SHA-256 approvals. |
| `^/tasks/[0-9a-fA-F-]{36}/events$` | `GET` | `tasks:read:own` with owner check | **Low** — narrative timeline for Desktop task monitoring. |
| `^/agents$` and `^/agents/[0-9a-fA-F-]{36}$` | `GET` | `agents:read`; built-in + own agents only | **Very Low** — read-only agent resolution & task allow-list selection. |

### 6.3 Explicitly Blocked Paths (Enforced & Regression-Tested)
- `/bridge/ticket` (main-process internal only)
- `/realtime/tickets` (no renderer WebSockets under `connect-src 'none'`)
- `/admin`, `/admin/*` (zero admin surface in Desktop)
- `/auth/login`, `/auth/refresh`, `/auth/register`, `/auth/logout` (web cookie routes)
- `/users/me/deactivate`, `/users/me/delete`, `/users/me/security-events`, `/users/me/sessions*`, `PATCH /users/me`
- `POST/PATCH/DELETE /agents*`, `PATCH /tools/*`, `PATCH /tasks/{id}` (unneeded mutation surfaces)
- Non-allowlisted methods on newly added read-only routes (e.g., `POST /dashboard/summary`, `PATCH /users/me/preferences`, `DELETE /tasks/{uuid}`, `POST /agents`)

---

## 7. Current vs. Proposed Experience Comparison

| Dimension | Current Implementation | Proposed ATLAS Experience (Track A) |
|---|---|---|
| **First Screen After Login** | `/profile` (raw RBAC permissions) or legacy M2 `/` (`Active & Recent Sessions`) | **Command Center (`/dashboard`)** with Hero Goal Composer & Mission Readiness Checklist |
| **Navigation** | 10 flat wrapped horizontal links + 5 duplicate dashboard buttons | **Collapsible Left Rail** (Operations / Capabilities / Account Popover) + **Top Command Bar** (`Ctrl+K`, Health Pill, Approval Badge, `+ New Mission`) |
| **Goal Creation** | 11-field admin form ignoring `UserPreferences` | **Goal-First Hero + Progressive Mission Studio** pre-seeded from `UserPreferences` |
| **Intelligence Visibility** | `intent_json` unused; fake linear `→` arrows; raw event codes | **Intent Brief Card** + **True Layered SVG Mission DAG** + **Narrative Event Timeline** + Historical Plan View |
| **Approvals** | Separate route only (`/approvals/[id]`); raw reason codes at bottom | **Inline Approval Gate on Task Detail** + **Split-Pane Triage** + plain-English policy rationale |
| **Agents** | Read-only catalog saying *"deferred beyond M5"* | **Full RBAC-Gated Agent Studio** (Inspect, Create, Edit, Version, Live Validate) |
| **Tools & Local Bridge (Web)** | Hidden inside `/tasks/new` dropdowns only | Dedicated **Tools, Devices & Workspaces (`/capabilities`)** + Top-Bar Health/Bridge Pill |
| **Electron Desktop App** | Single `max-w-2xl` M3 bridge utility; zero tasks/approvals/agents | **Unified 4-Workspace Hybrid Desktop App** matching Web tokens & keeping all 6 security invariants |
| **Visual System & Theme** | 1-line `globals.css`, OS font, hardcoded `slate-950`, broken `theme` setting | **Obsidian Telemetry System** (`Inter` + `JetBrains Mono`, WCAG AA contrast, real dark/light `ThemeProvider`) |
| **Failure Recovery** | Collapsed raw JSON error + unexplained Retry/Replan buttons | **Guided Failure Diagnosis Card** naming failing step/cause, budgets & Retry vs. Replan comparison |
| **Workflow Automation** | Non-existent (conflated if unaddressed) | Explicitly separated: **Mission DAG** (Track A) vs. **n8n-inspired Workflow Studio** (Track B Deferred) |

---

## 8. Prioritized Implementation Roadmap

### Track A — Product Experience Transformation (M5-Safe, Zero M6 Scope Creep)

- **Wave 0 — Persist Approved Repository Documentation *(Complete in this step)*:**
  Write `docs/ATLAS_PRODUCT_EXPERIENCE_AUDIT.md` and `docs/ATLAS_PRODUCT_EXPERIENCE_BLUEPRINT.md`.
- **Wave 1 — Obsidian Telemetry Design System, Theme Engine & Adaptive Shell:**
  - `[MODIFY]` `apps/web/src/app/globals.css`, `apps/web/src/app/layout.tsx`, `apps/web/src/components/AppShell.tsx`, `apps/web/src/components/ui/*` (focus-trapped `ConfirmDialog`, variant `LoadingState` skeletons, refined badges/viewers).
  - `[NEW]` `apps/web/src/lib/theme-context.tsx`, `apps/web/src/components/shell/CommandPalette.tsx`, `SystemStatusPill.tsx`, `ToastProvider.tsx`.
- **Wave 2 — Modernized Entry, Post-Auth Redirects & Goal-First Command Center:**
  - `[MODIFY]` `apps/web/src/app/page.tsx`, `login/page.tsx`, `register/page.tsx`, `forgot-password/page.tsx`, `reset-password/page.tsx`, `verify-email/page.tsx`, `dashboard/page.tsx`, `components/dashboard/*`.
  - `[NEW]` `apps/web/src/components/dashboard/GoalHeroComposer.tsx`, `OnboardingChecklist.tsx`.
- **Wave 3 — Mission Studio, Topological Mission DAG & Live Mission Control:**
  - `[MODIFY]` `apps/web/src/components/tasks/TaskBuilderForm.tsx`, `TaskDetailView.tsx`, `PlanPreview.tsx`, `StepDependencyView.tsx`, `StepList.tsx`, `TaskTimeline.tsx`, `apps/web/src/app/tasks/page.tsx`, `tasks/new/page.tsx`.
  - `[NEW]` `apps/web/src/components/tasks/MissionLifecycleStepper.tsx`, `IntentBriefCard.tsx`, `FailureRecoveryCard.tsx`, `InlineApprovalGate.tsx`.
- **Wave 4 — High-Trust Approval Triage & Streamlined Execution Explorer:**
  - `[NEW]` `apps/web/src/components/approvals/policy-reasons.ts`.
  - `[MODIFY]` `apps/web/src/app/approvals/page.tsx`, `components/approvals/*`, `components/executions/*`.
- **Wave 5 — Full RBAC-Gated Agent Studio, Capabilities Hub & Account Polish:**
  - `[MODIFY]` `packages/shared-types/src/index.ts`, `apps/web/src/lib/api-client.ts`, `apps/web/src/app/agents/page.tsx`, `profile/page.tsx`, `settings/page.tsx`, `sessions/page.tsx`, `admin/page.tsx`.
  - `[NEW]` `apps/web/src/components/agents/AgentInspectorDrawer.tsx`, `AgentEditorDrawer.tsx`, `apps/web/src/app/capabilities/page.tsx`, `apps/web/src/components/capabilities/*`.
- **Wave 6 — Hardened Electron Desktop Hybrid Transformation:**
  - `[MODIFY]` `apps/desktop/src/main/window-security.ts` (strict `method + regex path` allowlist per Section 6.2), `apps/desktop/tests/window-security.test.ts`, `apps/desktop/src/renderer/src/styles.css`, `apps/desktop/src/renderer/src/App.tsx`.
  - `[NEW]` `apps/desktop/src/renderer/src/lib/desktop-api.ts`, `apps/desktop/src/renderer/src/components/*` (`DesktopShell`, `MissionsView`, `ApprovalsView`, `BridgeWorkspacesView`, `HealthSessionView`).
- **Wave 7 — Full Verification, Visual Browser Validation & Independent UX Review:**
  - Align `apps/web/tests/components/agents-page.test.tsx`, `dashboard-page.test.tsx`, `tests/e2e/web-auth.e2e.mjs`, and `tests/e2e/web-m5.e2e.mjs` (preserving all security assertions).
  - Run full automated suite, multi-viewport Chromium screenshot verification (`1440×900`, `1024×768`, `390×844`), and independent critical UX review pass.

### Track B — n8n-Inspired Workflow Studio (Blueprinted & Deferred — Do NOT Start During Track A)
- **Stage B1 (Backend Foundation):** Alembic migration for `workflows`, `workflow_versions`, `workflow_runs`, `workflow_node_runs`, `workflow_run_events`; RBAC permissions; deterministic graph & AST-restricted safe-expression validator; `/api/v1/workflows*` REST + `WS /api/v1/ws/workflows/runs/{run_id}` reusing M3 runtime/policy/approval engines.
- **Stage B2 (Frontend Workflow Studio):** Interactive node canvas (`/workflows`, `/workflows/[id]/edit`, `/workflows/runs/[runId]`) with node palette, typed ports, configuration inspector, dry-run validation, and live execution overlay.

---

## 9. Affected Components & Dependency Map

```mermaid
flowchart TD
    Shared["packages/shared-types/src/index.ts\n(+ Agent mutation/validation types)"]
    ApiClient["apps/web/src/lib/api-client.ts\n(+ Agent CRUD/version/validate,\nTool toggle, Device/Workspace revoke)"]
    Tokens["Obsidian Telemetry Tokens & Theme\n• apps/web/src/app/globals.css\n• apps/web/src/lib/theme-context.tsx\n• apps/desktop/src/renderer/src/styles.css"]
    Shell["Adaptive Shell & UI Primitives\n• AppShell.tsx, CommandPalette, SystemStatusPill, ToastProvider\n• components/ui/*"]

    Dash["Command Center & FTUE\n• /, /dashboard, /login, /register\n• GoalHeroComposer, OnboardingChecklist, SummaryCards"]
    Tasks["Mission Studio & Live Control\n• /tasks, /tasks/new, /tasks/[taskId]\n• IntentBriefCard, Layered SVG Mission DAG,\n  InlineApprovalGate, TaskTimeline, FailureRecoveryCard"]
    Approvals["Approval Center & Execution Explorer\n• /approvals, /approvals/[approvalId], policy-reasons.ts\n• /executions, /executions/[executionId]"]
    Agents["Agent Studio & Capabilities Hub\n• /agents (Inspector + Editor/Validator)\n• /capabilities (Tools + Devices + Workspaces)"]
    Desktop["Electron Desktop App\n• main/window-security.ts (method + regex allowlist)\n• renderer/src/components/* (4 Hybrid Workspaces)"]

    Shared --> ApiClient
    Shared --> Desktop
    Tokens --> Shell
    Tokens --> Desktop
    Shell --> Dash
    Shell --> Tasks
    Shell --> Approvals
    Shell --> Agents
    ApiClient --> Dash
    ApiClient --> Tasks
    ApiClient --> Approvals
    ApiClient --> Agents
    Approvals -->|"Reuses DecisionPanel & policy-reasons"| Tasks
```

---

## 10. Acceptance Criteria & Verification Plan

### 10.1 Acceptance Criteria by Major Workflow
| # | Workflow | Measurable Acceptance Criteria |
|---|---|---|
| **1** | **First-Time Onboarding** | Register/login redirects to `/dashboard` (not `/profile`); 0-task users see Mission Readiness Checklist & starter goals; zero tokens in `localStorage`/`sessionStorage`; `atlas_refresh_token` stays HttpOnly. |
| **2** | **Goal Submission** | Natural-language goals launch from Command Center hero, `Ctrl/Cmd+K`, or `/tasks/new`; Autonomy & execution defaults initialize from `UserPreferences`; `local_private` enforces `local_only`; idempotency key rotates on edits. |
| **3** | **Plan Review & Mission DAG** | Planned task displays `IntentBriefCard` from `task.intent_json`, true layered topological SVG DAG matching `step.dependencies` (including parallel branches), click-to-focus synced with `StepList`, and historical revision steps rendered from `graph_json`. |
| **4** | **Approval Decision** | Sidebar badge reflects pending count; users inspect plain-English policy rationale, verify SHA-256 `action_hash`, and decide **inline on `/tasks/[taskId]`**, via **split-pane `/approvals`**, or `/approvals/[approvalId]`; high/critical risk requires `ConfirmDialog`; submits exact 64-hex `expected_action_hash`; D4 owner-only / `SUPER_ADMIN` cancel preserved. |
| **5** | **Live Execution Monitoring** | `MissionLifecycleStepper`, DAG nodes, and narrative `TaskTimeline` update via `WS /api/v1/ws/tasks/{task_id}` with zero tickets/tokens in WS URLs, zero duplicate sequences across reconnects, and clear `Live / Reconnecting / Polling` state. |
| **6** | **Execution History & Results** | Completed task summarizes outcomes & downloadable artifacts; Execution Detail leads with concise telemetry, Artifacts, and safe click-to-reveal Output (`TextOutputViewer` T12/T13), with raw UUIDs tucked in a collapsible drawer. |
| **7** | **Agent Studio** | `/agents` supports search, type filters, full Inspector Drawer, and `"Delegate with Agent"`; `agents:manage:own` unlocks Create/Edit/Version/Live-Validate; `agents:read`-only users see zero mutation controls. |
| **8** | **Failure Recovery** | Failed tasks render `FailureRecoveryCard` naming the failed step and error summary, displaying retry/replan budgets, and differentiating *Retry Failed Steps* vs. *Retry with Replan* with confirmation for replans. |
| **9** | **System Health & Hybrid Desktop** | Top-bar Health Pill displays `/health` + `/ready` (degrading safely on HTTP 503) and device connectivity; `/capabilities` surfaces all 10 tools + devices/workspaces; packaged Electron Desktop delivers 4 unified workspaces while passing all 6 security probes + new method/path allowlist regression tests. |

### 10.2 Automated Verification Suite (Track A Completion Gate)
```powershell
pnpm -r typecheck
pnpm test:web
pnpm build:web
pnpm test:desktop
pnpm build:desktop
pnpm --filter @atlas/desktop package:dir
pnpm test:e2e:web
pnpm test:e2e:web:m5
pnpm test:e2e:desktop
uv run --directory apps/backend ruff check src tests
uv run --directory apps/backend pytest -v -m "not integration"
```

### 10.3 Visual & Independent Review Gate (Phases 5 & 6)
- Live Chromium verification across Desktop (`1440×900`), Laptop (`1024×768`), and Mobile (`390×844`) viewports covering dark & light themes, keyboard navigation (`Tab`, `Ctrl/Cmd+K`, `Escape`), and zero console/page errors.
- Screenshots of Command Center, Mission Composer, Live Mission Control (Mission DAG + Intent Brief + Inline Approval + Narrative Timeline), Approval Center Split-Pane, Execution Detail, Agent Studio, Capabilities Hub, and Electron Desktop app.
- Independent critical UX review pass before final sign-off.
