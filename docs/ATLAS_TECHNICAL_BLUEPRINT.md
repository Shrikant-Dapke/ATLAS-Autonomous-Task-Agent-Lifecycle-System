# ATLAS — Autonomous Task and Learning Agent System

**Technical Architecture & Implementation Specification**

| Attribute | Specification |
|---|---|
| Project | ATLAS |
| Version | 1.0 |
| Category | Hybrid Multi-Agent AI Platform |
| Architecture | Modular Monolith + Execution Workers |
| Development | Individual |
| Target duration | 16 weeks |
| Deployment | Hybrid Local + Cloud |
| AI | Cloud + Local LLMs |
| Agent ecosystem | Built-in + User-created + Dynamic |
| Primary language | Python + TypeScript |

---

# 1. Product Definition

ATLAS is a hybrid autonomous AI agent platform that converts natural-language objectives into executable, verifiable workflows using specialized agents, persistent memory, multiple AI models and controlled tool execution.

## 1.1 Core capabilities

1. Natural-language goal understanding.
2. Dependency-aware task planning.
3. Multi-agent coordination.
4. Dynamic agent creation.
5. Model-provider abstraction and routing.
6. Local and remote tool execution.
7. Persistent conversation and semantic memory.
8. Adaptive autonomy and permission management.
9. Execution monitoring and failure recovery.
10. Output verification and evaluation.

## 1.2 Non-goals for the first release

- Training a foundation language model.
- Unrestricted autonomous access to the host operating system.
- Public third-party agent marketplace.
- Fully autonomous financial transactions.
- Distributed multi-tenant enterprise infrastructure.
- Autonomous modification of security policies.
- Automatic model fine-tuning.

These may be future extensions, not MVP dependencies.

# 2. Architecture Decisions Record

| ID | Decision | Rationale |
|---|---|---|
| ADR-001 | Modular monolith | Easier individual development and testing |
| ADR-002 | FastAPI backend | Python ecosystem and async support |
| ADR-003 | PostgreSQL | Transactional source of truth |
| ADR-004 | pgvector | Semantic memory retrieval |
| ADR-005 | Redis + ARQ workers | Background task processing |
| ADR-006 | Custom orchestration runtime | Control over agent lifecycle |
| ADR-007 | Provider adapters | LLM independence |
| ADR-008 | Electron desktop | Local computer integration |
| ADR-009 | Next.js web | Central management dashboard |
| ADR-010 | Outbound desktop bridge | Avoid exposing local machine ports |
| ADR-011 | Risk-aware permissions | Safe autonomous execution |
| ADR-012 | Docker execution isolation | Restrict untrusted code |
| ADR-013 | Persistent DAG execution | Recoverable multi-step workflows |
| ADR-014 | Versioned agent definitions | Reproducible agent execution |

# 3. System Architecture

## 3.1 Logical architecture

USER INTERFACES
- Electron Desktop Application
- Next.js Web Dashboard

COMMUNICATION
- REST API
- WebSocket event streaming
- Authenticated local bridge connection

BACKEND CORE
- Authentication and Session Management
- Intelligence Engine
- Planning Engine
- Agent Registry
- Agent Orchestrator
- Autonomy and Policy Engine
- Tool Registry
- Execution Runtime
- Memory Engine
- Evaluation Engine

EXECUTION INFRASTRUCTURE
- Local Desktop Worker
- Sandboxed Python Worker
- Sandboxed Terminal Worker
- Browser Automation Worker
- Remote Execution Worker

DATA INFRASTRUCTURE
- PostgreSQL
- pgvector
- Redis
- Object Storage

## 3.2 Architectural boundaries

The backend owns:

- Task state.
- Agent definitions and versions.
- Execution plans.
- Permissions and approval decisions.
- Model routing.
- Memory metadata.
- Execution event history.

The local desktop bridge owns:

- Local workspace access.
- Local application integration.
- Local tool execution.
- Desktop notifications.
- Local execution status.

The execution workers own:

- Sandboxed code execution.
- Browser sessions.
- Resource limits.
- Process termination.
- Execution artifacts.

The frontend never directly executes backend tools or controls the agent orchestration engine.

## 3.3 Execution topology

ATLAS uses three execution locations:

**Local**
- User-authorized filesystem operations.
- Local Ollama models.
- Desktop integrations.
- Local development tools.

**Remote**
- Cloud model APIs.
- Remote browser sessions.
- Sandboxed background jobs.
- Shared knowledge processing.

**Hybrid**
- A task can combine remote reasoning with local execution.
- Data can remain local while only approved, minimized context is sent to cloud models.
- Execution location is determined by capability, data classification, user configuration and policy.

No task automatically sends local documents to a cloud provider without the applicable data-sharing permission.

# 4. Technology Stack

| Layer | Technology |
|---|---|
| Desktop | Electron + React + TypeScript + electron-vite |
| Desktop packaging | Electron Builder |
| Web | Next.js + TypeScript |
| Styling | Tailwind CSS |
| Backend | Python 3.13 + FastAPI |
| Validation | Pydantic v2 |
| Password hashing | Argon2id (`argon2-cffi`) |
| ORM | SQLAlchemy 2 (async) |
| Migrations | Alembic |
| Database | PostgreSQL (Docker `pgvector/pgvector:pg17`) |
| Vector search | pgvector (activated in M4) |
| Cache | Redis (Docker `redis:7-alpine`) |
| Job queue | ARQ |
| AI integration | Provider adapter interfaces (`google-genai` for Gemini in M1) |
| Transactional email | Provider abstraction + Resend |
| Federated auth | Google OAuth 2.0 (Authorization Code + PKCE) |
| Browser automation | Playwright |
| Data processing | Pandas + NumPy |
| Visualization | Matplotlib |
| Execution isolation | Docker |
| Testing backend | Pytest + HTTPX |
| Testing frontend | Vitest |
| Package management | `uv` (Python), `pnpm` (TypeScript/Node) |
| Deployment | Docker Compose (Docker Desktop + WSL2 on Windows) |

### Dependency policy

Use stable, mutually compatible releases and pin dependencies in lockfiles.

Avoid installing unnecessary orchestration frameworks. The planner, agent lifecycle, permission system and task state machine belong to ATLAS.

Specialized libraries may be used for browser automation, document parsing, embeddings and other bounded capabilities.

# 5. Backend Module Specifications

## 5.1 API Layer

Responsibilities:
- Authentication.
- Request validation.
- Session management.
- Task submission.
- Approval handling.
- Agent management.
- WebSocket subscriptions.

No direct model reasoning or arbitrary tool execution should happen inside API route handlers.

## 5.2 Intelligence Engine

Responsibilities:
- Interpret user goals.
- Extract task requirements.
- Identify required capabilities.
- Select models.
- Generate structured outputs.
- Manage context windows.

Inputs:
- User instruction.
- Conversation context.
- Available capabilities.
- User configuration.

Outputs:
- Structured intent.
- Recommended agent.
- Planning requirements.

## 5.3 Planning Engine

Responsibilities:
- Decompose objectives into subtasks.
- Establish task dependencies.
- Define execution conditions.
- Estimate resource requirements.
- Define expected outputs.
- Support replanning.

The planner must return a validated execution graph.

Each step contains:
- Step ID.
- Description.
- Assigned agent.
- Required tools.
- Dependencies.
- Expected output.
- Execution constraints.
- Verification criteria.

## 5.4 Agent Registry

Responsibilities:
- Register built-in agents.
- Store user-created agent definitions.
- Create temporary agent instances.
- Manage agent versions.
- Validate capabilities.
- Enforce agent-specific limits.

Agent definitions are versioned. An executing task must retain the exact agent configuration version used to start it.

## 5.5 Agent Orchestrator

Responsibilities:
- Select agents.
- Dispatch subtasks.
- Track dependencies.
- Collect outputs.
- Handle retries.
- Coordinate agent collaboration.
- Maintain task state.

Agent communication must use structured messages rather than unrestricted shared conversation histories.

## 5.6 Model Router

Responsibilities:
- Select model providers.
- Support local and cloud inference.
- Enforce provider-specific configuration.
- Handle rate limits.
- Apply fallback policies.
- Track token usage, latency and cost.

Routing criteria:
- Task category.
- Required capabilities.
- Model availability.
- Latency requirements.
- User-selected provider.
- Privacy classification.
- Cost limits.

Model fallback must respect data-sharing restrictions. A local-only task must never silently fall back to a cloud model.

## 5.7 Tool Runtime

Responsibilities:
- Validate tool inputs.
- Check tool permissions.
- Dispatch tool operations.
- Apply resource limits.
- Record tool outputs.
- Handle timeouts.
- Terminate execution safely.

Tools are capability-based and must have explicit schemas.

## 5.8 Autonomy Engine

Responsibilities:
- Assess action risk.
- Evaluate authorization.
- Check policy restrictions.
- Request human approval.
- Enforce resource budgets.
- Record policy decisions.

The autonomy engine is deterministic at the policy-enforcement layer. An LLM may suggest an action or explain a risk, but cannot override the policy decision.

## 5.9 Memory Engine

Memory categories:

1. Conversation memory.
2. User preference memory.
3. Episodic task memory.
4. Semantic knowledge memory.
5. Procedural workflow memory.

Responsibilities:
- Store memory records.
- Generate embeddings.
- Retrieve relevant information.
- Apply access controls.
- Support expiration and deletion.
- Track memory provenance.

Memory is not automatically treated as verified truth. Retrieved content must retain its source and trust classification.

## 5.10 Evaluation Engine

Responsibilities:
- Validate structured outputs.
- Check generated artifacts.
- Execute task-specific verification.
- Compare results against acceptance criteria.
- Detect failures.
- Recommend replanning.

A task must not be marked successful merely because an LLM claims it succeeded.

---

# 6. Agent Architecture Contract

All agents implement a shared conceptual contract.

## 6.1 Agent definition

```python
class AgentDefinition:
    id: str
    name: str
    description: str
    version: int
    instructions: str
    capabilities: list[str]
    allowed_tools: list[str]
    model_policy: dict
    memory_policy: dict
    execution_limits: dict
    output_schema: dict
```

## 6.2 Agent runtime interface

```python
class Agent:
    async def initialize(self, context):
        ...

    async def execute(self, task, context):
        ...

    async def evaluate(self, result, criteria):
        ...

    async def cleanup(self):
        ...
```

All agent outputs must conform to a defined result contract.

```python
class AgentResult:
    status: str
    output: dict
    artifacts: list
    citations: list
    errors: list
    usage: dict
```

The production implementation should use Pydantic models rather than unvalidated dictionaries.

## 6.3 Initial built-in agents

| Agent | Primary capabilities |
|---|---|
| Research | Web research and source analysis |
| Developer | Code analysis and debugging |
| Data Analyst | Dataset analysis and visualization |
| Document | Reports and document generation |

Future built-ins:
- Productivity Agent.
- File Management Agent.
- Workflow Agent.

## 6.4 User-created agents

Users can configure:
- Name and description.
- Instructions.
- Available tools.
- Model preferences.
- Memory access.
- Output format.
- Execution limits.

Custom agent definitions are validated before activation.

## 6.5 Dynamic agents

Dynamic agents are temporary, task-scoped instances.

Creation flow:

1. Planner identifies a specialized capability gap.
2. ATLAS proposes an agent specification.
3. Registry validates its configuration.
4. Policy engine checks requested capabilities.
5. Agent receives a restricted tool set.
6. Agent executes its assigned subtask.
7. Results are evaluated.
8. Agent instance is archived or expired.

Dynamic agents cannot:
- Create unrestricted system tools.
- Grant themselves permissions.
- Modify global security policies.
- Access arbitrary user credentials.
- Execute arbitrary code outside approved runtimes.

For the initial release, dynamic agents are configuration-generated instances of the existing runtime, not agents that autonomously generate and install executable Python modules.

# 7. Tool Architecture Contract

Each tool must declare:

```python
class ToolDefinition:
    name: str
    description: str
    input_schema: dict
    output_schema: dict
    risk_class: str
    execution_location: str
    required_permissions: list[str]
    timeout_seconds: int
```

Conceptual interface:

```python
class Tool:
    async def validate(self, arguments):
        ...

    async def execute(self, arguments, context):
        ...

    async def cancel(self, execution_id):
        ...
```

Initial tools:

| Tool | Execution location |
|---|---|
| Web Search | Remote |
| URL Reader | Remote |
| Browser | Remote or local |
| File Reader | Local or approved workspace |
| File Writer | Restricted workspace |
| Python Executor | Isolated container |
| Terminal Executor | Isolated container |
| CSV Analyzer | Isolated Python runtime |
| Document Generator | Isolated worker |
| Git Integration | Restricted workspace |

Every invocation must produce an execution record containing its input hash, authorization decision, execution location, duration, status and output references.

Do not store secrets or sensitive raw content in ordinary tool logs.

---

# 8. Task Execution State Machine

## 8.1 Task lifecycle

```text
CREATED
   |
   v
UNDERSTANDING
   |
   v
PLANNING
   |
   v
AWAITING_APPROVAL
   |
   v
READY
   |
   v
RUNNING
   |
   +----> REPLANNING
   |
   +----> AWAITING_APPROVAL
   |
   +----> FAILED
   |
   v
VERIFYING
   |
   +----> RUNNING (bounded retry)
   |
   v
COMPLETED
```

Additional terminal states:
- CANCELLED.
- EXPIRED.

Not every task needs approval. The planner and policy engine determine whether approval is required.

## 8.2 State transition rules

- A task cannot execute before its plan is validated.
- A protected action cannot execute before approval.
- Only authorized actors can approve or reject.
- Retry attempts must respect a configured retry budget.
- Cancellation must propagate to active workers.
- A task cannot complete without verification.
- Every transition must be recorded.
- A completed task cannot silently return to running.

## 8.3 Execution graph

Each task is represented as a directed acyclic graph.

Example:

```text
Research Market
       |
       v
Analyze Findings
       |
       v
Generate Proposal
       |
       v
Verify Document
```

Independent steps may execute concurrently if their dependencies, resource limits and permissions allow it.

Replanning creates a new plan revision. It does not overwrite the execution history of earlier revisions.

# 9. Adaptive Autonomy Policy

## 9.1 Risk classification

| Risk | Examples | Default |
|---|---|---|
| Low | Read permitted files, analyze data | Allow |
| Medium | Create files in workspace, run bounded scripts | Policy-dependent |
| High | Modify existing files, execute sensitive commands | Approval |
| Critical | Destructive operations, credential access, financial actions | Deny by default or explicitly restricted approval policy |

## 9.2 Authorization contract

```python
async def authorize(action, context, policy):
    if action.is_prohibited:
        return Decision.DENY

    if not policy.allows_tool(action.tool):
        return Decision.DENY

    if action.exceeds_budget:
        return Decision.DENY

    risk = risk_engine.assess(action, context)

    if risk >= Risk.HIGH:
        return Decision.REQUIRE_APPROVAL

    if policy.allows_autonomous(action):
        return Decision.ALLOW

    return Decision.REQUIRE_APPROVAL
```

The actual implementation must also verify:
- User ownership.
- Workspace boundaries.
- Tool-specific permissions.
- Data classification.
- Resource quotas.
- Approval validity.
- Approval expiration.
- Execution context.

Approval records must be tied to a specific action payload hash. Changing the action after approval invalidates that approval.

## 9.3 Policy learning

ATLAS may learn preferences such as:
- Preferred execution location.
- Preferred model provider.
- Preferred report format.
- Previously accepted low-risk workflows.

It may recommend permission-policy changes, but only the user can authorize them.

---

# 10. Hybrid Execution Architecture

## 10.1 Local Desktop Bridge

The desktop application includes a restricted local bridge.

Responsibilities:
- Establish an authenticated outbound connection.
- Receive authorized execution requests.
- Validate the request and target workspace.
- Apply local permissions.
- Execute approved operations.
- Return structured results.
- Send execution events.

Communication:
- Secure WebSocket over TLS.
- Short-lived connection credentials.
- Per-device identity.
- Request IDs and idempotency keys.
- Heartbeats and reconnect support.

The desktop bridge must not expose an unauthenticated inbound HTTP server.

## 10.2 Cloud Execution

Cloud execution handles:
- Remote model inference.
- Approved research operations.
- Background task processing.
- Isolated code execution.
- Remote browser automation.

## 10.3 Execution location selection

The runtime chooses an execution location based on:

1. Required tool availability.
2. Data classification.
3. User preference.
4. Model compatibility.
5. Connectivity.
6. Resource limits.
7. Authorization policy.

If a required local device is offline, the task pauses or fails explicitly. It must not silently transfer private local execution to a cloud machine.

---

# 11. LLM Provider Architecture

## 11.1 Provider interface

```python
class LLMProvider:
    async def generate(self, request):
        ...

    async def generate_structured(self, request, schema):
        ...

    async def embed(self, texts):
        ...

    async def health_check(self):
        ...
```

Provider adapters:
- GeminiAdapter.
- OpenAIAdapter.
- AnthropicAdapter.
- OllamaAdapter.

A common normalized response must contain:
- Provider.
- Model identifier.
- Content.
- Structured output.
- Token usage where available.
- Latency.
- Finish reason.
- Error information.

## 11.2 Model routing policy

Model routing should consider:
- Task complexity.
- Context requirements.
- Structured-output support.
- Tool-calling capability.
- Latency.
- Cost.
- Provider health.
- Privacy requirements.

Routing must be configurable. The system should not assume that a more expensive model is always better.

## 11.3 Model fallback

Fallback is permitted only when:
- The alternate provider is enabled.
- The alternate model supports required capabilities.
- Data-sharing policies allow it.
- The task budget allows it.

---

# 12. Database Schema

PostgreSQL is the authoritative data store.

The following is the initial logical schema. UUID identifiers, foreign keys, ownership constraints and migrations must be implemented consistently.

## 12.1 Core entities

| Table | Important fields |
|---|---|
| users | id, email, email_verified, email_verified_at, password_hash, full_name, avatar_url, is_active, failed_login_attempts, locked_until, created_at, updated_at |
| user_sessions | id, user_id, family_id, refresh_token_hash, device_name, user_agent, ip_address, auth_method, created_at, last_used_at, expires_at, revoked_at, revoke_reason, replaced_by_session_id |
| email_verification_tokens | id, user_id, email, token_hash, expires_at, used_at, created_at |
| password_reset_tokens | id, user_id, token_hash, expires_at, used_at, requested_ip, created_at |
| oauth_identities | id, user_id, provider, provider_user_id, email, email_verified, profile_json, created_at, updated_at |
| devices | id, user_id, name, public_key, status |
| conversations | id, user_id, title, created_at |
| messages | id, conversation_id, role, content, created_at |
| agents | id, owner_id, name, description, agent_type |
| agent_versions | id, agent_id, version, definition_json |
| agent_tools | id, agent_version_id, tool_name |
| tasks | id, user_id, conversation_id, title, status, priority |
| task_plans | id, task_id, revision, graph_json, status |
| task_steps | id, plan_id, step_key, agent_version_id, status |
| executions | id, task_id, step_id, location, status |
| approvals | id, execution_id, action_hash, status, expires_at |
| tool_invocations | id, execution_id, tool_name, status |
| memories | id, user_id, memory_type, content, embedding |
| knowledge_documents | id, user_id, title, source, status |
| document_chunks | id, document_id, content, embedding |
| workflows | id, owner_id, name, definition_json |
| model_configs | id, owner_id, provider, model_id, configuration |
| audit_logs | id, user_id, action, resource_type, resource_id |
| task_events | id, task_id, event_type, payload, created_at |

## 12.2 Important relationships

- One user can own multiple devices.
- One user can create multiple conversations.
- One conversation contains multiple messages.
- One user can own multiple agents.
- One agent can have multiple immutable versions.
- One task can have multiple plan revisions.
- One plan contains multiple dependent task steps.
- One task step can have multiple execution attempts.
- One execution can produce multiple tool invocations.
- One execution can require multiple approvals.
- One user can own multiple memories and knowledge documents.

## 12.3 Initial PostgreSQL DDL

> **Milestone Migration Scope:** M1 creates only the 6 M1 foundation tables (`users`, `user_sessions`, `email_verification_tokens`, `password_reset_tokens`, `oauth_identities`, `audit_logs`). M2–M4 domain tables and `CREATE EXTENSION IF NOT EXISTS vector` are introduced incrementally in their respective milestone migrations.

### 12.3.1 M1 Foundation DDL (Auth, Sessions, OAuth & Audit)

```sql
CREATE TABLE users (
    id UUID PRIMARY KEY,
    email TEXT UNIQUE NOT NULL,
    email_verified BOOLEAN NOT NULL DEFAULT FALSE,
    email_verified_at TIMESTAMPTZ,
    password_hash TEXT,
    full_name TEXT,
    avatar_url TEXT,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    failed_login_attempts INTEGER NOT NULL DEFAULT 0,
    locked_until TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE user_sessions (
    id UUID PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    family_id UUID NOT NULL,
    refresh_token_hash TEXT UNIQUE NOT NULL,
    device_name TEXT,
    user_agent TEXT,
    ip_address TEXT,
    auth_method TEXT NOT NULL DEFAULT 'password',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_used_at TIMESTAMPTZ,
    expires_at TIMESTAMPTZ NOT NULL,
    revoked_at TIMESTAMPTZ,
    revoke_reason TEXT,
    replaced_by_session_id UUID REFERENCES user_sessions(id) ON DELETE SET NULL
);

CREATE TABLE email_verification_tokens (
    id UUID PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    token_hash TEXT UNIQUE NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    used_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE password_reset_tokens (
    id UUID PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT UNIQUE NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    used_at TIMESTAMPTZ,
    requested_ip TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE oauth_identities (
    id UUID PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider TEXT NOT NULL,
    provider_user_id TEXT NOT NULL,
    email TEXT NOT NULL,
    email_verified BOOLEAN NOT NULL DEFAULT FALSE,
    profile_json JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(provider, provider_user_id)
);

CREATE TABLE audit_logs (
    id UUID PRIMARY KEY,
    user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    action TEXT NOT NULL,
    resource_type TEXT,
    resource_id UUID,
    ip_address TEXT,
    user_agent TEXT,
    status TEXT NOT NULL DEFAULT 'success',
    metadata JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_users_email ON users(email);
CREATE INDEX idx_user_sessions_user_id ON user_sessions(user_id);
CREATE INDEX idx_user_sessions_family_id ON user_sessions(family_id);
CREATE INDEX idx_user_sessions_expires_at ON user_sessions(expires_at);
CREATE INDEX idx_email_verification_user_id ON email_verification_tokens(user_id);
CREATE INDEX idx_password_reset_user_id ON password_reset_tokens(user_id);
CREATE INDEX idx_oauth_identities_user_id ON oauth_identities(user_id);
CREATE INDEX idx_audit_logs_user_created ON audit_logs(user_id, created_at);
CREATE INDEX idx_audit_logs_action ON audit_logs(action);
```

### 12.3.2 Subsequent Milestone DDL (M2–M4 Target Schema)

```sql
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE devices (
    id UUID PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users(id),
    name TEXT NOT NULL,
    public_key TEXT,
    status TEXT NOT NULL DEFAULT 'offline',
    last_seen_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE conversations (
    id UUID PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users(id),
    title TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE messages (
    id UUID PRIMARY KEY,
    conversation_id UUID NOT NULL
        REFERENCES conversations(id),
    role TEXT NOT NULL,
    content JSONB NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE agents (
    id UUID PRIMARY KEY,
    owner_id UUID REFERENCES users(id),
    name TEXT NOT NULL,
    description TEXT,
    agent_type TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active',
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE agent_versions (
    id UUID PRIMARY KEY,
    agent_id UUID NOT NULL REFERENCES agents(id),
    version INTEGER NOT NULL,
    definition_json JSONB NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE(agent_id, version)
);

CREATE TABLE tasks (
    id UUID PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users(id),
    conversation_id UUID REFERENCES conversations(id),
    title TEXT NOT NULL,
    objective TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'created',
    autonomy_level TEXT NOT NULL DEFAULT 'assisted',
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE task_plans (
    id UUID PRIMARY KEY,
    task_id UUID NOT NULL REFERENCES tasks(id),
    revision INTEGER NOT NULL,
    graph_json JSONB NOT NULL,
    status TEXT NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE(task_id, revision)
);

CREATE TABLE task_steps (
    id UUID PRIMARY KEY,
    plan_id UUID NOT NULL REFERENCES task_plans(id),
    step_key TEXT NOT NULL,
    agent_version_id UUID REFERENCES agent_versions(id),
    description TEXT NOT NULL,
    dependencies JSONB NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'pending',
    input_json JSONB,
    output_json JSONB,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE(plan_id, step_key)
);

CREATE TABLE executions (
    id UUID PRIMARY KEY,
    task_id UUID NOT NULL REFERENCES tasks(id),
    step_id UUID REFERENCES task_steps(id),
    execution_location TEXT NOT NULL,
    status TEXT NOT NULL,
    attempt INTEGER NOT NULL DEFAULT 1,
    started_at TIMESTAMPTZ,
    finished_at TIMESTAMPTZ,
    error_json JSONB
);

CREATE TABLE approvals (
    id UUID PRIMARY KEY,
    execution_id UUID NOT NULL REFERENCES executions(id),
    action_hash TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    requested_at TIMESTAMPTZ DEFAULT NOW(),
    expires_at TIMESTAMPTZ,
    decided_at TIMESTAMPTZ,
    decided_by UUID REFERENCES users(id)
);

CREATE TABLE memories (
    id UUID PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users(id),
    memory_type TEXT NOT NULL,
    content TEXT NOT NULL,
    embedding VECTOR(768),
    source TEXT,
    confidence REAL,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE tool_invocations (
    id UUID PRIMARY KEY,
    execution_id UUID NOT NULL REFERENCES executions(id),
    tool_name TEXT NOT NULL,
    input_hash TEXT NOT NULL,
    status TEXT NOT NULL,
    result_reference TEXT,
    duration_ms INTEGER,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE audit_logs (
    id UUID PRIMARY KEY,
    user_id UUID REFERENCES users(id),
    action TEXT NOT NULL,
    resource_type TEXT,
    resource_id UUID,
    metadata JSONB,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE task_events (
    id UUID PRIMARY KEY,
    task_id UUID NOT NULL REFERENCES tasks(id),
    sequence BIGINT NOT NULL,
    event_type TEXT NOT NULL,
    payload JSONB NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE(task_id, sequence)
);

CREATE INDEX idx_tasks_user_status
    ON tasks(user_id, status);

CREATE INDEX idx_executions_task
    ON executions(task_id);

CREATE INDEX idx_memories_user_type
    ON memories(user_id, memory_type);

CREATE INDEX idx_task_events_task_sequence
    ON task_events(task_id, sequence);
```

**Schema implementation notes:**

- UUIDs should be generated by the application or database.
- Use migrations rather than editing production schemas manually.
- Add ownership constraints to all user-facing queries.
- Add indexes for foreign keys and frequent filters.
- Add a separate knowledge-document and chunk schema.
- Configure the vector dimension to match the chosen embedding model. The 768 dimension above is an initial example, not a permanent provider requirement.
- Use pgvector indexes when the dataset size and query profile justify them.
- Store large generated files in object storage, not PostgreSQL JSON fields.
- Encrypt sensitive credentials separately.
- Restrict access to memory and documents by owner and classification.

---

# 13. API Architecture Contracts

Base prefix: `/api/v1`

## System Health

| Method | Endpoint | Purpose |
|---|---|---|
| GET | /health | Service liveness probe |
| GET | /ready | Service readiness (PostgreSQL + Redis checks) |

## Authentication

| Method | Endpoint | Purpose |
|---|---|---|
| POST | /auth/register | Create email/password account and send verification email |
| POST | /auth/login | Authenticate with email/password and issue session tokens |
| POST | /auth/refresh | Rotate refresh token and issue new access token |
| POST | /auth/logout | Revoke current session |
| POST | /auth/logout-all | Revoke all active sessions for current user |
| GET | /auth/me | Get current authenticated user profile |
| POST | /auth/verify-email | Verify email address with single-use token |
| POST | /auth/resend-verification | Resend email verification link |
| POST | /auth/forgot-password | Request password reset email |
| POST | /auth/reset-password | Complete password reset and revoke active sessions |
| POST | /auth/change-password | Change password for authenticated user and revoke other sessions |
| GET | /auth/sessions | List active/recent user sessions and devices |
| DELETE | /auth/sessions/{session_id} | Revoke a specific owned session |
| GET | /auth/oauth/google/start | Start Google OAuth 2.0 PKCE flow |
| GET | /auth/oauth/google/callback | Complete Google OAuth 2.0 callback, safe link, and session issue |
| GET | /auth/oauth/identities | List linked OAuth identities |
| DELETE | /auth/oauth/identities/{provider} | Unlink OAuth identity (blocked if sole login method) |

## Conversations

| Method | Endpoint | Purpose |
|---|---|---|
| POST | /conversations | Create conversation |
| GET | /conversations | List conversations |
| GET | /conversations/{id} | Conversation details |
| POST | /conversations/{id}/messages | Send message |

## Tasks

| Method | Endpoint | Purpose |
|---|---|---|
| POST | /tasks | Create task |
| GET | /tasks | List tasks |
| GET | /tasks/{id} | Task details |
| POST | /tasks/{id}/cancel | Cancel task |
| POST | /tasks/{id}/retry | Retry failed task |
| GET | /tasks/{id}/events | Retrieve task events |

## Agents

| Method | Endpoint | Purpose |
|---|---|---|
| GET | /agents | List available agents |
| POST | /agents | Create agent |
| GET | /agents/{id} | Agent details |
| PATCH | /agents/{id} | Update agent |
| POST | /agents/{id}/versions | Create new version |
| POST | /agents/{id}/validate | Validate definition |
| POST | /agents/dynamic | Create temporary agent |

## Approvals

| Method | Endpoint | Purpose |
|---|---|---|
| GET | /approvals | Pending approvals |
| GET | /approvals/{id} | Approval details |
| POST | /approvals/{id}/approve | Approve |
| POST | /approvals/{id}/reject | Reject |

## Memory

| Method | Endpoint | Purpose |
|---|---|---|
| GET | /memories | List memories |
| POST | /memories | Create memory |
| POST | /memories/search | Semantic retrieval |
| PATCH | /memories/{id} | Update memory |
| DELETE | /memories/{id} | Delete memory |

## Workflows

| Method | Endpoint | Purpose |
|---|---|---|
| GET | /workflows | List workflows |
| POST | /workflows | Create workflow |
| GET | /workflows/{id} | Workflow details |
| POST | /workflows/{id}/run | Execute workflow |

## WebSocket

`/api/v1/ws/tasks/{task_id}`

Streams:
- Task status.
- Planning progress.
- Agent assignments.
- Tool activity.
- Approval requests.
- Execution logs.
- Verification results.
- Final output.

All endpoints require authentication and ownership validation.

---

# 14. API Data Contracts

## Task creation request

```json
{
  "conversation_id": "uuid",
  "objective": "Analyze the supplied sales dataset",
  "autonomy_level": "supervised",
  "execution_preferences": {
    "location": "hybrid",
    "model_policy": "automatic"
  }
}
```

## Task creation response

```json
{
  "task_id": "uuid",
  "status": "created",
  "message": "Task accepted"
}
```

## Task event contract

```json
{
  "event_id": "uuid",
  "task_id": "uuid",
  "sequence": 12,
  "type": "agent.started",
  "timestamp": "ISO-8601",
  "data": {
    "agent_id": "uuid",
    "step_id": "uuid"
  }
}
```

## Standard error contract

```json
{
  "error": {
    "code": "APPROVAL_REQUIRED",
    "message": "This operation requires approval",
    "request_id": "uuid",
    "details": {}
  }
}
```

Events should be persisted before being broadcast. Clients should be able to reconnect using the last received event sequence and retrieve missed events.

---

# 15. Memory Architecture

## 15.1 Memory pipeline

```text
Task / Conversation
       |
       v
Memory Candidate Extraction
       |
       v
Validation & Classification
       |
       v
User Permission Check
       |
       v
Embedding Generation
       |
       v
PostgreSQL + pgvector
       |
       v
Semantic Retrieval
       |
       v
Context Assembly
```

## 15.2 Memory categories

| Category | Example |
|---|---|
| Semantic | User prefers concise reports |
| Episodic | Previous project execution |
| Procedural | Approved workflow template |
| Conversational | Recent chat context |
| Knowledge | Indexed project documentation |

## 15.3 Memory safety

- User data must be isolated.
- Sensitive content must not be embedded without authorization.
- Memories need source provenance.
- Retrieval must respect access control.
- Users must be able to inspect and delete memories.
- Memory extraction must be validated rather than blindly trusting model-generated statements.

---

# 16. Security and Reliability Requirements

## Authentication
- Short-lived JWT Bearer access tokens + database-backed, SHA-256 hashed, rotating, revocable refresh tokens (`user_sessions`).
- Refresh token rotation with family-wide reuse detection and automatic family revocation.
- Password hashing with Argon2id (`argon2-cffi`), supporting passwordless OAuth-only users (`password_hash` nullable).
- Single-use, expiring, SHA-256 hashed email verification and password reset tokens.
- Google OAuth 2.0 sign-in with single-use Redis-backed state/nonce validation and S256 PKCE.
- Safe OAuth account linking: never auto-link a Google login to an unverified existing email account.
- Brute-force protection (per-account lockout after repeated failed logins) and Redis-backed rate limiting on auth endpoints.
- Secure cookie attributes (`HttpOnly`, `SameSite`, configurable `Secure`) and double-submit CSRF validation when cookie-based refresh auth is used.
- Backend-only transactional email credentials (`RESEND_API_KEY`) behind a provider abstraction (`EmailProvider` + `ResendEmailProvider`).
- Device/session listing, per-session revocation, and logout-all-devices controls with security audit logging.

## Authorization
- User ownership checks.
- Tool-level permissions.
- Agent capability restrictions.
- Workspace-level filesystem permissions.
- Explicit execution approval.

## Sandbox
- Non-root containers.
- CPU, memory and execution-time limits.
- Restricted network access.
- Read-only base images.
- Dedicated temporary workspaces.
- No host Docker socket exposure.
- No unrestricted host mounts.

## Prompt injection protection
- Treat external documents as untrusted data.
- Separate instructions from retrieved content.
- Validate every tool action outside the LLM.
- Never let retrieved text change permissions.
- Restrict browser and document tool capabilities.

## Reliability
- Idempotency keys for retryable operations.
- Persistent execution state.
- Bounded retries with backoff.
- Worker heartbeat monitoring.
- Cancellation propagation.
- Dead-letter handling for exhausted jobs.
- Database transaction boundaries.
- Recovery after backend restarts.

---

# 17. Testing and Evaluation Framework

## Testing layers

| Test type | Scope |
|---|---|
| Unit | Planner, policies, agents, memory |
| Integration | Database, queue, providers |
| API | Authentication and endpoint contracts |
| Runtime | Tool execution and cancellation |
| Security | Permissions, sandbox, prompt injection |
| UI | Desktop and web workflows |
| End-to-end | Complete autonomous tasks |

## Benchmark design

Create an ATLAS benchmark of 50–100 controlled tasks.

Initial task categories:
- Research.
- Coding.
- Data analysis.
- Document generation.
- File management.
- Multi-agent workflows.

## Evaluation metrics

| Metric | Measurement |
|---|---|
| Task completion rate | Successful tasks / total tasks |
| Plan validity | Valid dependency graphs / total plans |
| Agent selection accuracy | Correct selections / evaluated selections |
| Tool success rate | Successful calls / total calls |
| Recovery rate | Recovered failures / recoverable failures |
| Approval accuracy | Correct policy decisions / evaluated decisions |
| Memory relevance | Human-rated retrieval relevance |
| Execution latency | End-to-end completion time |
| Cost efficiency | Provider and infrastructure cost per task |

Run comparative experiments:
1. Single-agent baseline.
2. Multi-agent without adaptive replanning.
3. Multi-agent with replanning and verification.

Record datasets, model versions, prompts, configurations and random seeds where applicable.

---

# 18. Development Roadmap — 16 Weeks

## M1 — Foundation (Weeks 1–2)

Deliverables:
- Monorepo (`pnpm` workspace + Python 3.13 `uv` backend + `@atlas/shared-types`).
- FastAPI application with `/api/v1/health`, `/api/v1/ready`, request ID tracking, and standard error envelope.
- Docker Compose infrastructure (PostgreSQL `pgvector/pgvector:pg17` + Redis `redis:7-alpine` for Docker Desktop + WSL2) and Alembic async migrations for the 6 M1 foundation tables (`users`, `user_sessions`, `email_verification_tokens`, `password_reset_tokens`, `oauth_identities`, `audit_logs`).
- Redis client and ARQ worker bootstrap.
- Complete M1 Authentication subsystem: email/password registration & login (Argon2id), email verification & resend, forgot/reset/change password, short-lived JWT + rotating/revocable refresh tokens with reuse detection, session/device management, logout current & all devices, Google OAuth 2.0 (PKCE + state + safe linking), rate limiting, brute-force lockout, CSRF/cookie protection, and security audit logs.
- Transactional email provider abstraction + `ResendEmailProvider` + in-memory test provider.
- LLM `LLMProvider` abstraction + `MockLLMProvider` + `GeminiAdapter` (preserving provider-agnostic routing for future `OllamaAdapter` and cloud adapters).
- Basic Next.js web shell and Electron desktop shell.
- Structured JSON logging (with secret redaction) and automated test infrastructure (Pytest + HTTPX + Vitest).

Acceptance criteria:
- Backend, web, and desktop shells run independently.
- Database migrations (`upgrade`, `downgrade`, `upgrade`) execute cleanly for the 6 M1 foundation tables.
- Complete email/password auth, verification, password recovery, session management, reuse detection, rate limiting, and Google OAuth PKCE flows work and are tested.
- Email abstraction supports Resend (credentials kept backend-only) and mock testing.
- `LLMProvider` contract works with `MockLLMProvider` and `GeminiAdapter` producing validated structured Pydantic responses.
- Automated test baseline (`pytest`, `ruff`, `vitest`, TypeScript typecheck, web/desktop builds) passes.

## M2 — Intelligence & Planning (Weeks 3–5)

Deliverables:
- Intent extraction.
- Task planner.
- DAG representation.
- Agent registry.
- Four initial agent definitions.
- Persistent task states.
- Event system.

Acceptance criteria:
- A user goal produces a validated plan.
- Plan dependencies are respected.
- Agent assignment is recorded.
- Task state survives backend restart.
- Invalid plans are rejected.

## M3 — Tool Execution (Weeks 6–8)

Deliverables:
- Tool registry.
- Browser tool.
- File tools.
- Python executor.
- Sandboxed terminal executor.
- Local desktop bridge.
- Approval and policy engine.

Acceptance criteria:
- Tools require declared schemas.
- Restricted filesystem operations work.
- Local bridge authenticates securely.
- High-risk actions require approval.
- Sandbox resource limits are enforced.
- Execution logs are persisted.

## M4 — Memory & Knowledge (Weeks 9–10)

Deliverables:
- Conversation memory.
- Episodic memory.
- Semantic retrieval.
- Embedding integration.
- Knowledge-document indexing.
- Memory inspection interface.

Acceptance criteria:
- Relevant context can be retrieved.
- User isolation is enforced.
- Memory provenance is stored.
- Deletion works.
- Memory retrieval does not bypass permissions.

## M5 — Hybrid Interfaces (Weeks 11–12)

Deliverables:
- Web dashboard.
- Electron desktop interface.
- Real-time event updates.
- Task monitoring.
- Approval center.
- Agent management.
- Local bridge status.

Acceptance criteria:
- Both applications connect to one backend.
- Task updates appear in real time.
- Approvals work from the dashboard.
- Desktop can execute permitted local tasks.
- Connection interruptions recover safely.

## M6 — Advanced Intelligence (Weeks 13–14)

Deliverables:
- Multi-agent delegation.
- Dynamic temporary agents.
- Replanning.
- Model routing.
- Verification engine.
- Workflow templates.

Acceptance criteria:
- At least two agents collaborate successfully.
- Dynamic agents are capability-restricted.
- Failed steps can be replanned within limits.
- Model routing respects privacy restrictions.
- Verification can reject an invalid output.

## M7 — Testing & Final Delivery (Weeks 15–16)

Deliverables:
- Full integration testing.
- Security testing.
- Benchmark execution.
- Performance profiling.
- Docker deployment.
- Documentation.
- Final demonstration.

Acceptance criteria:
- Core end-to-end scenarios pass.
- No critical unresolved security issues.
- Task recovery works.
- Evaluation results are documented.
- Web and desktop applications are demonstrable.
- Installation and setup instructions are complete.

---

# 19. MVP Acceptance Scenarios

ATLAS v1.0 must successfully demonstrate the following:

**Scenario 1: Research**
User requests research on a topic. Research Agent gathers information, preserves source references and generates a summary.

**Scenario 2: Data Analysis**
User provides a CSV. Data Analyst cleans and analyzes it, generates visualizations and creates a report.

**Scenario 3: Development**
User provides an authorized repository workspace. Developer Agent inspects the project, identifies an issue, proposes changes, requests appropriate approval and executes permitted modifications.

**Scenario 4: Multi-Agent Collaboration**
User requests a research-backed proposal. Research Agent gathers information, Data Analyst evaluates available data and Document Agent produces the final artifact.

**Scenario 5: Adaptive Autonomy**
ATLAS independently executes an authorized low-risk operation but requests approval before a sensitive operation.

**Scenario 6: Hybrid Execution**
A desktop task uses a local workspace and local execution while cloud model inference is used only when allowed by the configured data-sharing policy.

**Scenario 7: Failure Recovery**
A worker fails during a task. ATLAS detects the failure, records it, retries or replans within configured limits and produces an accurate completion report.

---

# 20. Definition of Done

A feature is complete only when:

1. Its implementation is functional.
2. Its input and output contracts are defined.
3. Authorization checks are implemented.
4. Unit tests pass.
5. Relevant integration tests pass.
6. Errors are handled.
7. Logs and execution events are available.
8. Documentation is updated.
9. No known critical security defect remains.

A successful model response alone does not qualify as a completed feature.

# 21. Final Engineering Priorities

Priority 1:
- Reliable orchestration.
- Persistent execution.
- Safe tool runtime.
- Permission enforcement.

Priority 2:
- Multi-agent coordination.
- Memory.
- Hybrid execution.
- Provider routing.

Priority 3:
- Dynamic agents.
- Advanced workflow builder.
- Voice.
- Plugin ecosystem.

**Final engineering principle: Build reliability before autonomy, and autonomy before complexity.**

ATLAS must be able to complete a small number of tasks reliably before we expand its capabilities.