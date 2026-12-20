# ATLAS — Autonomous Task and Learning Agent System

ATLAS is a hybrid autonomous AI agent platform built as a **Modular Monolith + Execution Workers** with a custom orchestration runtime, persistent DAG workflows, adaptive autonomy policies, and hybrid local/cloud execution.

See [docs/ATLAS_TECHNICAL_BLUEPRINT.md](docs/ATLAS_TECHNICAL_BLUEPRINT.md) for the complete architecture specification, [docs/architecture/m1-foundation.md](docs/architecture/m1-foundation.md) for Milestone 1, [docs/architecture/m2-auth-user-management.md](docs/architecture/m2-auth-user-management.md) for Milestone 2 (Authentication, RBAC & User Management), [docs/architecture/m3-tools-execution.md](docs/architecture/m3-tools-execution.md) for Milestone 3 (Tools & Execution Engine), and [docs/architecture/m4-intelligence-planning.md](docs/architecture/m4-intelligence-planning.md) for Intelligence & Planning (Agents, Goal Understanding, DAG Task Planning & M3 Execution Integration), and [docs/architecture/m5-web-approval-center.md](docs/architecture/m5-web-approval-center.md) for Milestone 5 (Web Approval Center, Execution Explorer, Task Builder, Live Event Stream & Operations Dashboard).

## Prerequisites

- **Docker Desktop (with WSL2 on Windows)** for PostgreSQL (`pgvector/pgvector:pg17`) and Redis (`redis:7-alpine`)
- **Python 3.13** and **`uv`** (`0.13+`)
- **Node.js 22/24+** and **`pnpm`** (`11+`)

## Quick Start (M1–M4 — Execution Engine, Intelligence & Planning)

1. **Configure environment variables:**
   Copy `.env.example` to `.env` and fill in secrets (`JWT_SECRET_KEY`, optional `GEMINI_API_KEY`, `RESEND_API_KEY`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and required `>=32`-character `EXECUTION_INPUT_ENCRYPTION_KEY` in `staging`/`production`).

2. **Start PostgreSQL and Redis via Docker Compose:**
   *(Docker PostgreSQL binds to host port `5433` by default via `POSTGRES_PORT` to avoid conflicting with any local PostgreSQL service on `5432`.)*
   ```powershell
   docker compose -f infra/docker-compose.yml up -d
   ```

3. **Build the isolated M3 sandbox Docker images:**
   *(Pull base images first via the Docker daemon before `--pull=false` builds.)*
   ```powershell
   docker pull python:3.13-slim
   docker pull alpine:3.21
   docker build --pull=false -t atlas-sandbox-python:m3 -f infra/sandbox/Dockerfile.python .
   docker build --pull=false -t atlas-sandbox-terminal:m3 -f infra/sandbox/Dockerfile.terminal .
   ```

4. **Install backend dependencies & run migrations:**
   ```powershell
   uv sync --directory apps/backend
   uv run --directory apps/backend alembic upgrade head
   ```

5. **Optional — Promote an initial `SUPER_ADMIN` user out-of-band:**
   *(After registering the account via `/api/v1/auth/register` or `/register`.)*
   ```powershell
   uv run --directory apps/backend python -m atlas.rbac.bootstrap --email admin@example.com --role SUPER_ADMIN
   ```

6. **Start the FastAPI backend (`:8000`) and ARQ execution worker:**
   ```powershell
   uv run --directory apps/backend uvicorn atlas.main:app --reload --port 8000
   # In a second terminal:
   uv run --directory apps/backend arq atlas.workers.settings.WorkerSettings
   ```

7. **Install JS/TS dependencies & start Web (`:3000`) or Desktop:**
   ```powershell
   pnpm install
   pnpm --filter @atlas/web dev
   # or for Electron desktop:
   pnpm --filter @atlas/desktop dev
   ```

## Running Tests

```powershell
# Backend lint, schema parity & tests
uv run --directory apps/backend ruff check src tests
uv run --directory apps/backend alembic check        # Requires running PostgreSQL
uv run --directory apps/backend pytest -v            # Full suite (PG17 + Redis + ARQ + Docker + Live Gemini)
uv run --directory apps/backend pytest -v -m "not integration"
uv run --directory apps/backend pytest -v tests/integration/test_m3_live_e2e.py tests/integration/test_planning_live_integration.py

# Shared types, Web, Desktop tests, builds & packaged Electron E2E
pnpm -r typecheck
pnpm test:web
pnpm build:web
pnpm test:desktop
pnpm build:desktop
pnpm --filter @atlas/desktop package:dir
pnpm test:e2e:web
pnpm test:e2e:web:m5
pnpm test:e2e:desktop
```
