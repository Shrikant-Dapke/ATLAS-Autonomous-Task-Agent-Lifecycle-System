# ATLAS M1 — Foundation Architecture & Verification Specification

**Status:** M1 Remediated & Superseded by [M2 — Authentication & User Management](m2-auth-user-management.md) (M1 Cycle 2.2 live Docker PG/Redis, Playwright Chromium E2E, and packaged Electron `.exe` E2E verified on 2026-12-14; M1 security remediations and M2 live Docker PG/Redis/Playwright Chromium E2E verified on 2026-12-15)
**Primary Reference:** [ATLAS_TECHNICAL_BLUEPRINT.md](../ATLAS_TECHNICAL_BLUEPRINT.md)

## 1. M1 Scope & Architectural Decisions

Milestone 1 establishes the foundational monorepo, local reproducible infrastructure, database migration pipeline, Redis/ARQ bootstrap, complete authentication & security subsystem, transactional email abstraction, LLM provider interface, basic web/desktop shells, structured logging, and automated testing baseline.

### Approved M1 Decisions
1. **Infrastructure:** Docker Desktop with WSL2 running `infra/docker-compose.yml` (`pgvector/pgvector:pg17` mapped on host port `5433` to avoid colliding with native local PostgreSQL instances on `5432` + `redis:7-alpine` on `6379`).
2. **LLM Provider:** Provider-agnostic `LLMProvider` interface + `MockLLMProvider` + `GeminiAdapter` (`google-genai`), preserving clean extension points for `OllamaAdapter` and additional cloud providers.
3. **Authentication:** Short-lived JWT Bearer access tokens + DB-backed, SHA-256 hashed, rotating, revocable refresh tokens (`user_sessions`) with family-wide reuse detection, full email/password lifecycle, Google OAuth 2.0 (PKCE + state/nonce + safe linking), rate limiting, brute-force lockout, CSRF/cookie protection, and backend-only Resend transactional email abstraction.
4. **Database Scope:** M1 migrates only the 6 foundation tables (`users`, `user_sessions`, `email_verification_tokens`, `password_reset_tokens`, `oauth_identities`, `audit_logs`). M2–M4 tables and `pgvector` activation are deferred to their respective milestones.

## 2. Repository Structure

```text
ATLAS-Autonomous-Task-Agent-Lifecycle-System/
├── .gitignore
├── .env.example
├── package.json
├── pnpm-workspace.yaml
├── README.md
├── docs/
│   ├── ATLAS_TECHNICAL_BLUEPRINT.md
│   └── architecture/
│       └── m1-foundation.md
├── infra/
│   └── docker-compose.yml
├── packages/
│   └── shared-types/
├── tests/
│   └── e2e/              # Live Playwright Chromium (web) + packaged Windows Electron E2E suites
└── apps/
    ├── backend/          # Python 3.13 + FastAPI + SQLAlchemy 2 + Alembic + ARQ
    ├── web/              # Next.js + TypeScript + Tailwind + Vitest
    └── desktop/          # Electron + React + TypeScript + electron-vite + Vitest
```

## 3. M1 Database Schema (6 Foundation Tables)

| Table | Purpose | Key Constraints & Indexes |
|---|---|---|
| `users` | Account identity, email verification state, nullable Argon2id `password_hash`, lockout tracking | `UNIQUE(email)`, `idx_users_email` |
| `user_sessions` | Device/session metadata, hashed refresh tokens, rotation chain, family tracking | FK `user_id` CASCADE, self-FK `replaced_by_session_id`, `UNIQUE(refresh_token_hash)`, `idx_user_sessions_user_id`, `idx_user_sessions_family_id`, `idx_user_sessions_expires_at` |
| `email_verification_tokens` | Single-use SHA-256 hashed email verification tokens with expiration | FK `user_id` CASCADE, `UNIQUE(token_hash)`, `idx_email_verification_user_id` |
| `password_reset_tokens` | Single-use SHA-256 hashed password recovery tokens with expiration | FK `user_id` CASCADE, `UNIQUE(token_hash)`, `idx_password_reset_user_id` |
| `oauth_identities` | Linked OAuth provider identities (`google`, etc.) | FK `user_id` CASCADE, `UNIQUE(provider, provider_user_id)`, `idx_oauth_identities_user_id` |
| `audit_logs` | Immutable security/audit trail | FK `user_id` SET NULL, `idx_audit_logs_user_created`, `idx_audit_logs_action` |

## 4. M1 API Surface (`/api/v1`)

- **Health:** `GET /health`, `GET /ready`
- **Web Cookie Auth (`/api/v1/auth`):** `POST /auth/register`, `POST /auth/login`, `POST /auth/refresh`, `POST /auth/logout`, `POST /auth/logout-all`, `GET /auth/me` (returns `WebAuthResponse` — never emits raw `refresh_token` in JSON; `/auth/refresh` accepts `HttpOnly` cookie + `X-CSRF-Token` only)
- **Desktop IPC Token Auth (`/api/v1/auth/desktop`):** `POST /auth/desktop/register`, `POST /auth/desktop/login`, `POST /auth/desktop/refresh`, `POST /auth/desktop/logout` (returns `TokenPairResponse`, sets zero cookies, binds sessions with `auth_method="desktop_password"`, blocks browser forbidden headers `Origin`/`Sec-Fetch-Site`/`Sec-Fetch-Dest`/`Sec-Fetch-User`/`Cookie` with `403 DESKTOP_BROWSER_ORIGIN_FORBIDDEN`)
- **Verification & Recovery:** `POST /auth/verify-email`, `POST /auth/resend-verification`, `POST /auth/forgot-password`, `POST /auth/reset-password`, `POST /auth/change-password`
- **Sessions & Devices:** `GET /auth/sessions`, `DELETE /auth/sessions/{session_id}`
- **Google OAuth 2.0:** `GET /auth/oauth/google/start`, `GET /auth/oauth/google/callback`, `GET /auth/oauth/identities`, `DELETE /auth/oauth/identities/{provider}`

All errors conform to the standard error envelope:

```json
{
  "error": {
    "code": "STRING_CODE",
    "message": "Human readable message",
    "request_id": "uuid",
    "details": {}
  }
}
```

## 5. Security Controls

- **Password Hashing:** Argon2id (`argon2-cffi`), dummy hash verification on unknown user emails to prevent timing side-channels.
- **Production Config Guards & CORS Policy:** `Settings.validate_production_security` enforces allowed JWT algorithms (`HS256`/`HS384`/`HS512`), validates `TRUSTED_PROXY_IPS` CIDRs, enforces domain syntax on `COOKIE_DOMAIN`, requires all-or-none Google OAuth credentials, enforces `COOKIE_SECURE=true` whenever `COOKIE_SAMESITE=none`, rejects `"*"`/`"null"`/wildcard CORS origins, and in `staging`/`production` rejects default (including whitespace-padded)/short/low-entropy `JWT_SECRET_KEY`, `APP_DEBUG=true`, `RATE_LIMIT_ENABLED=false`, `RATE_LIMIT_FAIL_CLOSED=false`, plaintext `http://` CORS/`FRONTEND_URL`/`GOOGLE_REDIRECT_URI`, `COOKIE_SECURE=false`, missing/weak/reused (comparing trimmed `RATE_LIMIT_HMAC_KEY == secret_stripped`) `RATE_LIMIT_HMAC_KEY`, and missing `RESEND_API_KEY`. FastAPI `CORSMiddleware` restricts methods/headers explicitly (`allow_headers=["Authorization", "Content-Type", "X-CSRF-Token", "X-Request-ID"]`, excluding `X-ATLAS-Desktop-Client`, and `expose_headers=["X-Request-ID", "Retry-After"]`).
- **Token Hygiene, Global Lock Ordering & PostgreSQL Concurrency Safety:** Refresh, verification, and reset tokens are cryptographically random (`secrets.token_urlsafe(32)`) and stored only as SHA-256 digests. To eliminate AB-BA deadlocks, phantom session inserts, and stale SQLAlchemy 2.0 identity-map hydration after `READ COMMITTED` lock waits, auth mutations follow a documented three-level **Global Lock Ordering Hierarchy** with `.execution_options(populate_existing=True)` applied uniformly across `_lock_user` (`FOR NO KEY UPDATE`) and all `with_for_update()` queries: (1) `User` row lock via `FOR NO KEY UPDATE` (`_lock_user`, shared by `refresh`, `reset_password`, `change_password`, `verify_email`, `logout_all`, `oauth_google_callback` Branches 1/2/3, and `unlink_oauth_identity`), (2) PostgreSQL transaction-scoped per-family advisory lock (`pg_advisory_xact_lock(hashtextextended(:key, 0))` in `_acquire_family_lock`), and (3) leaf row `FOR UPDATE` (`UserSession`, `PasswordResetToken`, `EmailVerificationToken`, `OAuthIdentity`). All three `oauth_google_callback` linking/login branches serialize cleanly (`IntegrityError` -> `rollback()` -> `409 OAUTH_CONCURRENT_CONFLICT` in Branches 1/3/4, Level 1 + Level 3 locking with concurrent-deletion `409 OAUTH_CONCURRENT_CONFLICT` handling in Branch 2, and post-lock `is_active` + `email_verified` re-checks in Branch 3), and `unlink_oauth_identity` locks both `User` and `OAuthIdentity` rows to prevent `StaleDataError` or removing a passwordless account's final authentication method. Replaying a rotated/revoked refresh token immediately revokes every session in the same `family_id`, logs `auth.refresh_token_reuse`, and dispatches a best-effort security alert email without masking `401 TOKEN_REUSE_DETECTED`.
- **Immediate Access Revocation:** Protected routes validate both JWT signature/expiry AND active unrevoked `user_sessions` row in DB.
- **Google OAuth Safety:** Single-use Redis `state` (`getdel`) + `nonce` (`hmac.compare_digest`) + S256 PKCE (`600s` TTL) + browser-bound `HttpOnly; SameSite=Lax` `atlas_oauth_state` cookie (cleared on callback success, error, provider denial `?error=...`, `/logout`, and `/logout-all`) + `link_session_id` revocation and expiry (`SESSION_EXPIRED`) validation for authenticated linking. Non-blocking `asyncio.to_thread` ID-token verification uses `_BoundedGoogleRequest` (enforcing `<= 10.0s` socket timeout so worker threads cannot stall for default timeouts), maps `TransportError`/`RequestException` -> `503 OAUTH_PROVIDER_UNREACHABLE`, strictly checks `email_verified is True`, blocks automatic linking to unverified local accounts (`409 OAUTH_ACCOUNT_LINK_REQUIRED`), and declares `google-auth` + `requests` directly in `pyproject.toml`.
- **Atomic Rate Limiting, CIDR Proxy Trust & Lockout:** Redis clients configure `socket_connect_timeout=2.0` and `socket_timeout=2.0`. Redis fixed-window rate limits execute `SET nx ex` + `INCR` + `TTL` atomically in a transaction (`MULTI/EXEC`), failing closed (`503 RATE_LIMITER_UNAVAILABLE`) in `staging`/`production` on Redis outages. Client IP resolution trusts socket peers first, folds multi-line `X-Forwarded-For` headers via `getlist()`, matches `TRUSTED_PROXY_IPS` CIDRs (both IPv4 CIDRs and IPv4-mapped IPv6 CIDRs such as `::ffff:10.0.0.0/104`) against raw parsed addresses, and formats canonical normalized IPv4 output (`::ffff:x.x.x.x -> x.x.x.x`) right-to-left. Keys combine verified client IP and keyed-HMAC normalized email identifiers.
- **Strict Channel Isolation & Client Hardening:**
  - **Web (`apps/web`):** Uses Next.js same-origin `/api/v1/:path*` rewrite with host-only cookies by default, `clear_auth_cookies` with matching attributes, `WebAuthResponse` (no `refresh_token` in JSON), bounded-TTL React StrictMode deduplication (`auth-dedup.ts`), validated `/ready` responses (`isValidReadyResponse` guarding malformed HTTP `503` payloads), and an `isLoggingOut`-guarded logout flow retrying once only on HTTP `401`. Note: `ATLAS_INTERNAL_API_BASE_URL` in `next.config.ts` is evaluated at `next build` time when running `next start`.
  - **Desktop (`apps/desktop`):** Routes all renderer API calls exclusively through the main-process IPC proxy (`atlas:api-request`, renderer CSP `connect-src 'none'`, `!app.isPackaged`-gated `ELECTRON_RENDERER_URL` dev origin loading, `senderFrame` origin/file validation checking Windows drive case and non-Windows `file://` hostname parity, `will-navigate` + `will-redirect` locking, `256 KiB` response cap, `10 s` timeout, and dual pre/post-normalization validation rejecting traversal and ASCII control characters `[\u0000-\u001f\u007f]`). Uses dedicated `/api/v1/auth/desktop/*` endpoints, zero cookies, startup `useEffect` cleanup/error handling, and `performDesktopLogout` (single `401` refresh + retry and accurate error reporting without clearing user state silently on server failure).
  - **Trust Boundary Clarification:** `X-ATLAS-Desktop-Client: electron-ipc` is a **transport-identification header** injected exclusively by Electron's main process (disallowed from renderer headers), **NOT cryptographic proof/attestation** of a genuine Electron binary. Browser JavaScript isolation is enforced by rejecting browser-enforced forbidden headers (`Origin`, `Sec-Fetch-Site`, `Sec-Fetch-Dest`, `Sec-Fetch-User`, `Cookie` — while permitting `sec-fetch-mode: cors` emitted by Node/Electron `undici` `fetch`), CORS exclusion, and `auth_method` channel isolation.
- **Email Fault Tolerance & PII-Safe Logging:** `RESEND_API_KEY`, `GEMINI_API_KEY`, `GOOGLE_CLIENT_SECRET`, and `JWT_SECRET_KEY` remain backend-only. `ResendEmailProvider` marks permanent `4xx` rejections non-retryable while retrying `429`/`5xx`/network errors, validates JSON responses safely, uses keyed HMAC (`hmac_identifier`) via `create_email_provider`, and omits raw `response.text` from `resend_delivery_rejected` error logs; `_send_email_best_effort` catches unexpected provider exceptions cleanly so committed auth/security operations are never masked.

## 6. M1 Acceptance Criteria & Verification Matrix

| Area | Acceptance Criterion | Verification Method |
|---|---|---|
| Infrastructure | Docker Compose defines `pgvector/pgvector:pg17` (host port `5433`) + `redis:7-alpine` with healthchecks | `docker compose -f infra/docker-compose.yml up -d --wait` + `test_postgres_redis_integration.py` |
| Migrations | 6 M1 tables migrate up/down cleanly on PostgreSQL & SQLite | `alembic upgrade head` (`0001_m1_foundation_auth`) + `psql \dt` + `upgrade`/`downgrade`/`upgrade` test |
| Core & Logging | Request ID propagation, secret redaction, standard error envelope, `/health` & `/ready` | `tests/unit/test_core.py`, `tests/api/test_health.py` |
| Email (Resend) | `EmailProvider` abstraction, `ResendEmailProvider`, `InMemoryEmailProvider`, templates | `tests/unit/test_email_provider.py` (`httpx.MockTransport`) |
| Auth & Sessions | Register, verify, resend, login, refresh rotation, reuse detection, logout/all, sessions, recovery, change password, lockout, rate limit, CSRF | `tests/unit/test_security.py`, `tests/api/test_auth_password.py`, `tests/api/test_auth_sessions_security.py` |
| Google OAuth | PKCE + Redis state + safe linking + unlink guard | `tests/api/test_auth_google_oauth.py` |
| LLM Providers | `LLMProvider` ABC, `MockLLMProvider`, `GeminiAdapter` structured Pydantic output + error mapping | `tests/unit/test_providers.py` + optional `@pytest.mark.live_llm` |
| Web & Desktop | Both shells build, typecheck, test, and connect to backend `/api/v1` independently | `pnpm --filter @atlas/shared-types typecheck`, `pnpm --filter @atlas/web test && build`, `pnpm --filter @atlas/desktop test && build` |

## 7. Verification Status (Cycle 2.2 — M1 Held Pending Final Audit)

Latest Cycle 2.2 verification (2026-12-14, with Docker Desktop + WSL2 running):

- **Alembic ORM Parity (`uv run --directory apps/backend alembic check`):** Exited `0` (`No new upgrade operations detected.`, zero new migrations added beyond `0001_m1_foundation_auth`).
- **PostgreSQL & Redis Infrastructure (`docker compose -f infra/docker-compose.yml up -d`):** `atlas-postgres` (`pgvector/pgvector:pg17`, `0.0.0.0:5433->5432/tcp`, preserving existing data volume) and `atlas-redis` (`redis:7-alpine`, `0.0.0.0:6379->6379/tcp`) healthy.
- **Backend Lint (`uv run --directory apps/backend ruff check src tests`):** Passed (`All checks passed!`).
- **Backend Tests (`uv run --directory apps/backend pytest -v`):** **64 passed, 1 skipped**:
  - Unit tests (`test_config.py`, `test_security.py`, `test_rate_limit.py`, `test_email_provider.py`, `test_oauth_google_client.py`, `test_providers.py`, `test_core.py`, `test_worker_arq.py`), including multi-line `X-Forwarded-For` `getlist()`, IPv4-mapped IPv6 & `::ffff:10.0.0.0/104` CIDR matching, CORS preflight header allowlist + Redis timeout settings, `_BoundedGoogleRequest` (`<= 10.0s`) + `TransportError` mapping + strict `email_verified is True`, Resend keyed-HMAC / log-body redaction, and trimmed `RATE_LIMIT_HMAC_KEY == JWT_SECRET_KEY` rejection.
  - API tests (`test_health.py`, `test_auth_password.py`, `test_auth_google_oauth.py`, `test_auth_sessions_security.py`, `test_auth_edge_cases.py`), including provider `?error=...`/missing-param callback cookie clearing, revoked and expired (`401 SESSION_EXPIRED`) link-session rejection, and `/logout` + `/logout-all` clearing `atlas_oauth_state`.
  - Docker Integration & **Deterministic PostgreSQL-native Concurrency** (`test_postgres_redis_integration.py`, `test_postgres_concurrency.py`, `test_migrations.py`): 10 PG concurrency tests (`test_pg_deterministic_change_password_vs_reset_password_no_stale_override`, `test_pg_deterministic_oauth_branch2_login_vs_unlink_returns_409`, `test_pg_deterministic_refresh_vs_reset_password_no_surviving_sessions`, `test_pg_deterministic_family_advisory_lock_prevents_phantom_session`, `test_pg_deterministic_concurrent_oauth_linking_and_unlinking`, plus 5 core race tests) using `ContextVar` / `asyncio.Barrier` / `asyncio.Event` interleavings across independent `AsyncSession` transactions and asserting final PostgreSQL DB state, plus clean teardown (`SELECT count(*) FROM users` = `0`).
- **Live Browser E2E (`tests/e2e/web-auth.e2e.mjs`, Playwright Chromium):** Passed against BOTH live `next dev` (React StrictMode enabled) and live `next start`: host-only `HttpOnly` `atlas_refresh_token` (`domain: 127.0.0.1`), readable `atlas_csrf_token`, zero `localStorage`/`sessionStorage` tokens, single StrictMode mount refresh (`200`), subsequent refresh after `1500ms` cache expiry, browser JS `/api/v1/auth/desktop/login` rejection (`403 DESKTOP_BROWSER_ORIGIN_FORBIDDEN`), cookie cleanup on logout, and safe degradation on malformed HTTP `503` `/ready` payloads.
- **Packaged Windows Electron E2E (`tests/e2e/desktop-packaged.e2e.mjs`):** Built offline unpacked Windows binary (`apps/desktop/release/win-unpacked/ATLAS Desktop.exe`) with `!app.isPackaged`-gated dev URL and passed live `_electron.launch` verification: `file://` load with `connect-src 'none'`, `/health` & `/ready` + `/auth/desktop/login` + `/auth/desktop/refresh` + `/auth/desktop/logout` via IPC, encoded & `\t` control-char traversal rejection, spoofed transport header rejection, direct renderer `fetch()` blocked by CSP, zero session cookies, and `window.open` / navigation blocking.
- **Workspace Typecheck & Client Suites:** `pnpm -r typecheck` exited `0`; `pnpm --filter @atlas/web test` (**12 passed**) + `next build` exited `0`; `pnpm --filter @atlas/desktop test` (**10 passed**) + `electron-vite build` + `package:dir` exited `0`.
- **Skipped & Outstanding External API Verification:**
  - `test_gemini_live_structured_output` was **skipped** because `GEMINI_API_KEY` is unset; live Gemini structured output remains unverified until credentials are supplied.
  - Live `ResendEmailProvider` delivery and live Google OAuth browser sign-in remain unverified externally until `RESEND_API_KEY`, `GOOGLE_CLIENT_ID`, and `GOOGLE_CLIENT_SECRET` are configured.
- **Milestone Status:** **M1 Remediated (2026-12-15)** — High/medium findings remediated during Milestone 2 startup:
  - Fixed unauthenticated account-status enumeration in `AuthService.login` (constant-path password check precedes `is_active` / `account_status` check; wrong-password probes return `401 INVALID_CREDENTIALS`, deleted accounts return `401 INVALID_CREDENTIALS`).
  - Added Level 1 user row locks (`_lock_user`) in `resend_verification` and `forgot_password`, plus active-status and email-match guards in `verify_email`.
  - Added `RequestIDMiddleware` character/length validation (`^[A-Za-z0-9._-]{1,64}$`), `SecurityHeadersMiddleware` (`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`, and `Cache-Control: no-store` / `Pragma: no-cache` on `/api/v1/auth`, `/api/v1/users`, `/api/v1/admin`), `/ready` error detail sanitization (`"unavailable"`) in `staging`/`production`, and expanded structlog `SENSITIVE_KEYS` redaction.
  - Updated `apps/web/src/app/auth/callback/google/page.tsx` to invoke `/api/v1/auth/oauth/google/callback?error=...` on provider denial/cancellation so the `atlas_oauth_state` `HttpOnly` cookie is cleared.
  - Live PostgreSQL 17 migration (`0001 -> 0002`), Redis integration, PostgreSQL concurrency, `/ready` singleton isolation, and Playwright Chromium E2E verification completed on 2026-12-15; see [m2-auth-user-management.md](m2-auth-user-management.md) for current M2 verification status and external-credential scope.
