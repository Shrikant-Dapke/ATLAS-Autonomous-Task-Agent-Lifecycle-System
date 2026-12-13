# ATLAS M1 — Foundation Architecture & Verification Specification

**Status:** Implemented & Verified (Live Docker PostgreSQL 17 + pgvector + Redis verified)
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
- **Token Hygiene:** Refresh, verification, and reset tokens are cryptographically random (`secrets.token_urlsafe(32)`) and stored only as SHA-256 digests.
- **Reuse Detection:** Replaying a rotated/revoked refresh token immediately revokes every session in the same `family_id`, logs `auth.refresh_token_reuse`, and dispatches a security alert email.
- **Immediate Access Revocation:** Protected routes validate both JWT signature/expiry AND active unrevoked `user_sessions` row in DB.
- **Google OAuth Safety:** Single-use Redis `state` + `nonce` + S256 PKCE (`600s` TTL). Unverified Google emails are rejected; automatic linking to an existing unverified local account is blocked (`409 OAUTH_ACCOUNT_LINK_REQUIRED`).
- **Rate Limiting & Lockout:** Redis sliding/fixed window rate limits on auth endpoints + 5-failure account lockout (`15m`).
- **CSRF Protection:** Cookie-authenticated refresh/logout endpoints require matching `X-CSRF-Token` header against the `atlas_csrf_token` cookie when refresh token is not passed explicitly in JSON body.
- **Backend-Only Secrets:** `RESEND_API_KEY`, `GEMINI_API_KEY`, `GOOGLE_CLIENT_SECRET`, and `JWT_SECRET_KEY` are never exposed to `apps/web` or `apps/desktop`.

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

Latest verified run (2026-12-13, with Docker Desktop + WSL2 running):

- **PostgreSQL Port Collision Resolution:** Host Windows runs a native `postgresql-x64-18` service on port `5432`, which intercepted `localhost:5432` and caused `role "atlas" does not exist`. Remapped `atlas-postgres` host port to `5433:5432` in `infra/docker-compose.yml`, `.env.example`, and `Settings.database_url`, preserving existing volume `infra_atlas_pg_data` with zero data loss.
- **Docker Compose (`docker compose -f infra/docker-compose.yml up -d --wait`):** `atlas-postgres` (`pgvector/pgvector:pg17`, `0.0.0.0:5433->5432/tcp`) and `atlas-redis` (`redis:7-alpine`, `0.0.0.0:6379->6379/tcp`) healthy; persistent volume `infra_atlas_pg_data` intact.
- **Alembic Live Migration (`uv run --directory apps/backend alembic upgrade head`):** Passed cleanly (`0001_m1_foundation_auth (head)`).
- **Live Schema & `pgvector` Verification (`psql -U atlas -d atlas`):** Confirmed all 6 M1 tables (`users`, `user_sessions`, `email_verification_tokens`, `password_reset_tokens`, `oauth_identities`, `audit_logs`) plus `alembic_version` and 21 indexes/constraints owned by `atlas`; confirmed `vector` extension `1.0.0` is available and loads cleanly inside a rolled-back transaction.
- **Backend Lint (`uv run --directory apps/backend ruff check src tests`):** Passed (0 errors).
- **Backend Tests (`uv run --directory apps/backend pytest -v`):** **29 passed, 1 skipped** — includes 3 live Docker PostgreSQL + Redis integration tests (`test_real_postgres_connectivity_m1_tables_and_pgvector`, `test_real_redis_connectivity_and_rate_limiter`, `test_real_stack_ready_and_auth_lifecycle`), unit tests, API tests, and SQLite Alembic round-trip. (`test_gemini_live_structured_output` skipped because `GEMINI_API_KEY` is not set.)
- **Workspace Typecheck (`pnpm -r typecheck`):** Passed (`@atlas/shared-types`, `@atlas/web`, `@atlas/desktop`).
- **Web Tests & Build (`pnpm --filter @atlas/web test` & `build`):** **2 passed** (Vitest) + Next.js 15 production build succeeded (8 static routes).
- **Desktop Tests & Build (`pnpm --filter @atlas/desktop test` & `build`):** **2 passed** (Vitest) + `electron-vite` build succeeded (`main`, `preload`, `renderer`).
- **External API Keys:** `GEMINI_API_KEY`, `RESEND_API_KEY`, and `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` are unset in this environment, so external Gemini/Resend/Google network calls remain verified via mocked transports/clients.
