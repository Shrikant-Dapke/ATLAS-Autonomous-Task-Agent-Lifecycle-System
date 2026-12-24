# ATLAS — Milestone 6: Memory & Knowledge Core — Architecture & Implementation Plan

> **Document Status:** COMPLETE — Phases M6-0 through M6-7 Implemented & Verified (M6-7 Pending Final Commit Approval)
> **Approved Decisions:**
> 1. Complete M6 Memory & Knowledge Core architecture and all consolidated security/reliability decisions **APPROVED**.
> 2. Three bounded Python backend dependencies **APPROVED** for M6-1: `pgvector`, `python-multipart`, and `pypdf`.
> 3. Default Gemini embedding model updated from `text-embedding-004` to `gemini-embedding-001`, with explicit `output_dimensionality=768` and environment-variable override support (`GEMINI_EMBEDDING_MODEL`, `MEMORY_EMBEDDING_DIMENSIONS`).
> 4. All phases **M6-0 through M6-6** committed on `main`; **M6-7** implemented and verified, awaiting final diff review and commit approval before M7 code work begins.
>
> **Baseline Commits:** `018a02b` (Waves 0–4 Product Experience Transformation), `54bac33` (Wave 5 Agent Studio & Account Polish) on `main`
> **Cross-References:**
> - [ATLAS_TECHNICAL_BLUEPRINT.md](./ATLAS_TECHNICAL_BLUEPRINT.md) (Sections 5.9, 12, 13, 15, 18, 20)
> - [ATLAS_PRODUCT_EXPERIENCE_AUDIT.md](./ATLAS_PRODUCT_EXPERIENCE_AUDIT.md) (Section 2.3 Capability Truth Table)
> - [ATLAS_PRODUCT_EXPERIENCE_BLUEPRINT.md](./ATLAS_PRODUCT_EXPERIENCE_BLUEPRINT.md) (Obsidian Telemetry Design System & Deferred Boundaries)

---

## 1. Executive Summary

Milestone 6 (**Memory & Knowledge Core**) delivers ATLAS's persistent, privacy-bounded, provenance-tracked memory and semantic knowledge substrate. It bridges the gap between stateless single-task execution (M1–M5) and a genuinely intelligent autonomous agent platform that remembers user preferences, recalls verified episodic outcomes, indexes user knowledge documents, links tasks to persistent conversation threads, and transparently surfaces retrieved context inside planning and Mission Studio — **without compromising RBAC isolation, `local_private` privacy guarantees, or prompt-injection defenses**.

| Decision Area | Approved Direction |
|---|---|
| **Official M6 Scope** | **Memory & Knowledge Core** — `pgvector` Memory Engine, Knowledge Document indexing & hybrid retrieval, lightweight Conversations persistence, Planner/Agent memory injection, and Web Memory & Knowledge Hub (`/memory` + Mission Studio provenance). |
| **Conversations** | Lightweight backend persistence (`conversations` + `conversation_messages`, CRUD APIs, FK from `tasks.conversation_id`, conversation-scoped memory retrieval); **dedicated multi-turn Chat UI deferred**. |
| **Embedding Privacy & Fallback** | **Strict fail-closed cloud gate + PostgreSQL FTS fallback:** `local_private` and `confidential` items NEVER call cloud embeddings (`embedding = NULL`, FTS-only until a local provider ships). `public`/`internal` items use 768-dim Gemini embeddings (`gemini-embedding-001`, `output_dimensionality=768`) only when cloud embeddings are enabled and user opts in (`data_sharing_opt_in`); hybrid **Reciprocal Rank Fusion (RRF)** combines `pgvector` cosine similarity + PostgreSQL FTS when vectors exist. |
| **Memory Extraction & Anti-Poisoning** | **Tiered trust & proposal governance:** (1) User-created memories → `status="active"`, `trust_level="verified"`; (2) Deterministic non-LLM episodic task summaries on task completion → `status="active"`, `trust_level="system_recorded"` (redacted, provenance-linked); (3) Optional LLM-extracted candidates → `status="proposed"`, `trust_level="inferred"` (NEVER injected into plans until explicitly approved by the owning user). |
| **Knowledge Ingestion** | UTF-8 text formats (Markdown, TXT, CSV, JSON, code) via JSON/text API + multipart upload + one-click indexing of existing `ExecutionArtifact`s, plus bounded `pypdf` PDFs; contained `./data/knowledge` filesystem storage with SHA-256 integrity and async ARQ chunking/embedding. |
| **Web UI Scope** | Full `/memory` Memory & Knowledge Hub (Memories, Proposed Review Queue, Hybrid Search, Knowledge Documents) + Mission Studio retrieved-context provenance panel + opt-in Goal Launcher/Task Builder memory toggle. |
| **Explicitly Deferred** | Evaluation Engine (Section 5.10), Multi-Agent Delegation, Local Ollama Provider / Model Router, Electron Desktop Wave 6, `/capabilities` Hub, Track B n8n-inspired Workflow Studio, automatic local folder indexing, and live Google OAuth verification (not configured in this environment). |

---

## 2. Current-State Assessment (Phase 1 Repository Discovery)

### 2.1 Milestone Numbering Alignment

Actual implementation shifted numbering relative to `docs/ATLAS_TECHNICAL_BLUEPRINT.md` Section 18:

| Actual Milestone | Implemented Scope | Evidence in Repo |
|---|---|---|
| **M1** | Foundation, Auth, Sessions, OAuth PKCE, Email, Provider Base | `0001_m1_foundation_auth.py` |
| **M2** | RBAC, Roles/Permissions, User Profile/Preferences, Security Events, Admin | `0002_m2_rbac_user_management.py` |
| **M3** | Tools Catalog, Execution Runtime, Approvals (hash-bound), Sandbox, Desktop Bridge | `0003_m3_tools_execution_engine.py` |
| **M4** | Intelligence Engine, DAG Planner, Validator, Agent Registry, Dynamic Agents, Bounded Replanning, Task Orchestrator | `0004_intelligence_planning.py` |
| **M5** | Web Operations Platform, Realtime WS Stream, Obsidian Telemetry Waves 0–5 | `dc8a500`, `018a02b`, `54bac33` |
| **M6 (This Plan)** | **Memory & Knowledge Core** (originally Blueprint M4) | Zero tables/APIs/permissions prior to M6-1 |

### 2.2 Ready-to-Reuse Infrastructure

1. **PostgreSQL + `pgvector` Image:** `infra/docker-compose.yml` runs `pgvector/pgvector:pg17` with `vector 1.0.0` available in `pg_available_extensions`.
2. **Embedding Contract:** `LLMProvider.embed()` already exists in `providers/base.py`, `providers/gemini.py`, and `providers/mock.py`.
3. **Database & Policy Hooks:** `Task.conversation_id` (`tasks/models.py:32`), `AgentVersion.memory_policy` (`agents/models.py:114`, built-ins use `{"read_scopes": [...], "write_back": False}`), `UserPreference.data_sharing_opt_in` (`users/models.py:86`), and `DataClassification` (`tools/enums.py`).
4. **Security & Runtime Primitives:** `ArtifactStore` (`execution/artifacts.py`), `redact_input_payload`/`_scrub_string`/`compute_sha256_hex` (`execution/crypto.py`), ARQ worker bootstrap (`workers/settings.py`), RBAC deterministic UUID seeding (`rbac/permissions.py`), `AuditService.record` (`audit/service.py`), and Obsidian Telemetry UI components.

### 2.3 Identified Gaps & Technical Debt

1. **Dependencies (added in M6-1):** `pgvector`, `python-multipart`, `pypdf`.
2. **Embedding Model Freshness:** `Settings.gemini_embedding_model` updated from `text-embedding-004` to `gemini-embedding-001` with explicit `output_dimensionality=768`.
3. **Account Anonymization Does Not Fire `ON DELETE CASCADE`:** `UserService._anonymize_deleted_user()` (`users/service.py:404`) updates `users` in place rather than deleting the row. M6-2 MUST explicitly hard-delete user memories, conversations, knowledge documents/chunks, and disk files inside account anonymization.
4. **Dual-Dialect Testing Gap:** Unit/API tests run on SQLite (`aiosqlite`), while integration tests run on live PostgreSQL 17. `VectorCompat(768)` + dialect-aware retrieval keeps both suites fast and faithful.
5. **Google OAuth Unverified Disclosure:** Live Google OAuth has not been verified against real Google servers in this environment and remains out of scope for M6.

---

## 3. Milestone 6 Scope & Prioritization

### 3.1 Must Have (Gates M6 Definition of Done)
- **M6-1 — Database & `pgvector` Foundation:** `pgvector`, `python-multipart`, `pypdf`; `VectorCompat(768)`; M6 settings & `gemini-embedding-001` (`output_dimensionality=768`); 8 own-scope RBAC permissions; ORM models; Alembic migration `0005_m6_memory_knowledge` (`upgrade -> downgrade -> upgrade` on live PG17).
- **M6-2 — Memory Engine & Privacy-Gated Hybrid Retrieval:** Full CRUD + lifecycle (`active`, `proposed`, `rejected`, `archived`, `expired`) + approve/reject review; strict fail-closed cloud embedding gate; PostgreSQL hybrid RRF (`pgvector` cosine + `tsvector` FTS) with FTS-only fallback; SQLite parity; secret scrubbing; audit logging; GDPR hard-delete inside `_anonymize_deleted_user`.
- **M6-3 — Knowledge Document Pipeline:** UTF-8 text (Markdown, TXT, CSV, JSON, code) via JSON/multipart, `ExecutionArtifact` indexing, bounded `pypdf` PDFs; contained `./data/knowledge` storage with SHA-256 verification; deterministic chunking + overlap; async ARQ indexing (`index_knowledge_document_job`) + bounded inline dev/test fallback + `/reindex`.
- **M6-4 — Lightweight Conversations Backend:** `POST/GET/PATCH/DELETE /conversations`, `POST/GET /conversations/{id}/messages`, ownership-verified linking from `POST /tasks` (`conversation_id`), and conversation-scoped memory retrieval.
- **M6-5 — Intelligence, Planner & Task Lifecycle Integration:** Bounded retrieval honoring `AgentVersion.memory_policy.read_scopes`, `data_classification`, and `execution_preferences.memory_enabled`; XML-delimited prompt injection; `task_memory_retrievals` provenance log; fail-open degradation (`memory.retrieval_degraded` event); deterministic redacted episodic capture on terminal task completion; optional LLM candidate extraction into `proposed` queue.
- **M6-6 — Web Memory & Knowledge Hub + Mission Studio Provenance:** `/memory` workspace (Memories, Proposed Queue, Hybrid Search, Knowledge Docs), `AppShell` + `CommandPalette` integration, Mission Studio (`/tasks/[taskId]`) collapsed-by-default provenance panel, opt-in Goal Launcher / Task Builder memory toggle.
- **M6-7 — Full Verification & Regression Suite:** Backend unit/API/PG-integration/migration/security tests, Web Vitest tests, live Playwright E2E for Memory & Knowledge flows, zero regressions across M1–M5 & Waves 0–5.

### 3.2 Should Have
- ARQ `expire_memories_job` cron sweep.
- Score breakdown (`vector_score`, `lexical_score`, `rrf_score`, `retrieval_mode: "hybrid" | "lexical_only"`) in `/memory` and Mission Studio.
- Human-readable `memory_policy.read_scopes` / `write_back` summary badges in Agent Studio.

### 3.3 Could Have
- Bulk delete / archive and batch approve / reject on `/memory`.
- Normalized SHA-256 deduplication warning on memory creation.

### 3.4 Explicitly Out of Scope
- Track B n8n-inspired Workflow Studio (`workflows*`).
- Evaluation / Verification Engine (Blueprint Section 5.10).
- Multi-Agent Delegation & Sub-Agent Spawning.
- Local Ollama Provider / Dynamic Model Router.
- Dedicated Multi-Turn Chat UI.
- Electron Desktop Wave 6 & Web `/capabilities` Hub.
- Automatic recursive local desktop folder indexing.
- Live Google OAuth verification.

---

## 4. Architecture & Database Design (`0005_m6_memory_knowledge`)

### 4.1 Logical Component & Data-Flow Overview

```mermaid
flowchart LR
    subgraph Web["Next.js Web (Obsidian Telemetry)"]
        MemUI["/memory Hub\n(Memories, Proposed Queue,\nHybrid Search, Knowledge Docs)"]
        TaskUI["Mission Studio & Goal Launcher\n(Memory Toggle + Provenance Panel)"]
    end

    subgraph API["FastAPI /api/v1 (RBAC + CSRF + Rate Limit)"]
        MemAPI["memories.py"]
        KnowAPI["knowledge.py"]
        ConvAPI["conversations.py"]
        TaskAPI["tasks.py"]
    end

    subgraph Services["Backend Modular Monolith"]
        MemSvc["MemoryService\n(CRUD, Proposal Review,\nSecret Scrubbing, Episodic Capture)"]
        KnowSvc["KnowledgeService\n(UTF-8/PDF Parser, Chunker,\nSHA-256 Contained Store)"]
        RetSvc["RetrievalService\n(Privacy Gate, Hybrid RRF,\nContext Budgeter)"]
        EmbSvc["EmbeddingService\n(Cloud Gate, 768-dim Adapter)"]
        ConvSvc["ConversationService"]
        PlanSvc["TaskOrchestrator +\nIntelligenceEngine +\nTaskPlanner"]
    end

    subgraph Infra["Persistence & Workers"]
        PG["PostgreSQL 17 + pgvector\n(Partial HNSW + GIN FTS)"]
        FS["Contained Storage\n(./data/knowledge)"]
        ARQ["ARQ Worker\n(index_knowledge_document,\nextract_task_memories,\nexpire_memories)"]
        LLM["ProviderRegistry\n(GeminiAdapter / MockLLMProvider)"]
    end

    MemUI --> MemAPI & KnowAPI
    TaskUI --> TaskAPI
    MemAPI --> MemSvc & RetSvc
    KnowAPI --> KnowSvc & RetSvc
    ConvAPI --> ConvSvc
    TaskAPI --> PlanSvc

    PlanSvc --> RetSvc
    PlanSvc -. "post-commit episodic" .-> MemSvc
    PlanSvc -. "optional enqueue" .-> ARQ

    MemSvc --> EmbSvc & PG
    KnowSvc --> FS & PG & ARQ
    ARQ --> KnowSvc & MemSvc & EmbSvc
    RetSvc --> EmbSvc & PG
    EmbSvc --> LLM
```

### 4.2 Database Schema (`0005_m6_memory_knowledge`)
- **Extension:** `CREATE EXTENSION IF NOT EXISTS vector;` (PostgreSQL dialect only).
- **Type Helper:** `VectorCompat(768)` in `atlas/db/base.py` (`pgvector.sqlalchemy.Vector(768)` on PostgreSQL, `sa.JSON()` on SQLite).
- **6 New Tables:**
  1. `conversations` — `id`, `user_id`, `title`, `status`, `data_classification`, `metadata_json`, `last_message_at`, `created_at`, `updated_at`.
  2. `conversation_messages` — `id`, `conversation_id`, `user_id`, `sequence`, `role`, `content`, `linked_task_id`, `metadata_json`, `created_at`; unique `(conversation_id, sequence)`.
  3. `knowledge_documents` — `id`, `user_id`, `title`, `filename`, `media_type`, `source_type`, `source_artifact_id`, `data_classification`, `storage_key`, `sha256`, `size_bytes`, `indexing_status`, `chunk_count`, `error_message`, `tags`, `metadata_json`, `indexed_at`, `created_at`, `updated_at`.
  4. `document_chunks` — `id`, `document_id`, `user_id`, `chunk_index`, `content`, `char_count`, `sha256`, `data_classification`, `metadata_json`, `embedding VECTOR(768) NULL`, `embedding_provider`, `embedding_model`, `embedding_dimensions`, `embedding_status`, PG generated `search_tsv`, `created_at`; unique `(document_id, chunk_index)`; PG GIN + partial HNSW.
  5. `memories` — `id`, `user_id`, `memory_type`, `status`, `trust_level`, `data_classification`, `title`, `content`, `content_hash`, `tags`, `metadata_json`, `source_type`, `source_task_id`, `source_conversation_id`, `source_document_id`, `confidence`, `embedding VECTOR(768) NULL`, `embedding_provider`, `embedding_model`, `embedding_dimensions`, `embedding_status`, PG generated `search_tsv`, `expires_at`, `reviewed_at`, `created_at`, `updated_at`; partial unique index for idempotent deterministic task episodic capture; PG GIN + partial HNSW (`WHERE embedding IS NOT NULL AND status = 'active'`).
  6. `task_memory_retrievals` — `id`, `task_id`, `plan_id`, `user_id`, `source_kind`, `memory_id`, `document_id`, `chunk_id`, `retrieval_mode`, `score`, `excerpt`, `metadata_json`, `created_at`.
- **Existing `tasks` Table Link:** Nullify any dangling `tasks.conversation_id` rows first, then add single-column FK `fk_tasks_conversation_id` (`tasks.conversation_id -> conversations.id ON DELETE SET NULL`).

---

## 5. API Contracts & Additive RBAC

- **8 Additive Permissions (own-scope only, no `:any` personal data access):**
  - `memories:read:own`, `memories:write:own`, `memories:delete:own`
  - `knowledge:read:own`, `knowledge:write:own`, `knowledge:delete:own`
  - `conversations:read:own`, `conversations:write:own`
- **Memories (`/api/v1/memories`):** `GET/POST /memories`, `GET/PATCH/DELETE /memories/{id}`, `POST /memories/{id}/approve`, `POST /memories/{id}/reject`, `POST /memories/search`.
- **Knowledge (`/api/v1/knowledge/documents`):** `GET/POST /knowledge/documents`, `POST /knowledge/documents/upload` (CSRF-protected multipart), `POST /knowledge/documents/from-artifact/{artifact_id}`, `GET/PATCH/DELETE /knowledge/documents/{id}`, `GET /knowledge/documents/{id}/chunks`, `POST /knowledge/documents/{id}/reindex`.
- **Conversations (`/api/v1/conversations`):** `GET/POST /conversations`, `GET/PATCH/DELETE /conversations/{id}`, `GET/POST /conversations/{id}/messages`.
- **Task Context Integration:** `GET /tasks/{task_id}/context`, `POST /tasks/{task_id}/extract-memories`.

---

## 6. Security & Threat Model Controls

- **T-M6-1 (Cloud Embedding Leak):** `local_private` and `confidential` always force `embedding = NULL`, `embedding_status = "skipped_policy"`. Escalating classification via `PATCH` transactionally clears any prior embedding.
- **T-M6-2 (Prompt Injection / Memory Poisoning):** XML-delimited `<retrieved_memory_context>` / `<retrieved_knowledge_context>`, deterministic `PlanValidator`, `proposed`-only LLM extraction (never auto-injected), `local_private` never injected into cloud planning prompts.
- **T-M6-3 (Secret Leakage):** Redact via `redact_input_payload` / `_scrub_string`; never read `input_ciphertext`.
- **T-M6-4 (Cross-Tenant Leakage):** Mandatory `WHERE user_id = :auth_user_id` inside SQL; identical `404` on foreign IDs (F6).
- **T-M6-5 (GDPR Residue):** Hard-delete all M6 rows and disk files inside `UserService._anonymize_deleted_user()` and admin deletion.
- **T-M6-6 (Upload / PDF DoS & Traversal):** `5 MiB` default (`20 MiB` max), magic-byte + UTF-8 checks, `100` pages, `500,000` chars, `500` chunks/doc, contained path resolution, SHA-256 verification.
- **T-M6-7 (CSRF on Multipart Uploads):** Reuse FastAPI CSRF middleware and `X-CSRF-Token` header on `FormData` upload.

---

## 7. Phased Implementation Roadmap & Definition of Done

1. **M6-0 (Docs Gate):** Persist this specification to `docs/ATLAS_M6_IMPLEMENTATION_PLAN.md`.
2. **M6-1 (Sequential Foundation):** Bounded deps (`pgvector`, `python-multipart`, `pypdf`), `VectorCompat(768)`, M6 settings & `gemini-embedding-001` (`output_dimensionality=768`), 8 RBAC permissions, ORM models, migration `0005_m6_memory_knowledge`, migration/unit/PG verification.
3. **M6-2 (Memory Engine):** `atlas/memory/*`, `api/v1/memories.py`, `expire_memories_job`, GDPR cleanup hook in `users/service.py`.
4. **M6-3 (Knowledge Pipeline):** `atlas/knowledge/*`, `api/v1/knowledge.py`, `index_knowledge_document_job`.
5. **M6-4 (Conversations Backend):** `atlas/conversations/*`, `api/v1/conversations.py`, `tasks.conversation_id` ownership validation.
6. **M6-5 (Planner & Episodic Lifecycle):** `IntelligenceEngine` + `TaskPlanner` XML injection, `task_memory_retrievals`, `GET /tasks/{id}/context`, `POST /tasks/{id}/extract-memories`, deterministic episodic capture in `sync_execution_result`.
7. **M6-6 (Web UI):** `shared-types`, `api-client.ts`, `/memory` Hub, `AppShell` + `CommandPalette`, Mission Studio provenance panel, Goal Launcher / Task Builder opt-in toggle.
8. **M6-7 (E2E & Audit):** `tests/e2e/web-m6-memory.e2e.mjs`, full M1–M5 & Waves 0–5 regression, dark/light multi-viewport screenshot audit (`1440×900`, `1280×800`, `768×1024`, `390×844`).

### Milestone 6 Definition of Done
1. All phases M6-0 through M6-7 pass with zero M1–M5 / Waves 0–5 regressions.
2. Live PostgreSQL 17 `pgvector` + FTS hybrid search and `0005` migration roundtrip verified.
3. All 7 security controls (T-M6-1 through T-M6-7) verified by automated tests.
4. Web `/memory` and Mission Studio provenance panel visually audited in dark & light themes across 4 viewports with zero web storage and zero console/page errors.
5. This document updated with final verification evidence.

---

## 8. Final Milestone 6 Verification Evidence

### 8.1 Phase Commit Trail (`main`)

| Phase | Commit | Summary |
|---|---|---|
| **M6-0 + M6-1** | `6f3e839` | Foundation plan, `pgvector` / `python-multipart` / `pypdf`, `VectorCompat(768)`, `gemini-embedding-001`, 8 RBAC permissions, Alembic `0005_m6_memory_knowledge` |
| **M6-2** | `5e9ee14` | Privacy-aware `MemoryService`, fail-closed cloud gate, hybrid RRF retrieval, GDPR cleanup |
| **M6-3** | `5fd37ea` | Secure Knowledge Document pipeline (`pypdf` bounds, contained storage, SHA-256, ARQ job) |
| **M6-4** | `f43dbbc` | Lightweight Conversations backend + task linking (`ON DELETE SET NULL`) |
| **M6-5** | `a06fca3` | Intelligence/Planner XML context injection, provenance log, episodic capture + `retry_task` forwarding remediation |
| **M6-6** | `e023f17` | Web Memory & Knowledge Hub (`/memory`), Mission Studio provenance panel, Goal Launcher/Task Builder opt-in toggles |
| **M6-7** | *Pending commit approval* | 3-tier PostgreSQL lexical OR-fallback & rank normalization + SQLite parity, temp `KNOWLEDGE_DIR` E2E isolation, `HybridSearchPanel` badge polish, opt-in live Gemini smoke tests, and closure docs |

### 8.2 M6-7 Verification Matrix

| Check | Command | Result |
|---|---|---|
| **Ruff Lint** | `uv run --directory apps/backend ruff check src tests` | `All checks passed!` |
| **Backend Non-Integration Suite** | `uv run --directory apps/backend pytest -v -m "not integration"` | `159 passed, 35 deselected` (prior to PG-only rank normalization) |
| **Targeted M6 Unit, API & Live PG17 Integration Suite** | `uv run --directory apps/backend pytest -v tests/unit/test_memory_privacy_and_rrf.py tests/unit/test_memory_context_and_extraction.py tests/api/test_memories_api.py tests/api/test_knowledge_api.py tests/api/test_task_memory_integration_api.py tests/integration/test_memory_pgvector_integration.py tests/integration/test_knowledge_pgvector_integration.py tests/integration/test_conversations_pg_integration.py tests/integration/test_task_memory_pg_integration.py tests/integration/test_gemini_live_opt_in.py` | `30 passed, 2 skipped` (`test_gemini_live_opt_in.py` skipped cleanly with `ATLAS_RUN_LIVE_GEMINI_TESTS` unset) |
| **Monorepo Typecheck** | `pnpm typecheck` | Passed (`@atlas/shared-types`, `@atlas/desktop`, `@atlas/web`) |
| **Web Unit/Component Tests** | `pnpm test:web` | `23 passed (23)` files, `164 passed (164)` tests |
| **M6 Memory & Knowledge E2E** | `pnpm test:e2e:web:m6` | `PASS` (isolated temp `KNOWLEDGE_DIR`, extra-word Tier 2 OR-fallback, distinct `Lexical Only` + `Embeddings: Policy Skipped` badges, `21/21` Next.js build pages) |
| **Web Auth E2E (`dev` + `start`)** | `pnpm test:e2e:web` | `PASS` |
| **Web M5 E2E (Journeys 1–8)** | `pnpm test:e2e:web:m5` | `PASS` |
| **Alembic Head** | `alembic current` / `alembic heads` | `0005_m6_memory_knowledge (head)` |

### 8.3 Environment & Integration Disclosures
- **Opt-In Live Gemini Tests:** `apps/backend/tests/integration/test_gemini_live_opt_in.py` is gated behind `ATLAS_RUN_LIVE_GEMINI_TESTS=1` and was **not** executed live in this offline-safe verification pass.
- **Google OAuth:** Live Google OAuth sign-in remains **unverified** in this environment (real OAuth credentials are not configured).
- **Temporary Storage Hygiene:** `tests/e2e/web-m6-memory.e2e.mjs` now writes uploads and backend knowledge storage to OS temp directories removed in `finally`, leaving no `apps/backend/data/` directory in the repository.
