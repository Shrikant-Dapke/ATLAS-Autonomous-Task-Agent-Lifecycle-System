# ATLAS Milestone 2 — Authentication, RBAC & User Management

**Status:** Implemented & Live-Verified (Backend Lint, Unit, API, Live Docker PostgreSQL 17 & Redis Integration, Concurrency, Migration Upgrade/Downgrade, Workspace Typecheck, Web/Desktop Tests & Builds, and Playwright Chromium E2E Passed)
**Primary Reference:** [ATLAS_TECHNICAL_BLUEPRINT.md](../ATLAS_TECHNICAL_BLUEPRINT.md)
**Prior Milestone:** [m1-foundation.md](m1-foundation.md)

---

## 1. Scope & Architecture Decisions

Milestone 2 builds upon the M1 foundation (and remediates M1 security audit findings) to deliver a complete authentication, Google OAuth, user management, and scalable Role-Based Access Control (RBAC) platform across the FastAPI modular monolith, Next.js web application, and Electron desktop shell.

### Key Architectural Decisions

1. **Authoritative DB-Backed RBAC (`SUPER_ADMIN`, `ADMIN`, `USER`):**
   - Roles and permissions are stored in PostgreSQL (`roles`, `permissions`, `role_permissions`, `user_roles`) and mirrored by a centralized source of truth in `apps/backend/src/atlas/rbac/permissions.py`.
   - `AuthContext` resolves `roles` and `permissions` directly from the database on every authenticated request via `RBACService.get_user_roles_and_permissions`, ensuring role promotions, demotions, suspensions, and revocations take effect immediately without waiting for short-lived JWT expiry.
   - Endpoints use centralized FastAPI dependencies (`require_permissions(...)`, `require_roles(...)`, `assert_resource_owner_or_permission(...)`) instead of duplicating authorization checks inside route handlers.
2. **Privilege Hierarchy & Last-Super-Admin Protection:**
   - `ROLE_RANK` establishes strict privilege ordering (`USER=10 < ADMIN=50 < SUPER_ADMIN=100`).
   - `ADMIN` users may manage `USER` accounts (`users:list`, `users:read`, `users:update_status`, `users:revoke_sessions`, `roles:read`, `audit:read`), but `can_manage_target` blocks `ADMIN` from modifying themselves, peer `ADMIN`s, or `SUPER_ADMIN` accounts (`403 ROLE_HIERARCHY_VIOLATION`), and `ADMIN` lacks `users:manage_roles` and `users:delete`.
   - `SUPER_ADMIN` holds full platform permissions, while transactional locks (`RBACService.count_active_super_admins(db, for_update=True)`) prevent demoting, deactivating, or deleting the final active `SUPER_ADMIN` (`409 LAST_SUPER_ADMIN_PROTECTED`).
3. **Out-of-Band Role Bootstrap (Zero Self-Signup Escalation):**
   - All self-service registrations (`/auth/register`, `/auth/desktop/register`, Google OAuth new-user creation) assign strictly the `USER` role.
   - `RegisterRequest`, `LoginRequest`, `ResetPasswordRequest`, `ChangePasswordRequest`, and all M2 mutating request schemas enforce `ConfigDict(extra="forbid")`, rejecting mass-assignment attempts (e.g., `roles: ["SUPER_ADMIN"]`) with `422 VALIDATION_ERROR`.
   - Operators promote initial administrators out-of-band via `uv run --directory apps/backend python -m atlas.rbac.bootstrap --email <email> --role SUPER_ADMIN`.
4. **Channel Isolation Preserved:**
   - Web continues using same-origin Next.js `/api/v1` rewrites, `HttpOnly` refresh cookies (`path=/api/v1/auth`), `X-CSRF-Token` double-submit validation, and memory-only React state for short-lived access tokens.
   - Electron desktop continues routing all API calls through the main-process IPC proxy with `/api/v1/auth/desktop/*` and zero cookies.

---

## 2. Database Schema & Migration (`0002_m2_rbac_user_management`)

Migration `apps/backend/alembic/versions/0002_m2_rbac_user_management.py` (`down_revision = "0001_m1_foundation_auth"`) extends `users` and adds 7 M2 tables (bringing the total schema to **13 tables**), compatible with both PostgreSQL 17 and SQLite:

### `users` Table Extensions
| Column | Type | Default | Purpose |
|---|---|---|---|
| `account_status` | `TEXT` (`NOT NULL`) | `'active'` | Lifecycle state: `active`, `deactivated`, `suspended`, `pending_deletion`, `deleted` |
| `bio` | `TEXT` | `NULL` | User biography (max 500 chars) |
| `timezone` | `TEXT` (`NOT NULL`) | `'UTC'` | Validated IANA timezone |
| `locale` | `TEXT` (`NOT NULL`) | `'en-US'` | Validated BCP-47 locale |
| `deactivated_at` | `TIMESTAMPTZ` | `NULL` | Timestamp of deactivation |
| `deletion_requested_at` | `TIMESTAMPTZ` | `NULL` | Timestamp when deletion was requested |
| `deletion_scheduled_for` | `TIMESTAMPTZ` | `NULL` | Scheduled permanent deletion timestamp (+30 days) |
| `deleted_at` | `TIMESTAMPTZ` | `NULL` | Timestamp when immediate/final anonymization completed |

Index added: `idx_users_account_status` on `users(account_status)`.

### New M2 Tables
| Table | Purpose | Key Constraints & Indexes |
|---|---|---|
| `roles` | System & extensible roles (`SUPER_ADMIN`, `ADMIN`, `USER`) | `UNIQUE(name)` |
| `permissions` | Fine-grained capability codes (`resource:action[:scope]`) | `UNIQUE(code)` |
| `role_permissions` | Many-to-many role-to-permission mapping | Composite PK `(role_id, permission_id)`, `ON DELETE CASCADE` |
| `user_roles` | User-to-role assignments with `assigned_by` audit link | `UNIQUE(user_id, role_id)` (`uq_user_roles_user_role`), `idx_user_roles_user_id`, `idx_user_roles_role_id` |
| `user_credentials` | Password algorithm metadata, rotation timestamp, MFA readiness | `UNIQUE(user_id)`, `idx_user_credentials_user_id`, `ON DELETE CASCADE` |
| `user_preferences` | Theme, notification toggles, autonomy & execution defaults | `UNIQUE(user_id)`, `idx_user_preferences_user_id`, `ON DELETE CASCADE` |
| `account_security_events` | User-visible security timeline (`info`, `warning`, `critical`) | `idx_security_events_user_created`, `idx_security_events_type`, `ON DELETE CASCADE` |

Migration `0002` deterministically seeds the 3 system roles and 20 permissions using UUIDv5 IDs and backfills any pre-existing M1 `users` rows with the `USER` role, `user_credentials`, and `user_preferences`. `downgrade()` uses `op.batch_alter_table("users")` so full `upgrade -> downgrade -> upgrade` roundtrips execute cleanly on both PostgreSQL and SQLite.

---

## 3. RBAC Permission Model

| Role | Rank | Included Permissions |
|---|---|---|
| `USER` | 10 | `profile:read:own`, `profile:update:own`, `settings:read:own`, `settings:update:own`, `sessions:read:own`, `sessions:revoke:own`, `security_events:read:own`, `account:deactivate:own`, `account:delete:own` |
| `ADMIN` | 50 | All `USER` permissions + `users:list`, `users:read`, `users:update_status`, `users:revoke_sessions`, `roles:read`, `audit:read`, `security_events:read:any` |
| `SUPER_ADMIN` | 100 | All `ADMIN` permissions + `users:manage_roles`, `users:delete`, `roles:manage`, `system:manage` |

---

## 4. API Contracts (`/api/v1`)

All endpoints return JSON payloads wrapped on failure in the standard Section 14 error envelope (`error.code`, `error.message`, `error.request_id`, `error.details`).

### Authentication & OAuth (`/api/v1/auth`)
- `POST /auth/register`, `POST /auth/login`, `POST /auth/refresh`, `POST /auth/logout`, `POST /auth/logout-all`, `GET /auth/me`
- `POST /auth/desktop/register`, `POST /auth/desktop/login`, `POST /auth/desktop/refresh`, `POST /auth/desktop/logout`
- `POST /auth/verify-email`, `POST /auth/resend-verification`, `POST /auth/forgot-password`, `POST /auth/reset-password`, `POST /auth/change-password`
- `GET /auth/sessions` (`sessions:read:own`), `DELETE /auth/sessions/{session_id}` (`sessions:revoke:own`)
- `GET /auth/oauth/google/start`, `GET /auth/oauth/google/callback`, `GET /auth/oauth/identities`, `DELETE /auth/oauth/identities/{provider}`

### User Profile, Settings & Lifecycle (`/api/v1/users`)
| Method | Endpoint | Permission | Purpose |
|---|---|---|---|
| `GET` | `/users/me` | `profile:read:own` | Retrieve full profile, roles, and effective permissions |
| `PATCH` | `/users/me` | `profile:update:own` | Update `full_name`, `bio`, `avatar_url` (`http`/`https` only), `timezone`, `locale` |
| `GET` | `/users/me/preferences` | `settings:read:own` | Get notification, theme, and agent execution defaults |
| `PATCH` | `/users/me/preferences` | `settings:update:own` | Update account preferences |
| `GET` | `/users/me/security-events` | `security_events:read:own` | Paginated per-user security event log |
| `GET` | `/users/me/sessions` | `sessions:read:own` | List active and recent sessions |
| `DELETE` | `/users/me/sessions/{session_id}` | `sessions:revoke:own` | Revoke an owned session |
| `POST` | `/users/me/deactivate` | `account:deactivate:own` | Verify password (if set), deactivate account, revoke all sessions, clear cookies |
| `POST` | `/users/me/delete` | `account:delete:own` | Require `"DELETE MY ACCOUNT"` + password; schedule 30-day deletion or immediately anonymize PII |

### Administrative Management (`/api/v1/admin`)
| Method | Endpoint | Permission | Purpose |
|---|---|---|---|
| `GET` | `/admin/users` | `users:list` | Paginated user directory with `search`, `account_status`, and `role` filters |
| `GET` | `/admin/users/{user_id}` | `users:read` | Detailed user inspection (roles, active session count, OAuth providers) |
| `PATCH` | `/admin/users/{user_id}/status` | `users:update_status` | Activate, suspend, or deactivate a lower-ranked user; revokes sessions on disable |
| `PUT` | `/admin/users/{user_id}/roles` | `users:manage_roles` | Assign/replace roles (`SUPER_ADMIN` only, last-`SUPER_ADMIN` protected) |
| `POST` | `/admin/users/{user_id}/revoke-sessions` | `users:revoke_sessions` | Force-revoke all active sessions for a lower-ranked user |
| `DELETE` | `/admin/users/{user_id}` | `users:delete` | Anonymize and delete a lower-ranked user account (`SUPER_ADMIN` only) |
| `GET` | `/admin/roles` | `roles:read` | List system roles and mapped permissions |
| `GET` | `/admin/audit-logs` | `audit:read` | Paginated system audit trail with `user_id` and `action` filters |

---

## 5. Google OAuth Setup Instructions

1. In Google Cloud Console, create an **OAuth 2.0 Web Application** client.
2. Configure the Authorized Redirect URI:
   - Local development: `http://localhost:3000/auth/callback/google`
   - Production: `https://<your-domain>/auth/callback/google`
3. Set backend-only environment variables in `.env` (never expose `GOOGLE_CLIENT_SECRET` to Next.js `NEXT_PUBLIC_*` or Electron renderer):
   ```env
   GOOGLE_CLIENT_ID=<your-client-id>
   GOOGLE_CLIENT_SECRET=<your-client-secret>
   GOOGLE_REDIRECT_URI=http://localhost:3000/auth/callback/google
   ```
4. Ensure Redis is running (`oauth:google:state:<state>` stores PKCE `code_verifier`, `nonce`, browser cookie `binding_hash`, and optional `link_user_id`/`link_session_id` with 600s TTL).

---

## 6. Security Controls & Design Decisions

- **No Account Enumeration on Login:** `AuthService.login` runs Argon2id dummy verification for unknown emails and always checks the password before inspecting `is_active` / `account_status`. Wrong passwords against disabled accounts return `401 INVALID_CREDENTIALS`; deleted accounts always return `401 INVALID_CREDENTIALS`.
- **CSRF Double-Submit Strategy:**
  - Cookie-authenticated endpoints (`/auth/refresh`, `/auth/logout`) require `atlas_refresh_token` + `X-CSRF-Token`.
  - Bearer-authenticated cookie-clearing self-service mutations (`/users/me/deactivate`, `/users/me/delete`) enforce `enforce_csrf_if_cookie_present`, requiring `X-CSRF-Token` whenever browser `atlas_refresh_token` or `atlas_csrf_token` cookies are present while permitting cookie-free Bearer/Desktop IPC callers.
  - `/auth/logout-all` remains Bearer-authenticated and preserves M1 contract compatibility for Bearer-only API callers.
- **XSS & Open-Redirect Prevention:**
  - `UpdateProfileRequest.avatar_url` and Google OAuth `picture` enforce `http://` or `https://` schemes (rejecting `javascript:` and `data:` URIs).
  - Web `?next=` login redirects pass through `sanitizeNextPath` (`apps/web/src/lib/validation.ts`), permitting only relative single-slash paths without control characters.
- **Transport & Cache Headers:** `SecurityHeadersMiddleware` sets `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`, and `Cache-Control: no-store` / `Pragma: no-cache` on `/api/v1/auth`, `/api/v1/users`, and `/api/v1/admin`.
- **Token & Secret Hygiene:** Access tokens live strictly in React memory (`AuthProvider` / Electron renderer state); `localStorage` and `sessionStorage` are never used. `SENSITIVE_KEYS` in `atlas/core/logging.py` redacts 29 sensitive keys recursively.

---

## 7. Frontend Screens (`apps/web` & `apps/desktop`)

- **Web (`apps/web`, Next.js 15 App Router + Tailwind CSS v4):**
  - `/` (`src/app/page.tsx`): Backend liveness/readiness, quick Sign In / Register, active session summary, and navigation cards.
  - `/login`, `/register`, `/forgot-password`, `/reset-password`, `/verify-email`, `/auth/callback/google`: Full auth & recovery lifecycle with `PasswordStrengthIndicator`, validation, loading/error states, and Google OAuth error cleanup.
  - `/profile`: Profile editing, verification status & resend, role & permission badges, OAuth link/unlink, and paginated `account_security_events`.
  - `/settings`: Preferences management, Change/Set Password, and Danger Zone (Deactivate & Delete flows).
  - `/sessions`: Device/session inspection, per-session revocation, and Sign Out All Devices.
  - `/admin`: `ProtectedRoute` (`users:list`) user directory with search/status/role filters, status actions, session revocation, role assignment (`SUPER_ADMIN`), user deletion, RBAC matrix, and audit logs.
- **Desktop (`apps/desktop`):** Displays assigned RBAC role(s) alongside user verification status over the hardened IPC main-process proxy.

---

## 8. Verification & Known Limitations

### Live Failure Remediation Summary
Following the initial M2 verification pass against live Docker PostgreSQL 17 and Redis (`61 passed, 12 failed, 1 skipped`), three root causes were diagnosed and resolved:
1. **Live PostgreSQL Schema Lag (`column users.account_status does not exist`, 10 failures):** The running `atlas-postgres` container (`0.0.0.0:5433->5432/tcp`) was still at Alembic revision `0001_m1_foundation_auth` because Docker Desktop was offline during initial M2 implementation. Applied `alembic upgrade head` (`0001 -> 0002_m2_rbac_user_management`), verified `alembic check`, extended `tests/integration/test_postgres_redis_integration.py` to assert all 13 M1+M2 tables, 3 roles, and 20 permissions, and added `test_real_postgres_m1_to_m2_upgrade_and_clean_roundtrip` to prove `0001` (with seeded active/inactive M1 users) upgrades to `0002`, downgrades `0001 -> base`, and upgrades cleanly on an isolated temporary PostgreSQL database.
2. **Readiness Endpoint Global Singleton Leakage (`components.database.detail = null`, 1 failure):** `health.py`'s `ready()` and `check_database_health` / `check_redis_health` fell back to module-level global singletons (`_engine`, `_redis_client`) left populated by earlier in-process initialization when `app.state` held `None` or failing engines. Added `allow_global_fallback: bool = True` (set to `False` in `ready()`), enforced `"unavailable"` redaction on failing engines/Redis in `staging`/`production`, and added isolation + redaction regression coverage in `tests/unit/test_core.py` and `tests/api/test_health.py`.
3. **Frontend `AuthProvider` Mount Refresh Loop (`tests/e2e/web-auth.e2e.mjs:198` timeout):** In `apps/web/src/lib/auth-context.tsx`, `refreshUserData` listed `accessToken` in its `useCallback` dependencies and was referenced by the mount `useEffect`, causing every `register()`/`login()`/`logout()` token update to re-trigger mount silent refresh. Replaced with an `accessTokenRef` synchronized across auth transitions so the mount effect executes once.

### Observed Verification Scope
- **Backend Lint (`uv run --directory apps/backend ruff check src tests`):** Passed (`All checks passed!`).
- **Alembic Schema Check (`uv run --directory apps/backend alembic check`):** Passed (`No new upgrade operations detected.`).
- **Full Backend Suite (`uv run --directory apps/backend pytest -v`):** Passed against live Docker PostgreSQL 17 and Redis 7 (`tests/unit`, `tests/api`, `tests/integration/test_migrations.py`, `tests/integration/test_postgres_redis_integration.py`, `tests/integration/test_postgres_concurrency.py`); only `test_gemini_live_structured_output` is skipped when `GEMINI_API_KEY` is unset.
- **Workspace TypeScript Typecheck (`pnpm -r typecheck`):** Passed across `@atlas/shared-types`, `@atlas/web`, and `@atlas/desktop`.
- **Web & Desktop Tests (`pnpm --filter @atlas/web test`, `pnpm --filter @atlas/desktop test`):** Vitest suites passed across web and desktop workspaces.
- **Production Builds (`pnpm --filter @atlas/web build`, `pnpm --filter @atlas/desktop build`):** Both Next.js and Electron (`main`, `preload`, `renderer`) builds succeeded.
- **Live Browser E2E (`node tests/e2e/web-auth.e2e.mjs`):** Playwright Chromium E2E passed end-to-end against both Next.js dev and production start servers backed by live FastAPI, PostgreSQL 17, and Redis.
- **Independent Verification (`verifier` subagent):** Independent audit completed on M1/M2 implementation and live verification remediations.

### Remaining Limitations (Explicitly Disclosed)
1. **External Credentials Unset:** Live Gemini (`GEMINI_API_KEY`), live Resend (`RESEND_API_KEY`), and live Google OAuth (`GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET`) external network calls remain unverified without external credentials (`test_gemini_live_structured_output` skipped).
2. **Scheduled Deletion Purging:** Setting `pending_deletion` records `deletion_scheduled_for = now + 30 days`; automated background ARQ purge execution after 30 days is deferred to future scheduled-job implementation (immediate anonymization works synchronously via `immediate: true`).
3. **Packaged Desktop E2E:** Electron packaged `.exe` interactive E2E was verified in M1 Cycle 2.2; M2 desktop regression coverage relies on `@atlas/desktop` Vitest unit tests, TypeScript typecheck, and production bundle compilation.
