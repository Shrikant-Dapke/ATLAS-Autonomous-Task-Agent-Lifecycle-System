# ATLAS — Intelligence & Planning Milestone

**Status:** Accepted & Verified — Official M4 Checkpoint (134/134 Backend, Web & Desktop Green)
**Primary Reference:** [ATLAS_TECHNICAL_BLUEPRINT.md](../ATLAS_TECHNICAL_BLUEPRINT.md)
**Prior Milestones:** [m1-foundation.md](m1-foundation.md) · [m2-auth-user-management.md](m2-auth-user-management.md) · [m3-tools-execution.md](m3-tools-execution.md)

---

## 1. Scope & Architecture Overview

The **Intelligence & Planning** milestone connects natural-language user goals to deterministic DAG execution through versioned agents and the accepted Milestone 3 execution engine.

### Core Architectural Invariants

1. **Untrusted LLM Proposals:** `IntelligenceEngine` (`ExtractedIntent`) and `TaskPlanner` (`LLMProposedExecutionPlan`) treat all model outputs as untrusted data. LLMs never grant permissions, skip approvals, choose prohibited tools silently, or invoke tools directly.
2. **Deterministic Validation Before Execution:** Every candidate plan passes through `PlanValidator`, which enforces Kahn topological DAG ordering, acyclicity, valid agent/tool references, RBAC, M3 tool input Draft 2020-12 schemas, workspace constraints, and data-classification boundaries.
3. **Immutable Agent Versioning & Definition Hashing:** Existing `AgentVersion` revisions are immutable once created (`definition_hash` SHA-256 over canonical JSON). Edits create a new monotonically incremented revision while preserving `executions.agent_version_id` provenance.
4. **M3 Execution Reuse & Reference Ownership Validation:** Step execution dispatches exclusively through `ExecutionRuntimeService.submit_execution(...)`, inheriting M3's 10-step `AutonomyPolicyEngine`, AES-256-GCM input encryption/purging, single-use owner-only approvals (`D4`), Docker container isolation (`UID 65534`, `--network none`), SSRF pinning, and local Electron bridge dispatch. Direct `POST /api/v1/executions` callers providing `task_id`, `step_id`, or `agent_version_id` undergo uniform ownership and task-scope validation (`ExecutionRuntimeService._validate_planning_references`).
5. **No Silent Local-to-Cloud Fallback & Fail-Closed Provider Scoping:** `LLMProvider.deployment_scope` classifies every provider (`"local"`, `"cloud"`, `"test"`, `"unknown"`). Unclassified providers fail closed (`PLANNER_PROVIDER_UNCLASSIFIED`), `"test"` providers are rejected outside `APP_ENV="test"`, and tasks with `data_classification="local_private"` OR `execution_preferences.local_only=true` fail closed (`LOCAL_MODEL_UNAVAILABLE` / `LOCAL_PRIVATE_DATA_CANNOT_LEAVE_DEVICE`) unless a `"local"` LLM provider and `local_desktop` execution target are available.

```mermaid
flowchart LR
  User["User / Client"] -->|POST /api/v1/tasks| FastAPI["FastAPI Task & Agent APIs"]
  FastAPI -->|"extract_intent + generate_and_validate_plan (No DB lock held)"| LLM["LLMProvider (deployment_scope checked)"]
  LLM -->|Untrusted JSON Proposal| Validator["Deterministic PlanValidator (Kahn DAG + RBAC + Task Scope + M3 Schemas)"]
  Validator -->|Encrypted Steps + Validated Plan| PG[("PostgreSQL 17")]
  FastAPI -->|POST /api/v1/tasks/:id/execute| Orch["TaskOrchestratorService (Atomic Step Claim)"]
  Orch -->|Decrypt Step Input -> Submit| M3["M3 ExecutionRuntimeService & AutonomyPolicyEngine"]
  M3 -->|Queued| Redis[("Redis 7 / ARQ")]
  M3 -->|Awaiting Approval| Approval["M3 Owner Approval Workflow"]
  Approval -->|Approve / Reject / Cancel / Expiry Hooks| Orch
  Redis -->|execute_tool_job + sync_execution_result| ARQ["ARQ Worker"]
  ARQ -->|Chained Next Ready Steps| Orch
  Orch -->|All Steps Completed| Gate["Deterministic Verification Gate"]
```

---

## 2. Database Schema & Migration `0004_intelligence_planning`

Alembic migration `apps/backend/alembic/versions/0004_intelligence_planning.py` (`down_revision = "0003_m3_tools_execution_engine"`) introduces 7 core tables (`tasks` created before `agents` to satisfy `fk_agents_scoped_task`), validates that pre-existing `executions` rows have no dangling pre-M4 `task_id`/`step_id`/`agent_version_id` values before applying foreign keys, and seeds 8 RBAC permissions.

### New Tables

| Table | Purpose | Key Constraints |
|---|---|---|
| `tasks` | User-owned goal, intent JSON, autonomy/data classification, `current_plan_id` (UUID pointer), retry/replan counters, idempotency key | `uq_tasks_id_user_id` on `(id, user_id)`; `uq_tasks_user_idempotency` on `(user_id, idempotency_key)` |
| `agents` | Built-in (`owner_id IS NULL`), user custom, and task-scoped dynamic agent headers (`is_task_scoped`, `scoped_task_id`) | Partial unique `uq_agents_builtin_slug` (`owner_id IS NULL`); `uq_agents_owner_slug` (`owner_id, slug`, `owner_id IS NOT NULL`); `fk_agents_scoped_task` (`scoped_task_id -> tasks.id`, `ON DELETE SET NULL`); `ck_agents_type_valid`; `ck_agents_builtin_owner`; `ck_agents_task_scope_valid`; `idx_agents_scoped_task_id` |
| `agent_versions` | Immutable snapshot of instructions, capabilities, `allowed_tools`, policies, limits, and `definition_hash` | `uq_agent_versions_agent_version` on `(agent_id, version)`; `ck_agent_versions_positive` (`version >= 1`) |
| `agent_tools` | Normalized join table mapping each `AgentVersion` to allowed `tool_name` strings | UUID `id` PK; `uq_agent_tools_version_tool` on `(agent_version_id, tool_name)` |
| `task_plans` | Multi-revision immutable plan history (`revision`), DAG `graph_json`, `plan_hash`, validation issues, status | `uq_task_plans_task_revision` on `(task_id, revision)`; `uq_task_plans_id_task_user` on `(id, task_id, user_id)`; `fk_task_plans_task_owner`; `ck_task_plans_revision_positive` |
| `task_steps` | Executable DAG nodes with canonical `step_order`, `dependencies`, encrypted step input (`input_hash`, `input_ciphertext`, `input_key_version`, `input_redacted_json`, `input_purged_at`), `latest_execution_id` | `fk_task_steps_plan_owner` (`(plan_id, task_id, user_id) -> task_plans(id, task_id, user_id)`); `fk_task_steps_agent_version` (`ON DELETE RESTRICT`); `uq_task_steps_plan_step_key`; `uq_task_steps_id_task_user`; `ck_task_steps_input_present_or_purged` |
| `task_events` | Monotonic per-task timeline (`sequence`) emitted alongside Redis pub/sub streaming | `uq_task_events_task_sequence` on `(task_id, sequence)`; `fk_task_events_task_owner` (`(task_id, user_id) -> tasks(id, user_id)`) |

### Encrypted Task Step Inputs (Reusing `atlas.execution.crypto`)

- `TaskStep` mirrors M3 `Execution` protection: validated step arguments are never stored plaintext in PostgreSQL or exposed in `TaskStepResponse`. Instead, `plan_task` stores SHA-256 `input_hash`, scrubbed `input_redacted_json`, and AES-256-GCM `input_ciphertext` using `encrypt_step_input` with AAD bound to `(step_id, task_id, user_id, tool_name, tool_version, input_hash)`. Rejected proposals in `task_plans.graph_json` also scrub `arguments_json` via `redact_input_payload`.
- `advance_task` decrypts via `decrypt_step_input` right before `ExecutionRuntimeService.submit_execution`, and `_purge_step_input` clears `input_ciphertext = NULL` (setting `input_purged_at`) upon step completion, denial, cancellation, expiry, or plan supersession.

### Forward-Compatible M3 Links on `executions` (`D1`)

`executions.task_id`, `executions.step_id`, and `executions.agent_version_id` are updated via reversible batch alterations (after verifying zero pre-existing dangling non-null refs) to enforce:
- `fk_executions_task_owner`: `(task_id, user_id) -> tasks(id, user_id)` (`ON DELETE CASCADE`)
- `fk_executions_step_owner`: `(step_id, task_id, user_id) -> task_steps(id, task_id, user_id)` (`ON DELETE CASCADE`)
- `fk_executions_agent_version`: `agent_version_id -> agent_versions(id)` (`ON DELETE SET NULL`)
- `ck_executions_step_requires_task`: `step_id IS NULL OR task_id IS NOT NULL`

---

## 3. RBAC Permissions (43 Total)

Added in `apps/backend/src/atlas/rbac/permissions.py` (extending M1–M3's 35 permissions to 43):

| Permission Code | Description | Assigned Roles |
|---|---|---|
| `tasks:create` | Create new goal-driven ATLAS tasks | `USER`, `ADMIN`, `SUPER_ADMIN` |
| `tasks:read:own` | View own tasks, plans, steps, and timelines | `USER`, `ADMIN`, `SUPER_ADMIN` |
| `tasks:update:own` | Update, plan, execute, or retry own tasks | `USER`, `ADMIN`, `SUPER_ADMIN` |
| `tasks:cancel:own` | Cancel own active tasks | `USER`, `ADMIN`, `SUPER_ADMIN` |
| `agents:read` | Inspect built-in and own private agent definitions | `USER`, `ADMIN`, `SUPER_ADMIN` |
| `agents:manage:own` | Create and version custom or task-scoped dynamic agents | `USER`, `ADMIN`, `SUPER_ADMIN` |
| `tasks:read:any` | Administrative read inspection across user tasks | `ADMIN`, `SUPER_ADMIN` |
| `agents:manage:system` | Manage built-in system agents and versions | `SUPER_ADMIN` |

---

## 4. Agent Registry & Versioning

Implemented in `apps/backend/src/atlas/agents/`:

- **Built-in System Agents (Blueprint Section 6.3, seeded idempotently in FastAPI lifespan):**
  - `research`: `web.search`, `web.url_reader`, `browser.fetch`, `doc.generate`
  - `developer`: `fs.read`, `fs.write`, `git.inspect`, `python.execute`, `terminal.execute`
  - `data-analyst`: `data.csv_analyze`, `python.execute`, `fs.read`, `doc.generate`
  - `document`: `doc.generate`, `fs.read`, `web.url_reader`
- **Custom Agents (`agent_type = "custom"`):** User-owned (`owner_id = auth.user.id`), invisible to other users, versioned immutably via `POST /api/v1/agents/{id}/versions`.
- **Dynamic Task-Scoped Agents (`agent_type = "dynamic"`):** Ephemeral task-bound agents (`is_task_scoped = true`, `scoped_task_id`) verified for task ownership at creation; resolved exclusively for matching `task_id` in `AgentRegistryService.resolve_accessible_agent_version` and `PlanValidator.validate`. Deleting the bound task sets `scoped_task_id = NULL` (`ON DELETE SET NULL`) while keeping `is_task_scoped = true` so the expired dynamic agent remains unresolvable across all tasks. Mutable revisions remain blocked (`DYNAMIC_AGENT_IMMUTABLE`).
- **Definition Validation:** Every version validates non-empty instructions, registered & DB-enabled tools (`AgentRegistryService.load_disabled_tool_keys`), caller permission bounds (users cannot bind tools whose required permissions exceed `auth.permissions`), bounded timeouts (`<= settings.execution_max_timeout_seconds`), bounded max steps (`<= settings.planning_max_steps`), and valid Draft 2020-12 `output_schema`.

---

## 5. Goal Interpretation, Planning & Deterministic Validation

Implemented in `apps/backend/src/atlas/planning/`:

1. **Provider Selection (`resolve_planning_provider`):** Resolves requested or configured `LLMProvider` and inspects `provider.deployment_scope` (`"local"`, `"cloud"`, `"test"`, `"unknown"`). Unclassified providers fail closed (`PLANNER_PROVIDER_UNCLASSIFIED`), `"test"` providers fail closed outside `APP_ENV="test"`, and `data_classification="local_private"` or `execution_preferences.local_only=true` fail closed (`LOCAL_MODEL_UNAVAILABLE`, HTTP 503) unless `deployment_scope == "local"`.
2. **Goal Understanding (`IntelligenceEngine.extract_intent`):** Wraps untrusted user input inside `<user_objective>...</user_objective>` with explicit security system instructions and requests `ExtractedIntent` structured JSON with exponential backoff retries (`(0.5s, 1.5s, 3.0s)`) for transient `429`/`503` spikes.
3. **Non-Blocking Transaction Handling (`TaskOrchestratorService.plan_task`):** Locks `Task` briefly to validate ownership/replan budget, transitions to `understanding`, snapshots context, and commits BEFORE external LLM I/O (cancelling superseded executions outside the lock). Once planning finishes, `Task` is re-locked and revalidated: if concurrently cancelled, generated plans are discarded cleanly (`ConflictError`, `TASK_CANCELLED`) without mutating task state.
4. **DAG Generation (`TaskPlanner.generate_and_validate_plan`):** Sends compact agent capabilities and enabled tool JSON schemas to produce `LLMProposedExecutionPlan` (steps carry `arguments_json` as JSON string compatible with Gemini REST OpenAPI `response_schema`), retrying transient `429`/`503` up to `(0.5s, 1.5s, 3.0s, 5.0s)` and running up to `settings.planning_max_repair_attempts` (`1`) validation repair cycles.
5. **Deterministic Validation (`PlanValidator.validate`):** Enforces `PLAN_EMPTY`, `PLAN_TOO_MANY_STEPS`, step key regex (`^[a-z0-9][a-z0-9_-]{0,63}$`), uniqueness, self/unknown dependencies, Kahn's algorithm DAG topological sort & cycle detection (`PLAN_CYCLE_DETECTED`), `task_id`-aware agent resolution (`PLAN_AGENT_NOT_ACCESSIBLE`), DB enabled tools (`PLAN_TOOL_DISABLED`), `agent_ver.allowed_tools` whitelist (`AGENT_TOOL_NOT_ALLOWED`), caller RBAC, `LOCAL_PRIVATE` `local_desktop` target enforcement (`LOCAL_PRIVATE_DATA_CANNOT_LEAVE_DEVICE`), device/workspace access (`WORKSPACE_READ_ONLY`), Draft 2020-12 schemas, and timeout budgets.

---

## 6. Task State Machine, Atomic Scheduling & Lifecycle Sync

Implemented in `apps/backend/src/atlas/tasks/`:

```mermaid
stateDiagram-v2
  [*] --> created
  created --> understanding: plan_task
  created --> planning
  created --> cancelled
  understanding --> planning: Intent Extracted
  understanding --> failed
  understanding --> cancelled
  planning --> ready: Plan Validated
  planning --> awaiting_approval
  planning --> failed
  planning --> cancelled
  ready --> running: advance_task
  ready --> awaiting_approval
  ready --> replanning: Replan
  ready --> understanding
  ready --> cancelled
  running --> awaiting_approval: High/Crit Risk Step
  running --> verifying: All Steps Completed
  running --> replanning: Replan
  running --> failed
  running --> cancelled
  running --> expired
  awaiting_approval --> running: Owner Approved
  awaiting_approval --> replanning: Replan
  awaiting_approval --> failed: Owner Rejected
  awaiting_approval --> expired: Approval Expired
  awaiting_approval --> cancelled: Cancelled
  replanning --> understanding
  replanning --> planning
  replanning --> ready
  replanning --> failed
  replanning --> cancelled
  verifying --> completed: Gate Passed
  verifying --> running
  verifying --> failed: Gate Failed
  verifying --> cancelled
  failed --> ready: Retry Existing Plan
  failed --> replanning: Retry Replan
  failed --> understanding
  failed --> cancelled
```

### Key Orchestration & Synchronization Guarantees

- **Atomic Step Claiming & Commit-Before-Enqueue Linkage (`advance_task`, `R2`/`R3`/`R4`):** Each runnable step is claimed inside a short `Task` lock using a conditional `UPDATE task_steps SET status='ready', attempt=attempt+1 ... WHERE id=:step_id AND plan_id=:plan_id AND status='pending' RETURNING ...` guard after verifying up-to-date dependencies. `ExecutionRuntimeService.submit_execution` is invoked with `enqueue_fn=None` so `task_steps.latest_execution_id` and `task_steps.status='running'` are committed before the ARQ job is enqueued, eliminating fast-worker lost-sync races (`R2`). Submission failures after claiming (`R3`) and enqueue failures (`QUEUE_UNAVAILABLE`) transition step, plan, task (and created execution) consistently to `failed` and cancel active parallel siblings. When parallel steps are still `awaiting_approval`, redundant `/execute` calls or unrelated branch completions preserve `task.status='awaiting_approval'` (`R4`).
- **Full M3 Lifecycle & Parallel Sibling Synchronization (`R1`/`R5`/`R6`):** `TaskOrchestratorService.sync_execution_result` updates parent `Task`, `TaskPlan`, and `TaskStep` state across:
  - Worker execution completion & failure (`workers/jobs.py::execute_tool_job` with preserved `ctx["arq_pool"]`),
  - Owner approval/rejection/cancel (`api/v1/approvals.py`), purging `task_steps.input_ciphertext` on `DENIED` outcomes (`R1`) so rejected steps cannot be retried without replanning (`replan=false` raises `409 STEP_INPUT_PURGED`),
  - Scheduled approval expiration sweep (`workers/jobs.py::expire_approvals_job` using `ApprovalService.expire_stale_approvals_with_execution_ids`),
  - Lazy approval expiration during `POST /approvals/{id}/approve` or `/reject`, and
  - Direct execution cancellation via `POST /api/v1/executions/{id}/cancel`.
  Across parallel failure, expiry, and cancellation (`R5`), `TaskOrchestratorService._cancel_sibling_executions` cancels all still-active sibling M3 `Execution` rows (and their pending `Approval`s) outside row locks. Direct `/executions/{id}/retry` and `/executions/{id}/reapproval` requests on task-linked executions (`task_id IS NOT NULL`) are rejected after ownership checks with `409 TASK_MANAGED_EXECUTION` (`R6`) so `TaskOrchestratorService` retains sole retry/replan authority.
- **Plan Cancellation Consistency & Input Purge:** `cancel_task` and execution cancellation transition active/validated `TaskPlan.status` to `cancelled`, cancel open steps, and purge `task_steps.input_ciphertext`.
- **Sequenced Task Events:** `TaskEventRecorder` persists gap-free `sequence` numbers in `task_events` and publishes live updates to Redis channel `task:events:{task_id}`.

---

## 7. REST API Reference & Shared Contracts

### Agents (`/api/v1/agents`)

| Method & Path | Permission | Purpose |
|---|---|---|
| `GET /api/v1/agents` | `agents:read` | List built-in and caller's own active agents with latest versions (non-task-scoped) |
| `POST /api/v1/agents` | `agents:manage:own` | Create custom user-owned agent + v1 immutable definition |
| `POST /api/v1/agents/dynamic` | `agents:manage:own` | Create capability-restricted dynamic agent (optionally bound to `task_id`) |
| `GET /api/v1/agents/{agent_id}` | `agents:read` | Get agent metadata, active version, and immutable version history |
| `PATCH /api/v1/agents/{agent_id}` | `agents:manage:own` (`agents:manage:system` for built-ins) | Update mutable header metadata (`name`, `description`, `status`) |
| `POST /api/v1/agents/{agent_id}/versions` | `agents:manage:own` | Publish immutable `version + 1` configuration |
| `POST /api/v1/agents/{agent_id}/validate` | `agents:read` | Dry-run validate proposed instructions/tools/limits/output_schema |

### Tasks (`/api/v1/tasks`)

| Method & Path | Permission | Purpose |
|---|---|---|
| `POST /api/v1/tasks` | `tasks:create` | Create persistent task with optional `idempotency_key` |
| `GET /api/v1/tasks` | `tasks:read:own` (`tasks:read:any` for optional `?user_id=...`) | List paginated tasks (`limit`, `offset`, `status`, `user_id`) |
| `GET /api/v1/tasks/{task_id}` | `tasks:read:own` / `tasks:read:any` | Fetch task + plan history + ordered steps |
| `PATCH /api/v1/tasks/{task_id}` | `tasks:update:own` | Update `title`, `priority`; `autonomy_level` before execution starts; `execution_preferences` strictly in `created`/`failed` before planning |
| `POST /api/v1/tasks/{task_id}/plan` | `tasks:update:own` | Run Intent Extraction + TaskPlanner + PlanValidator (or `replan=true`) |
| `POST /api/v1/tasks/{task_id}/execute` | `tasks:update:own` + `tools:execute` | Dispatch dependency-ready DAG steps to M3 Execution Engine |
| `POST /api/v1/tasks/{task_id}/cancel` | `tasks:cancel:own` | Cancel task, active `TaskPlan`, open `TaskSteps`, and active M3 executions |
| `POST /api/v1/tasks/{task_id}/retry` | `tasks:update:own` (+ `tools:execute` when `replan=false`) | Bounded retry of a `failed` task (`retry_count < max_retries`) |
| `GET /api/v1/tasks/{task_id}/events` | `tasks:read:own` / `tasks:read:any` | Ordered timeline events with `after_sequence` cursor (`limit`) |

Matching TypeScript contracts are exported in `packages/shared-types/src/index.ts` (`AgentItem`, `AgentVersionItem`, `TaskSummary`, `TaskPlanItem`, `TaskStepItem`, `TaskEventItem`, request/response payloads).

---

## 8. Security Controls Summary

- **Prompt Injection Defense:** User goals and prior error strings are wrapped in XML delimiter tags (`<user_objective>`, `<validation_errors_to_fix>`) inside untrusted context blocks; system rules and deterministic validation hold all execution authority.
- **Permission, Scope & Ownership Isolation:** Every task mutation endpoint enforces `task.user_id == auth.user.id` and exact `tasks:update:own` / `tasks:cancel:own` / `tools:execute` permissions. Composite PostgreSQL FKs block cross-user child rows, `ExecutionRuntimeService._validate_planning_references` blocks cross-user/cross-task references on direct `POST /api/v1/executions` without an existence oracle, and `Agent.is_task_scoped` keeps dynamic agents strictly bound to their task.
- **Data Privacy & Secret Protection:** `LOCAL_PRIVATE` data classification and `local_only=true` independently fail closed on cloud/test/unclassified LLM providers and remote execution targets; `task_steps` encrypts step inputs via AES-256-GCM and purges ciphertexts cleanly while returning only scrubbed `input_redacted_json`.

---

## 9. Verification Results & Deferred Scope

All Phase 4 checks passed with zero failures and zero skips after the final code edit:

| Suite / Gate | Command | Result |
| --- | --- | --- |
| Ruff lint | `uv run --directory apps/backend ruff check src tests` | Passed (`All checks passed!`, exit `0`) |
| Alembic schema parity | `uv run --directory apps/backend alembic check` | Passed (`No new upgrade operations detected.`, exit `0`) |
| PostgreSQL 17 migration roundtrip | `uv run --directory apps/backend alembic downgrade 0003_m3_tools_execution_engine` -> `upgrade head` -> `downgrade` -> `upgrade head` | Passed (verified against live PG17 + `alembic check` exit `0`) |
| Backend full pytest suite | `uv run --directory apps/backend pytest -v` | **134 passed, 0 failed, 0 skipped** (`106.71s`, exit `0`) — includes M1–M3 regression, M4 security regressions, R1–R6 orchestration hardening & live background-worker R2 test, SQLite & PG17 migration/concurrency tests, live Redis/ARQ & Docker sandbox integration, and live Gemini `test_gemini_live_structured_output` + `test_gemini_live_goal_to_validated_plan` |
| Workspace TypeScript typecheck | `pnpm -r typecheck` | Passed (`@atlas/shared-types`, `@atlas/web`, `@atlas/desktop`, exit `0`) |
| Web unit tests | `pnpm test:web` | **17 passed** across 4 test files (exit `0`) |
| Web production build | `pnpm build:web` | Passed (Next.js `15.5.29`, 14 static pages, exit `0`) |
| Desktop unit tests | `pnpm test:desktop` | **28 passed** across 6 test files (exit `0`) |
| Desktop production build | `pnpm build:desktop` | Passed (`electron-vite` main `43.63 kB`, preload `1.39 kB`, renderer `673.26 kB`, exit `0`) |

### Known Limitations & Accepted Non-Blocking Audit Notes

- **`N1` (Low, Non-Blocking):** In `TaskOrchestratorService.advance_task` Tx 3 (`apps/backend/src/atlas/tasks/service.py`), if the task owner concurrently cancels a task in the sub-millisecond DB-only window between `submit_execution(..., enqueue_fn=None)` committing a `queued` `Execution` and Tx 3 acquiring the `Task` row lock, `Task.status` remains `cancelled` (late worker sync is ignored), but Tx 3 does not re-check terminal `task_locked.status` before linking `step_locked.latest_execution_id` and calling `enqueue_fn`. No security, RBAC, tenant, or policy boundary is bypassed; tracked for future minor cleanup.

### Explicitly Deferred Work

- **Memory & Knowledge (`memories`, `knowledge_documents`, `pgvector` embeddings):** Deferred to the Memory & Knowledge milestone.
- **Conversations & Messaging UI/Schema (`conversations`, `messages`):** Deferred beyond this milestone.
- **Web Approval Center & Interactive Task Builder UI:** Deferred to Milestone 5 (`apps/web`).
