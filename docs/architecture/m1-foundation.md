# ATLAS M1 — Foundation Architecture & Verification Specification

**Status:** M1 Remediated & Verified (Live Docker PostgreSQL 17 + pgvector + Redis + ARQ + HTTP smoke verified; live external Gemini/Resend/Google API calls outstanding pending credentials)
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
- **Email/Password Auth:** `POST /auth/register`, `POST /auth/login`, `POST /auth/refresh`, `POST /auth/logout`, `POST /auth/logout-all`, `GET /auth/me`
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
- **Production Config Guards:** `Settings.validate_production_security` rejects default/short `JWT_SECRET_KEY`, `COOKIE_SECURE=false`, wildcard CORS origins, and missing `RESEND_API_KEY` when `APP_ENV` is `staging` or `production`.
- **Token Hygiene:** Refresh, verification, and reset tokens are cryptographically random (`secrets.token_urlsafe(32)`) and stored only as SHA-256 digests.
- **Reuse Detection & Concurrency:** Refresh rotation uses row-level locking (`.with_for_update()`); replaying a rotated/revoked refresh token immediately revokes every session in the same `family_id`, logs `auth.refresh_token_reuse`, and dispatches a best-effort security alert email without masking `401 TOKEN_REUSE_DETECTED`.
- **Immediate Access Revocation:** Protected routes validate both JWT signature/expiry AND active unrevoked `user_sessions` row in DB.
- **Google OAuth Safety:** Single-use Redis `state` + `nonce` + S256 PKCE (`600s` TTL), non-blocking `asyncio.to_thread` ID-token verification, rejection of unverified Google emails, and blocking automatic linking to an existing unverified local account (`409 OAUTH_ACCOUNT_LINK_REQUIRED`).
- **Rate Limiting, Proxy Trust & Lockout:** Redis fixed-window rate limits keyed by both verified client IP (honoring `X-Forwarded-For` only from `TRUSTED_PROXY_IPS`) and keyed-HMAC normalized email identifiers (`RATE_LIMIT_HMAC_KEY`), plus atomic 5-failure account lockout (`15m`).
- **Distinct Web vs. Desktop Auth Flows:**
  - **Web (`apps/web`):** Keeps short-lived `access_token` in React memory only (zero `localStorage` tokens), relies on the backend-issued `HttpOnly` refresh cookie + `X-CSRF-Token` double-submit header for silent `/auth/refresh` and `/auth/logout`.
  - **Desktop (`apps/desktop`):** Routes renderer API requests through a hardened main-process IPC proxy (`atlas:api-request`) enforcing method/path/header/body-size (`64 KiB`)/timeout (`10 s`) allowlists, zero browser cookies (`credentials: "omit"`), explicit Bearer + JSON `refresh_token` in memory only, `will-navigate` locking, and `contextIsolation` + `sandbox`.
- **Email Fault Tolerance & Backend-Only Secrets:** `RESEND_API_KEY`, `GEMINI_API_KEY`, `GOOGLE_CLIENT_SECRET`, and `JWT_SECRET_KEY` remain backend-only. Post-commit transactional/security emails use bounded retries (`_send_email_best_effort`) and structured error logging so transient email outages never mask committed auth/security operations.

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

## 7. Verification Status

Latest verified post-remediation run (2026-12-13, with Docker Desktop + WSL2 running):

- **Alembic ORM Parity (`uv run --directory apps/backend alembic check`):** Exited `0` (`No new upgrade operations detected.`).
- **PostgreSQL & Redis Infrastructure (`docker compose -f infra/docker-compose.yml up -d --wait`):** `atlas-postgres` (`pgvector/pgvector:pg17`, `0.0.0.0:5433->5432/tcp`, preserving `infra_atlas_pg_data`) and `atlas-redis` (`redis:7-alpine`, `0.0.0.0:6379->6379/tcp`) healthy.
- **Live Schema & `pgvector` Verification:** All 6 M1 tables (`users`, `user_sessions`, `email_verification_tokens`, `password_reset_tokens`, `oauth_identities`, `audit_logs`) + `alembic_version` and 21 indexes/constraints verified at revision `0001_m1_foundation_auth`; `vector` `1.0.0` confirmed available and loadable inside a rolled-back transaction.
- **Backend Lint (`uv run --directory apps/backend ruff check src tests`):** Passed (`All checks passed!`).
- **Backend Tests (`uv run --directory apps/backend pytest -v`):** **38 passed, 1 skipped** — covering unit security/config/GoogleOAuthClient/Resend/Mock+Gemini adapter tests, API auth/edge-case/CSRF/HMAC-rate-limit/email-retry tests, SQLite Alembic round-trip, and **4 live Docker integration tests** (PostgreSQL 17 + `pgvector`, Redis + `RateLimiter`, `/api/v1/ready` + auth lifecycle, and live ARQ `health_ping_job` execution against `atlas-redis`).
- **Live HTTP Runtime Smoke Check (`uvicorn atlas.main:app` on `127.0.0.1:8000`):** Verified `GET /api/v1/health` (`200`), `GET /api/v1/ready` (`200`), Web `HttpOnly` cookie + `X-CSRF-Token` refresh/logout (`403` without CSRF, `200` with CSRF), and Desktop non-cookie Bearer + body `refresh_token` flow (`200`), with synthetic test records cleaned up afterwards.
- **Workspace Typecheck (`pnpm -r typecheck`):** Passed (`@atlas/shared-types`, `@atlas/web`, `@atlas/desktop`).
- **Web Tests & Build (`pnpm --filter @atlas/web test` & `build`):** **4 passed** (Vitest, including `X-CSRF-Token`, HTTP 503 `/ready` diagnostics, and `unlinkOAuthIdentity`) + Next.js 15 production build succeeded (8 static routes).
- **Desktop Tests & Build (`pnpm --filter @atlas/desktop test` & `build`):** **5 passed** (Vitest, including `will-navigate` lock and IPC `validateApiRequest` allowlists) + `electron-vite` build succeeded (`main`, `preload`, `renderer`).
- **Outstanding External API Verification:**
  - `test_gemini_live_structured_output` was **skipped** because `GEMINI_API_KEY` is unset; live Gemini structured output against Google's API remains outstanding until a key is supplied.
  - Live `ResendEmailProvider` delivery and live Google OAuth browser sign-in remain unverified externally until `RESEND_API_KEY`, `GOOGLE_CLIENT_ID`, and `GOOGLE_CLIENT_SECRET` are configured (both are verified via mocked HTTP transports/verifiers).
