# ATLAS Milestone 3 — Tools & Execution Engine

**Status:** Implemented & Live-Verified (Backend Lint, Unit, API, Live PostgreSQL 17 & Redis, ARQ Worker E2E, WebSocket Bridge Pub/Sub E2E, Migration Upgrade/Downgrade, Docker Sandbox Kernel Isolation, Workspace Typecheck, Web & Desktop Tests/Builds, and Packaged Windows Electron E2E Passed)
**Primary Reference:** [ATLAS_TECHNICAL_BLUEPRINT.md](../ATLAS_TECHNICAL_BLUEPRINT.md)
**Prior Milestones:** [m1-foundation.md](m1-foundation.md) · [m2-auth-user-management.md](m2-auth-user-management.md)

---

## 1. Scope & Architectural Decisions

Milestone 3 builds upon ATLAS Milestones 1 and 2 to deliver a deterministic, audited, zero-trust execution engine across FastAPI (`apps/backend`), ARQ background workers (`atlas.workers`), isolated Docker sandbox containers (`infra/sandbox`), and the Electron desktop bridge (`apps/desktop`).

### Approved Architecture Decisions (D1–D4)

- **D1 — Forward-Compatible Planning References:** `executions` retains nullable `task_id`, `step_id`, and `agent_version_id` columns (indexed, without placeholder M2 task/agent tables), while enforcing a mandatory non-null `user_id` owner foreign key on every execution.
- **D2 — Canonical 10-Tool Catalog & Fail-Closed Drivers:** All 10 tools from Blueprint Section 7 are registered with Draft 2020-12 JSON schemas. Test mocks are permitted strictly when `APP_ENV="test"`; missing search providers, browser drivers, Docker images, or offline desktop bridges fail closed (`503` / explicit typed error) with zero silent fallback.
- **D3 — Minimal Electron Bridge Controls (Web Approval Center Deferred to M5):** `packages/shared-types` defines full M3 TypeScript contracts; `@atlas/desktop` delivers minimal bridge controls (live status, connect/disconnect, native workspace directory picker with `read_only` default or explicit `read_write` selection, and workspace removal). The full Web Approval Center and execution dashboard are explicitly deferred to Milestone 5.
- **D4 — Owner-Only Decisions & Admin Cancel-Only:** Only the execution owner (`approval.user_id == auth.user.id`) may approve or reject an approval request (`approvals:decide:own`). `SUPER_ADMIN` may cancel pending approvals across users via `approvals:cancel:any`, and can never override or decide on behalf of the owner.

### Wave 0 Security & Integrity Amendments

1. **Composite Ownership Integrity:** Composite unique constraints and composite foreign keys across `devices`, `user_workspaces`, `executions`, `policy_decisions`, `approvals`, `tool_invocations`, and `execution_artifacts` guarantee cross-user relationships are rejected at both service and PostgreSQL engine levels.
2. **Encrypted Execution Input Persistence & Recovery:** Raw arguments are canonicalized, SHA-256 hashed, secret-redacted (`input_redacted_json`), and AES-256-GCM encrypted (`input_ciphertext`) with domain-separated AAD bound to `(execution_id, user_id, tool_name, tool_version, input_hash)`. ARQ workers decrypt inputs on dispatch and purge ciphertext (`input_ciphertext = NULL`, `input_purged_at = now()`) upon terminal outcome. Staging and production enforce an explicit `EXECUTION_INPUT_ENCRYPTION_KEY`.
3. **Transactional Expiry, Rejection & Legitimate Re-Approval:** Partial unique indexes allow at most one `pending` or one unconsumed `approved` row per `execution_id`, while `request_sequence` + `uq_approvals_execution_consumed_attempt` allow legitimate re-approval (`POST /executions/{id}/reapproval`) after `expired` approvals without permitting replay.

### Non-Negotiable Execution Invariants

1. FastAPI remains the sole authority for execution state, authorization, and orchestration.
2. Every tool invocation passes through the Tool Registry and deterministic 10-step Autonomy Engine; LLMs never authorize execution.
3. No silent fallback between execution targets (`local_desktop` never falls back to `sandbox_*` or `remote`).
4. Dispatch-time revalidation re-checks account status, RBAC, tool enabled flag, device/workspace authorization, policy decision, `action_hash`, and single-use approval consumption immediately before running a tool.
5. Electron's renderer remains isolated (`contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `connect-src 'none'`, zero cookies) with zero direct OS/filesystem execution privileges.

```mermaid
flowchart LR
  Caller["Authenticated Client / Electron Renderer"] -->|REST API| FastAPI["FastAPI API Layer"]
  FastAPI -->|Submit & Persist| PG[("PostgreSQL 17")]
  FastAPI -->|Enqueue ID| Redis[("Redis 7")]
  Redis -->|execute_tool_job| ARQ["ARQ Worker"]
  ARQ -->|Revalidate Policy & Approval| PG
  ARQ -->|SANDBOX_PYTHON / SANDBOX_TERMINAL| Docker["Docker Sandbox (UID 65534, --network none)"]
  ARQ -->|REMOTE (PinnedSSRFTransport)| Net["Public Internet (SSRF Blocked)"]
  ARQ -->|LOCAL_DESKTOP (Redis Pub/Sub)| WS["FastAPI /ws/bridge (Ed25519 + Ticket)"]
  WS -->|Outbound WSS/WS| ElectronMain["Electron Main Process"]
  ElectronMain -->|WorkspaceGuard & execFile| LocalFS["Authorized Local Directory"]
```

---

## 2. Canonical Tool Catalog (Reconciled 10 Blueprint Tools)

Defined in `apps/backend/src/atlas/tools/catalog/definitions.py` and mirrored into PostgreSQL `tool_definitions`:

| Tool Name | Version | Category | Default Risk | Allowed Targets (Default) | Required Permissions | Workspace | Network | Fail-Closed / Notes |
|---|---|---|---|---|---|---|---|---|
| `web.search` | `1.0.0` | `research` | `low` | `remote` (`remote`) | `tools:execute`, `tools:read` | No | Yes | `WEB_SEARCH_PROVIDER=none` fails explicitly (`PROVIDER_UNAVAILABLE`); `mock` only in `APP_ENV=test` |
| `web.url_reader` | `1.0.0` | `research` | `low` | `remote` (`remote`) | `tools:execute`, `tools:read` | No | Yes | SSRF + DNS-rebinding protected via `PinnedSSRFTransport`, `trust_env=False`, bounded read |
| `browser.fetch` | `1.0.0` | `browser` | `medium` | `remote`, `local_desktop` (`remote`) | `tools:execute`, `tools:read` | No | Yes | SSRF validated before launch; `BROWSER_DRIVER=none` fails closed unless configured (`playwright`) |
| `fs.read` | `1.0.0` | `filesystem` | `low` | `local_desktop` (`local_desktop`) | `tools:execute`, `workspaces:manage:own` | Yes | No | Strictly `local_desktop` via authenticated bridge & `WorkspaceRegistry` |
| `fs.write` | `1.0.0` | `filesystem` | `medium` | `local_desktop` (`local_desktop`) | `tools:execute`, `workspaces:manage:own` | Yes | No | Requires `access_mode="read_write"`; `mode="overwrite"` escalates risk to `high` |
| `python.execute` | `1.0.0` | `compute` | `medium` | `sandbox_python` (`sandbox_python`) | `tools:execute` | No | No | Docker `atlas-sandbox-python:m3`, `python -I`, UID `65534`, `--network none` |
| `terminal.execute` | `1.0.0` | `compute` | `high` | `sandbox_terminal` (`sandbox_terminal`) | `tools:execute` | No | No | `is_prohibited_autonomous=True`; Docker `atlas-sandbox-terminal:m3`; destructive commands escalate to `critical` |
| `data.csv_analyze` | `1.0.0` | `data` | `low` | `sandbox_python` (`sandbox_python`) | `tools:execute` | No | No | Bounded CSV stats + optional matplotlib PNG artifact in Python sandbox |
| `doc.generate` | `1.0.0` | `documents` | `low` | `sandbox_python` (`sandbox_python`) | `tools:execute` | No | No | Generates Markdown/HTML/JSON artifact with SHA-256 verification |
| `git.inspect` | `1.0.0` | `development` | `low` | `local_desktop` (`local_desktop`) | `tools:execute`, `workspaces:manage:own` | Yes | No | Read-only `status`/`diff`/`log` with `shell=false` and hardened git flags (`core.fsmonitor=false`, `protocol.ext.allow=never`) |

---

## 3. Execution Lifecycle & Encrypted Persistence

Implemented in `apps/backend/src/atlas/execution/` (`state_machine.py`, `crypto.py`, `artifacts.py`, `service.py`).

### State Machine (`ALLOWED_EXECUTION_TRANSITIONS`)

```mermaid
stateDiagram-v2
  [*] --> created
  created --> evaluating
  created --> denied
  created --> cancelled
  evaluating --> awaiting_approval
  evaluating --> queued
  evaluating --> denied
  evaluating --> cancelled
  awaiting_approval --> queued: Owner Approve
  awaiting_approval --> denied: Owner Reject
  awaiting_approval --> expired: TTL Sweep
  awaiting_approval --> cancelled: Owner / Admin Cancel
  queued --> running: ARQ Dispatch
  queued --> denied
  queued --> expired
  queued --> cancelled
  queued --> failed
  running --> completed
  running --> failed
  running --> timed_out
  running --> cancelled
  running --> denied
  failed --> evaluating: Retry (attempt + 1)
  timed_out --> evaluating: Retry (attempt + 1)
  expired --> awaiting_approval: Re-approval
```

### Encrypted Payload Persistence & Recovery
- Key derivation (`Settings.get_execution_input_key_material`): HKDF-SHA256 (`salt=b"atlas-exec-input-kdf-v1"`) deriving a 32-byte AES-256-GCM key.
  - When `EXECUTION_INPUT_ENCRYPTION_KEY` is provided (`info=b"atlas:execution-input-aead:explicit"`, `version_tag="explicit:v1"`), it is bound explicitly; **staging and production refuse to start without an explicit `>=32`-character key**.
  - In `development`/`test` when omitted, a domain-separated key is derived from `JWT_SECRET_KEY`.
- Ciphertext format: `nonce (12B) || AESGCM(key).encrypt(nonce, canonical_json(args), AAD)` where `AAD = "atlas:exec-input:v1:{execution_id}:{user_id}:{tool_name}:{tool_version}:{input_hash}"`.
- Secrets matching `SENSITIVE_KEYS` or Bearer/token patterns (`sk-`, `ghp_`, `AIza`, `re_`, PEM headers) are replaced with `"[REDACTED]"` in `input_redacted_json` and audit logs.
- Ciphertext is retained across `awaiting_approval`, `queued`, `failed`, `timed_out`, and `expired` so ARQ workers and legitimate retries/re-approvals can recover validated inputs without re-prompting the client; it is wiped (`input_ciphertext = NULL`, `input_purged_at = now()`) upon `completed`, `denied`, and `cancelled` (checked by `ck_executions_input_present_or_purged`).

### D1 Future Integration (Intelligence & Planning)
When Blueprint M2 (`tasks`, `task_steps`, `agents`, `agent_versions`) is introduced:
- Orchestrated executions pass `task_id`, `step_id`, and `agent_version_id` into `POST /api/v1/executions` (`CreateExecutionRequest`), preserving the mandatory `user_id` ownership column.
- Future migrations may add foreign keys from `executions.(task_id, user_id)` -> `tasks.(id, user_id)`, `executions.step_id` -> `task_steps.id`, and `executions.agent_version_id` -> `agent_versions.id` without breaking existing M3 executions (which leave those columns `NULL`).
- Agents/LLMs remain strictly advisory proposers: every proposed tool call still flows through `ExecutionRuntimeService.submit_execution` and `AutonomyPolicyEngine.evaluate_and_persist`.

---

## 4. Deterministic Autonomy & Risk Engine (M3-C)

Implemented in `apps/backend/src/atlas/autonomy/` (`risk.py`, `engine.py`, `models.py`). Policy version: `m3-v1`.

### 10-Step Deterministic Evaluation Pipeline
1. **Tool Availability:** Deny `TOOL_DISABLED` if `tool_definitions.is_enabled` is false.
2. **RBAC Permissions:** Verify all `tool.required_permissions` exist in DB-resolved `auth.permissions` (`INSUFFICIENT_PERMISSIONS`).
3. **Target & Data Classification:** Deny `TARGET_NOT_ALLOWED` if requested target is not in `tool.allowed_targets`; deny `LOCAL_PRIVATE_DATA_CANNOT_LEAVE_DEVICE` if `data_classification == "local_private"` and target != `local_desktop`.
4. **Device & Workspace Binding:** For `local_desktop` or `requires_workspace=True`, verify device ownership (`DEVICE_OWNERSHIP_INVALID`), non-revoked status (`DEVICE_REVOKED`), active owned workspace on that device (`WORKSPACE_ACCESS_DENIED`), and `read_write` access mode for `fs.write` (`WORKSPACE_READ_ONLY`).
5. **Budgets, Timeouts & Concurrency:** Enforce `1 <= timeout <= min(tool.max_timeout_seconds, settings.execution_max_timeout_seconds)`, `active_executions_count < execution_max_concurrent_per_user`, and `hourly_executions_count < execution_rate_limit_per_hour`.
6. **Monotonic Risk Classification (`classify_risk`):**
   - `fs.write` with `mode == "overwrite"` escalates to `>= high` (`FS_WRITE_OVERWRITE`).
   - `terminal.execute` matching destructive command patterns (`rm -rf`, `mkfs`, `dd if=`, fork bomb, `chmod -R 777`, shutdown/reboot, raw disk redirection) escalates to `critical` (`DESTRUCTIVE_COMMAND_PATTERN`).
   - `python.execute` > 16 KiB or referencing `ctypes`, `/proc/`, or `subprocess` escalates to `>= high` (`ELEVATED_SCRIPT_RISK`).
   - `data_classification == "confidential"` targeting `remote` escalates to `>= high` (`CONFIDENTIAL_REMOTE_EGRESS`).
7. **Prohibited-Autonomous Flag:** Tools marked `is_prohibited_autonomous=True` (`terminal.execute`) require approval even in `autonomous` mode (`PROHIBITED_AUTONOMOUS_TOOL`).
8. **Autonomy × Risk Decision Matrix:**

| Autonomy Level \ Risk | `low` | `medium` | `high` | `critical` |
|---|---|---|---|---|
| `supervised` | `require_approval` | `require_approval` | `require_approval` | `deny` |
| `assisted` | `allow` (if not prohibited autonomous) | `require_approval` | `require_approval` | `deny` |
| `autonomous` | `allow` (if not prohibited autonomous) | `allow` (if not prohibited autonomous) | `require_approval` | `deny` |

9. **Canonical Action Binding:** Compute SHA-256 `action_hash` over `(schema_version=1, user_id, execution_id, tool_name, tool_version, resolved_target, device_id, workspace_id, input_hash, risk_class)`.
10. **Immutable Persistence:** Persist `policy_decisions` row with audit-safe snapshot (zero raw input arguments) and `policy.evaluated` audit event.

---

## 5. Human Approval Lifecycle (M3-D)

Implemented in `apps/backend/src/atlas/approvals/` (`hashing.py`, `service.py`, `schemas.py`):
- **D4 Strict Authorization:**
  - `POST /approvals/{id}/approve` and `POST /approvals/{id}/reject` strictly enforce `approval.user_id == auth.user.id` (`APPROVAL_OWNER_REQUIRED`), mirrored at the database layer by `ck_approvals_owner_only_decision` and `fk_approvals_decided_by_user`. Unauthorized attempts write both an `AuditLog` (`denied`) and a `SecurityEventRecorder` entry.
  - `POST /approvals/{id}/cancel` allows the owner (`approvals:decide:own`) or `SUPER_ADMIN` (`approvals:cancel:any`, strictly on `pending` approvals).
- **Canonical Lock Ordering:** Mutations acquire `pg_advisory_xact_lock` on `execution_id` and lock `executions` before `approvals` (`Execution -> Approval`), preventing deadlocks under concurrent approve/reject/cancel/consume/sweeper operations.
- **Anti-Replay & Integrity Verification:** `ApprovalService.consume_for_execution` verifies `consumed_at IS NULL` (recording `approval.replay_detected` critical security events on replay), checks `status == "approved"`, verifies `now < expires_at`, recomputes `compute_execution_action_hash(execution)` using `hmac.compare_digest`, sets `consumed_at` and `consumed_by_attempt`, and relies on `uq_approvals_execution_consumed_attempt` at commit time.
- **Expiry & Re-Approval:** Background ARQ cron job `expire_approvals_job` (minute tick `second=0`) sweeps overdue `pending` and unconsumed `approved` rows in batches (`FOR UPDATE SKIP LOCKED`), transitioning both the approval and its execution to `expired`. Expired executions can request a new `pending` approval (`request_sequence + 1`) via `POST /executions/{id}/reapproval`.

---

## 6. Desktop Execution Bridge & Electron Security (M3-E & D3)

### Backend WebSocket Protocol (`/api/v1/ws/bridge`)
- **Outbound-Only Architecture:** Desktop initiates connection to `/api/v1/ws/bridge`; browser `Origin` headers are rejected (`4003`); `wss://` is required whenever `BRIDGE_REQUIRE_WSS=true` (default in `staging`/`production`, also enforced in packaged Electron builds).
- **Two-Stage Cryptographic Handshake:**
  1. Authenticated desktop obtains an opaque, 30-second single-use ticket via `POST /api/v1/bridge/ticket` (main-process only; excluded from Electron renderer IPC allowlist).
  2. WS client sends `auth.init` (`ticket`), backend atomically consumes via Redis `GETDEL`, verifies active user/session/device, and returns `auth.challenge` (`nonce`).
  3. Client signs canonical Ed25519 message `atlas-bridge-auth-v1|{nonce}|{device_id}|{sha256(ticket)}` using its OS `safeStorage`-encrypted keypair and responds with `auth.response` (`correlation_id` parity enforced).
  4. Backend replies `auth.ok`, transitions `Device.status = "online"`, sets Redis `bridge:online:{device_id}` TTL `45s`, and pumps `exec.request`/`exec.cancel` frames across workers via Redis pub/sub (`bridge:dispatch:{device_id}` / `bridge:reply:{device_id}:{correlation_id}`).
- **Bounded Framing & Disconnect Cleanup:** Maximum frame size `262,144` bytes; `finally:` shielded by `anyio.CancelScope(shield=True)` guarantees `Device.status` returns to `offline` and fails in-flight local executions with `LOCAL_DEVICE_OFFLINE` (zero silent fallback).

### Electron Main, Preload & Renderer Controls
- **Isolation Invariants:** `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`, CSP `connect-src 'none'`, zero cookies, strict pre/post-normalization IPC path validation (`apps/desktop/src/main/window-security.ts`), and `assertTrustedSender(event.senderFrame?.url)` on every `ipcMain` handler.
- **Workspace Containment (`WorkspaceRegistry`):** Top-down `fs.lstat` segment walk rejects path traversal, UNC paths, Windows reserved names (`CON`, `PRN`, `NUL`, `COM*`, `LPT*`), alternate data streams, dangling/escaping symlinks, symlinks on writes, `.env*`, `.npmrc`, `.netrc`, SSH keys/`.ssh`, and sensitive `.git/{config,hooks,credentials}` internals at any depth.
- **Minimal D3 Bridge & Workspace Controls (`apps/desktop/src/renderer/src/App.tsx` & `bridge-controller.ts`):**
  - Displays live connection state (`disconnected`, `connecting`, `authenticating`, `connected`, `reconnecting`, `error`), device ID prefix, timestamps, active execution counter, and error banner via `onStatusChange` push subscription.
  - Connect/Disconnect controls (plus automatic bridge teardown on Sign Out and Electron `before-quit`).
  - Workspace access-mode selector (`read_only` default or explicit `read_write` opt-in), native OS directory picker (`atlas:workspace-pick-directory`), backend sync (`POST /workspaces`) with **atomic local rollback** (`atlas:workspace-remove-local`) on failure, and workspace removal (`DELETE /workspaces/{id}` + local eviction).

---

## 7. Isolated Docker Sandbox Workers (M3-F)

Docker images defined in `infra/sandbox/Dockerfile.python` (`atlas-sandbox-python:m3`, based on `python:3.13-slim`) and `infra/sandbox/Dockerfile.terminal` (`atlas-sandbox-terminal:m3`, based on `alpine:3.21`):
- **Execution Flags (`build_docker_run_args`):**
  - `--rm --init -i`
  - `--user 65534:65534` (non-root `nobody`)
  - `--read-only` root filesystem
  - `--network none` (zero external/host network interfaces beyond loopback)
  - `--cap-drop ALL --security-opt no-new-privileges:true`
  - `--pids-limit 64`, `--memory 256m`, `--memory-swap 256m`, `--cpus 0.5`
  - Bounded `noexec,nosuid,nodev` tmpfs mounts on `/tmp` and `/workspace` (`uid=65534,gid=65534`)
  - Managed labels `atlas.managed=true` and `atlas.execution_id=<uuid>` (no host bind mounts ever attached).
- **Python Runner Hardening:** `python -I /opt/atlas/python_runner.py` runs in Python isolated mode (`sys.flags.isolated == 1`), verifies code, stdout/stderr limits, and collects generated files with SHA-256 verification.
- **Timeout & Cleanup:** Exceeding `timeout_seconds` executes `docker rm -f <container_name>` and raises `ExecutionTimeoutError`. Missing images or daemon unavailability raise `SandboxUnavailableError` cleanly.

---

## 8. Database Schema & RBAC (`0003_m3_tools_execution_engine`)

Migration `apps/backend/alembic/versions/0003_m3_tools_execution_engine.py` (`down_revision = "0002_m2_rbac_user_management"`) adds **8 tables** (total schema: **21 tables**) and seeds **15 M3 permissions** (total seeded permissions: **35**):

| Table | Purpose | Key Constraints / Indexes |
|---|---|---|
| `tool_definitions` | Persisted versioned tool catalog | `UNIQUE(name, version)` (`uq_tool_definitions_name_version`) |
| `devices` | Enrolled desktop Ed25519 bridge devices | `UNIQUE(id, user_id)`, `UNIQUE(user_id, key_fingerprint)` |
| `user_workspaces` | Authorized local workspace bindings | Composite FK `(device_id, user_id) -> devices`, `UNIQUE(id, user_id, device_id)`, `UNIQUE(user_id, device_id, root_path_hash)` |
| `executions` | Authoritative execution records & encrypted inputs | `ck_executions_workspace_requires_device`, `ck_executions_input_present_or_purged`, composite device/workspace FKs, `UNIQUE(id, user_id)`, `UNIQUE(user_id, idempotency_key)` |
| `policy_decisions` | Immutable 10-step evaluation logs | Composite FK `(execution_id, user_id) -> executions` (`ON DELETE CASCADE`) |
| `approvals` | Human approval requests & consumption state | `ck_approvals_owner_only_decision`, `ck_approvals_consumed_requires_approved`, partial unique indexes for one `pending` & one unconsumed `approved` row per execution |
| `tool_invocations` | Per-attempt invocation telemetry | Composite FK `(execution_id, user_id) -> executions` |
| `execution_artifacts` | Content-addressed output artifact metadata | Composite FK `(execution_id, user_id) -> executions` |

### M3 RBAC Permissions Seeded (+15, Total 35)
- `USER` (+10): `tools:read`, `tools:execute`, `executions:read:own`, `executions:cancel:own`, `approvals:read:own`, `approvals:decide:own`, `devices:manage:own`, `workspaces:manage:own`, `artifacts:read:own`, `bridge:connect:own`
- `ADMIN` (+3): `executions:read:any`, `approvals:read:any`, `tools:manage`
- `SUPER_ADMIN` (+2): `approvals:cancel:any`, `sandbox:manage`

---

## 9. REST & WebSocket API Reference (`/api/v1`)

| Method | Path | Permission | Purpose |
|---|---|---|---|
| `GET` | `/tools` | `tools:read` | List registered tools (`category`, `enabled_only` filters) |
| `GET` | `/tools/{name}` | `tools:read` | Fetch tool schema & metadata (`?version=`) |
| `PATCH` | `/tools/{name}/{version}` | `tools:manage` | Enable or disable a tool version |
| `POST` | `/executions` | `tools:execute` | Validate, encrypt, policy-evaluate, persist & enqueue/hold execution |
| `GET` | `/executions` | `executions:read:own` (`:any` for admin filter) | List paginated executions |
| `GET` | `/executions/{id}` | `executions:read:own` / `:any` | Retrieve execution detail, invocations, artifacts, policy decisions, approvals |
| `POST` | `/executions/{id}/cancel` | `executions:cancel:own` | Cancel pending/queued/running execution & notify bridge if local |
| `POST` | `/executions/{id}/retry` | `tools:execute` | Re-evaluate and re-run eligible `failed`/`timed_out` execution |
| `POST` | `/executions/{id}/reapproval` | `approvals:decide:own` | Request fresh approval after `expired` approval |
| `GET` | `/executions/{id}/artifacts` | `artifacts:read:own` | List owner's execution artifacts |
| `GET` | `/executions/{id}/artifacts/{artifact_id}` | `artifacts:read:own` | Download artifact verified against stored SHA-256 |
| `GET` | `/approvals` | `approvals:read:own` / `:any` | List paginated approvals |
| `GET` | `/approvals/{id}` | `approvals:read:own` / `:any` | Retrieve single approval record |
| `POST` | `/approvals/{id}/approve` | `approvals:decide:own` (owner-only) | Verify optional `expected_action_hash`, approve, enqueue ARQ job |
| `POST` | `/approvals/{id}/reject` | `approvals:decide:own` (owner-only) | Reject pending approval -> execution `denied` |
| `POST` | `/approvals/{id}/cancel` | `approvals:decide:own` or `approvals:cancel:any` | Cancel pending approval (owner or `SUPER_ADMIN` only) |
| `POST` | `/devices` | `devices:manage:own` | Enroll Ed25519 desktop device |
| `GET` | `/devices` | `devices:manage:own` | List user's enrolled devices |
| `POST` | `/devices/{id}/revoke` | `devices:manage:own` | Revoke device & force WS disconnect via Redis pub/sub |
| `POST` | `/workspaces` | `workspaces:manage:own` | Register device-bound workspace (`read_only` / `read_write`) |
| `GET` | `/workspaces` | `workspaces:manage:own` | List active user workspaces |
| `DELETE` | `/workspaces/{id}` | `workspaces:manage:own` | Deactivate workspace authorization |
| `POST` | `/bridge/ticket` | `bridge:connect:own` | Issue 30s single-use WebSocket handshake ticket |
| `WS` | `/ws/bridge` | Ticket + Ed25519 signature | Outbound desktop execution bridge channel |

---

## 10. Operational Setup & Sandbox Image Build

1. **Required Staging/Production Secret:** Set `EXECUTION_INPUT_ENCRYPTION_KEY` to a dedicated `>=32`-character high-entropy secret. Backend startup fails closed in `staging` or `production` if missing or shorter than 32 characters.
2. **Build Local Sandbox Images:**
   In TLS-proxied Docker Desktop environments where `docker build` cannot verify proxy-reencrypted base pulls directly via BuildKit Go TLS, pull base images through the Docker daemon first and build with `--pull=false`:
   ```powershell
   docker pull python:3.13-slim
   docker pull alpine:3.21
   docker build --pull=false -t atlas-sandbox-python:m3 -f infra/sandbox/Dockerfile.python .
   docker build --pull=false -t atlas-sandbox-terminal:m3 -f infra/sandbox/Dockerfile.terminal .
   ```
3. **Start the ARQ Execution Worker:**
   ```powershell
   uv run --directory apps/backend arq atlas.workers.settings.WorkerSettings
   ```

---

## 11. Observed Verification Results (Wave 0–Wave 3)

| Check | Scope | Command | Result |
|---|---|---|---|
| Backend Lint | All `src/` and `tests/` | `uv run --directory apps/backend ruff check src tests` | Exit `0` (`All checks passed!`) |
| Schema Parity | PostgreSQL 17 vs ORM | `uv run --directory apps/backend alembic check` | Exit `0` (`No new upgrade operations detected.`) |
| Full Backend Suite | Unit, API, PG17, Redis, ARQ, Live Gemini (`gemini-3.5-flash-lite`), Docker Sandbox, Migrations | `uv run --directory apps/backend pytest -v` | Exit `0` (`113 passed, 0 failed, 0 skipped` in `41.58s`) |
| TypeScript Workspace | `@atlas/shared-types`, `@atlas/web`, `@atlas/desktop` | `pnpm -r typecheck` | Exit `0` |
| Web Unit & Build | `@atlas/web` Vitest + Next.js 15 production build | `pnpm test:web`, `pnpm build:web` | `4 files, 17 passed` / Build exit `0` (`14/14` pages) |
| Desktop Unit & Build | `@atlas/desktop` Vitest + Electron-Vite production build | `pnpm test:desktop`, `pnpm build:desktop` | `6 files, 28 passed` / Build exit `0` |
| Packaged Electron E2E | Windows `ATLAS Desktop.exe` + live FastAPI + PG17 + Redis | `pnpm --filter @atlas/desktop package:dir`, `pnpm test:e2e:desktop` | Exit `0` (`[PASS] Packaged Windows Electron E2E passed`) |
| Sandbox Container Cleanup | Managed Docker containers after runs | `docker ps -aq --filter "label=atlas.managed=true"` | `0` containers |

---

## 12. Known Limitations & Explicitly Deferred Milestones

- **Blueprint M2 (Intelligence & Planning):** Autonomous multi-step DAG planner, task engine, and agent registry remain deferred; M3 persists nullable `task_id`, `step_id`, and `agent_version_id` on `executions` for seamless future binding.
- **Blueprint M4 (Memory & Knowledge):** Episodic/semantic memory pipelines and pgvector retrieval remain out of scope for M3.
- **Blueprint M5 (Full Web Approval Center & Dashboard):** Web dashboard Approval Center and real-time task/execution UI are deferred to M5 (`D3`); all backend REST/WS primitives and minimal Electron desktop bridge controls are complete in M3.
- **Optional External Adapters (`web.search` / `browser.fetch`):** `WEB_SEARCH_PROVIDER` and `BROWSER_DRIVER` default to `"none"` and fail closed cleanly when unconfigured (`D2`); external vendor adapters (`brave`, `serper`, `tavily`, `playwright`) can be wired behind the existing tool interfaces without schema or policy changes.
