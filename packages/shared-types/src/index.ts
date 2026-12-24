export interface ApiErrorDetail {
  code: string;
  message: string;
  request_id: string;
  details: Record<string, unknown>;
}

export interface ApiErrorEnvelope {
  error: ApiErrorDetail;
}

export interface HealthResponse {
  status: "ok";
  service: string;
  version: string;
  environment: string;
}

export interface ComponentStatus {
  status: "ok" | "error";
  detail?: string | null;
}

export interface ReadyResponse {
  status: "ready" | "degraded";
  components: {
    database: ComponentStatus;
    redis: ComponentStatus;
  };
}

export type RoleName = "SUPER_ADMIN" | "ADMIN" | "USER";

export type UserAccountStatus =
  | "active"
  | "deactivated"
  | "suspended"
  | "pending_deletion"
  | "deleted";

export interface UserProfile {
  id: string;
  email: string;
  email_verified: boolean;
  email_verified_at: string | null;
  full_name: string | null;
  avatar_url: string | null;
  is_active: boolean;
  account_status: UserAccountStatus;
  has_password: boolean;
  roles: RoleName[];
  created_at: string;
}

export interface UserProfileDetail extends UserProfile {
  bio: string | null;
  timezone: string;
  locale: string;
  permissions: string[];
  updated_at: string;
  deactivated_at: string | null;
  deletion_requested_at: string | null;
  deletion_scheduled_for: string | null;
}

export interface UpdateProfileRequest {
  full_name?: string | null;
  bio?: string | null;
  avatar_url?: string | null;
  timezone?: string;
  locale?: string;
}

export type ThemePreference = "system" | "dark" | "light";
export type AutonomyLevel = "supervised" | "assisted" | "autonomous";
export type ExecutionLocation = "local" | "remote" | "hybrid";

export interface UserPreferences {
  theme: ThemePreference;
  email_notifications: boolean;
  security_alerts_email: boolean;
  product_updates_email: boolean;
  default_autonomy_level: AutonomyLevel;
  default_execution_location: ExecutionLocation;
  data_sharing_opt_in: boolean;
  updated_at: string;
}

export interface UpdatePreferencesRequest {
  theme?: ThemePreference;
  email_notifications?: boolean;
  security_alerts_email?: boolean;
  product_updates_email?: boolean;
  default_autonomy_level?: AutonomyLevel;
  default_execution_location?: ExecutionLocation;
  data_sharing_opt_in?: boolean;
}

export interface DeactivateAccountRequest {
  password?: string;
  reason?: string;
}

export interface DeleteAccountRequest {
  password?: string;
  confirmation: "DELETE MY ACCOUNT";
  immediate?: boolean;
}

export interface SecurityEvent {
  id: string;
  event_type: string;
  severity: string;
  ip_address: string | null;
  user_agent: string | null;
  metadata: Record<string, unknown> | null;
  created_at: string;
}

export interface PaginatedSecurityEvents {
  items: SecurityEvent[];
  total: number;
  limit: number;
  offset: number;
}

export interface AdminUserSummary {
  id: string;
  email: string;
  email_verified: boolean;
  full_name: string | null;
  is_active: boolean;
  account_status: UserAccountStatus;
  roles: RoleName[];
  created_at: string;
  updated_at: string;
}

export interface AdminUserDetail extends AdminUserSummary {
  avatar_url: string | null;
  bio: string | null;
  timezone: string;
  locale: string;
  has_password: boolean;
  failed_login_attempts: number;
  locked_until: string | null;
  deactivated_at: string | null;
  deletion_requested_at: string | null;
  deletion_scheduled_for: string | null;
  deleted_at: string | null;
  active_session_count: number;
  oauth_providers: string[];
}

export interface PaginatedAdminUsers {
  items: AdminUserSummary[];
  total: number;
  limit: number;
  offset: number;
}

export interface AdminUpdateUserStatusRequest {
  account_status: "active" | "deactivated" | "suspended";
  reason?: string;
}

export interface AdminUpdateUserRolesRequest {
  roles: RoleName[];
}

export interface RoleSummary {
  id: string;
  name: string;
  description: string;
  is_system: boolean;
  permissions: string[];
}

export interface AuditLogEntry {
  id: string;
  user_id: string | null;
  action: string;
  resource_type: string | null;
  resource_id: string | null;
  ip_address: string | null;
  user_agent: string | null;
  status: string;
  metadata: Record<string, unknown> | null;
  created_at: string;
}

export interface PaginatedAuditLogs {
  items: AuditLogEntry[];
  total: number;
  limit: number;
  offset: number;
}

export interface WebAuthResponse {
  access_token: string;
  token_type: "bearer";
  expires_in: number;
  session_id: string;
  user: UserProfile;
}

export interface TokenPairResponse extends WebAuthResponse {
  refresh_token: string;
}

export interface MessageResponse {
  message: string;
}

export interface SessionInfo {
  id: string;
  device_name: string | null;
  user_agent: string | null;
  ip_address: string | null;
  auth_method: string;
  created_at: string;
  last_used_at: string | null;
  expires_at: string;
  revoked_at: string | null;
  revoke_reason: string | null;
  is_current: boolean;
}

export interface OAuthIdentityInfo {
  id: string;
  provider: string;
  email: string;
  email_verified: boolean;
  created_at: string;
}

export interface OAuthStartResponse {
  authorization_url: string;
  state: string;
}

export interface RegisterRequest {
  email: string;
  password: string;
  full_name?: string;
  device_name?: string;
}

export interface LoginRequest {
  email: string;
  password: string;
  device_name?: string;
}

export interface RefreshRequest {
  refresh_token?: string;
}

export interface VerifyEmailRequest {
  token: string;
}

export interface ResendVerificationRequest {
  email: string;
}

export interface ForgotPasswordRequest {
  email: string;
}

export interface ResetPasswordRequest {
  token: string;
  new_password: string;
}

export interface ChangePasswordRequest {
  current_password?: string;
  new_password: string;
}

// =============================================================================
// Milestone 3 — Tools, Execution Engine, Approvals, Policy & Desktop Bridge
// =============================================================================

export type RiskClass = "low" | "medium" | "high" | "critical";
export type ExecutionTarget = "remote" | "sandbox_python" | "sandbox_terminal" | "local_desktop";
export type DataClassification = "public" | "internal" | "confidential" | "local_private";
export type ExecutionStatus =
  | "created"
  | "evaluating"
  | "awaiting_approval"
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "denied"
  | "cancelled"
  | "timed_out"
  | "expired";
export type ApprovalStatus = "pending" | "approved" | "rejected" | "expired" | "cancelled";
export type PolicyDecisionType = "allow" | "require_approval" | "deny";
export type DeviceStatus = "offline" | "online" | "revoked";
export type WorkspaceAccessMode = "read_only" | "read_write";

export interface ToolDefinitionItem {
  id: string | null;
  name: string;
  version: string;
  display_name: string;
  description: string;
  category: string;
  input_schema: Record<string, unknown>;
  output_schema: Record<string, unknown>;
  schema_hash: string;
  default_risk_class: RiskClass;
  allowed_targets: ExecutionTarget[];
  default_target: ExecutionTarget;
  required_permissions: string[];
  timeout_seconds: number;
  max_timeout_seconds: number;
  max_output_bytes: number;
  requires_workspace: boolean;
  supports_cancellation: boolean;
  network_access: boolean;
  is_prohibited_autonomous: boolean;
  is_enabled: boolean;
  updated_at: string | null;
}

export interface ToolListResponse {
  items: ToolDefinitionItem[];
  total: number;
}

export interface UpdateToolEnabledRequest {
  is_enabled: boolean;
}

export interface CreateExecutionRequest {
  tool_name: string;
  tool_version?: string | null;
  arguments?: Record<string, unknown>;
  execution_target?: ExecutionTarget | null;
  device_id?: string | null;
  workspace_id?: string | null;
  autonomy_level?: AutonomyLevel | null;
  data_classification?: DataClassification;
  timeout_seconds?: number | null;
  idempotency_key?: string | null;
  approval_ttl_seconds?: number | null;
  task_id?: string | null;
  step_id?: string | null;
  agent_version_id?: string | null;
}

export interface ExecutionSummary {
  id: string;
  user_id: string;
  task_id: string | null;
  step_id: string | null;
  agent_version_id: string | null;
  tool_name: string;
  tool_version: string;
  execution_location: string;
  device_id: string | null;
  workspace_id: string | null;
  status: ExecutionStatus | string;
  autonomy_level: AutonomyLevel | string;
  data_classification: DataClassification | string;
  risk_class: RiskClass | string;
  attempt: number;
  idempotency_key: string | null;
  input_hash: string;
  input_redacted_json: Record<string, unknown>;
  output_json: Record<string, unknown> | null;
  error_json: Record<string, unknown> | null;
  timeout_seconds: number;
  started_at: string | null;
  finished_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ToolInvocationItem {
  id: string;
  execution_id: string;
  attempt: number;
  tool_name: string;
  tool_version: string;
  execution_location: string;
  input_hash: string;
  status: string;
  exit_code: number | null;
  output_bytes: number;
  duration_ms: number | null;
  error_code: string | null;
  created_at: string;
}

export interface ExecutionArtifactItem {
  id: string;
  execution_id: string;
  filename: string;
  media_type: string;
  sha256: string;
  size_bytes: number;
  created_at: string;
}

export interface PolicyDecisionItem {
  id: string;
  execution_id: string;
  user_id: string;
  policy_version: string;
  decision: PolicyDecisionType | string;
  risk_class: RiskClass | string;
  resolved_target: ExecutionTarget | string;
  action_hash: string;
  reason_codes: string[];
  context_snapshot_json: Record<string, unknown>;
  created_at: string;
}

export interface ApprovalItem {
  id: string;
  execution_id: string;
  user_id: string;
  request_sequence: number;
  action_hash: string;
  action_summary_json: Record<string, unknown>;
  risk_class: RiskClass | string;
  status: ApprovalStatus | string;
  requested_at: string;
  expires_at: string;
  decided_at: string | null;
  decided_by: string | null;
  decision_reason: string | null;
  consumed_at: string | null;
  consumed_by_attempt: number | null;
}

export interface ExecutionDetailResponse {
  execution: ExecutionSummary;
  invocations: ToolInvocationItem[];
  artifacts: ExecutionArtifactItem[];
  policy_decisions: PolicyDecisionItem[];
  approvals: ApprovalItem[];
}

export interface PaginatedExecutionsResponse {
  items: ExecutionSummary[];
  total: number;
  limit: number;
  offset: number;
}

export interface PaginatedApprovalsResponse {
  items: ApprovalItem[];
  total: number;
  limit: number;
  offset: number;
}

export interface EnrollDeviceRequest {
  name: string;
  platform: "windows" | "macos" | "linux";
  public_key: string;
}

export interface DeviceItem {
  id: string;
  user_id: string;
  name: string;
  platform: string;
  key_fingerprint: string;
  status: DeviceStatus | string;
  last_seen_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

export interface RegisterWorkspaceRequest {
  device_id: string;
  label: string;
  root_path_hash: string;
  display_path: string;
  access_mode?: WorkspaceAccessMode;
}

export interface WorkspaceItem {
  id: string;
  user_id: string;
  device_id: string;
  label: string;
  root_path_hash: string;
  display_path: string;
  access_mode: WorkspaceAccessMode | string;
  is_active: boolean;
  created_at: string;
}

export interface BridgeTicketRequest {
  device_id: string;
}

export interface BridgeTicketResponse {
  ticket: string;
  expires_in: number;
  device_id: string;
}

// =============================================================================
// Intelligence & Planning — Agents, Versioned DAG Plans, Steps & Task Events
// =============================================================================

export type AgentType = "builtin" | "custom" | "dynamic";
export type AgentStatus = "active" | "archived" | "expired";
export type TaskStatus =
  | "created"
  | "understanding"
  | "planning"
  | "awaiting_approval"
  | "ready"
  | "running"
  | "replanning"
  | "verifying"
  | "completed"
  | "failed"
  | "cancelled"
  | "expired";
export type TaskPlanStatus =
  | "draft"
  | "validated"
  | "active"
  | "superseded"
  | "rejected"
  | "completed"
  | "failed"
  | "cancelled";
export type TaskStepStatus =
  | "pending"
  | "ready"
  | "awaiting_approval"
  | "running"
  | "completed"
  | "failed"
  | "skipped"
  | "cancelled";

export interface AgentVersionItem {
  id: string;
  agent_id: string;
  version: number;
  instructions: string;
  capabilities: string[];
  allowed_tools: string[];
  model_policy: Record<string, unknown>;
  memory_policy: Record<string, unknown>;
  execution_limits: Record<string, unknown>;
  output_schema: Record<string, unknown>;
  definition_hash: string;
  is_active: boolean;
  created_at: string;
}

export interface AgentItem {
  id: string;
  owner_id: string | null;
  slug: string;
  name: string;
  description: string;
  agent_type: AgentType | string;
  status: AgentStatus | string;
  is_task_scoped: boolean;
  scoped_task_id: string | null;
  created_at: string;
  updated_at: string;
  latest_version: AgentVersionItem | null;
  versions: AgentVersionItem[];
}

export interface CreateAgentRequest {
  slug: string;
  name: string;
  description: string;
  instructions: string;
  capabilities: string[];
  allowed_tools: string[];
  model_policy?: Record<string, unknown>;
  memory_policy?: Record<string, unknown>;
  execution_limits?: Record<string, unknown>;
  output_schema?: Record<string, unknown>;
}

export interface CreateAgentVersionRequest {
  instructions: string;
  capabilities: string[];
  allowed_tools: string[];
  model_policy?: Record<string, unknown>;
  memory_policy?: Record<string, unknown>;
  execution_limits?: Record<string, unknown>;
  output_schema?: Record<string, unknown>;
}

export interface CreateDynamicAgentRequest extends CreateAgentVersionRequest {
  task_id?: string | null;
  name: string;
  description: string;
  slug?: string | null;
}

export interface UpdateAgentRequest {
  name?: string;
  description?: string;
  status?: "active" | "archived" | "expired";
}

export type ValidateAgentRequest = CreateAgentVersionRequest;

export interface AgentValidationResponse {
  valid: boolean;
  errors: string[];
  normalized_tools: string[];
  definition_hash: string | null;
}

export interface CreateTaskRequest {
  objective: string;
  title?: string | null;
  conversation_id?: string | null;
  priority?: number;
  autonomy_level?: AutonomyLevel | null;
  data_classification?: DataClassification;
  execution_preferences?: Record<string, unknown>;
  idempotency_key?: string | null;
  max_retries?: number | null;
  max_replans?: number | null;
}

export interface TaskSummary {
  id: string;
  user_id: string;
  conversation_id: string | null;
  title: string;
  objective: string;
  status: TaskStatus | string;
  priority: number;
  autonomy_level: AutonomyLevel | string;
  data_classification: DataClassification | string;
  execution_preferences_json: Record<string, unknown>;
  intent_json: Record<string, unknown> | null;
  current_plan_id: string | null;
  result_json: Record<string, unknown> | null;
  error_json: Record<string, unknown> | null;
  retry_count: number;
  max_retries: number;
  replan_count: number;
  max_replans: number;
  idempotency_key: string | null;
  started_at: string | null;
  finished_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface TaskPlanItem {
  id: string;
  task_id: string;
  user_id: string;
  revision: number;
  status: TaskPlanStatus | string;
  planner_provider: string;
  planner_model: string;
  graph_json: Record<string, unknown>;
  plan_hash: string;
  validation_errors_json: Array<Record<string, unknown>> | null;
  created_at: string;
}

export interface TaskStepItem {
  id: string;
  plan_id: string;
  task_id: string;
  user_id: string;
  step_key: string;
  step_order: number;
  title: string;
  description: string;
  agent_version_id: string;
  tool_name: string;
  tool_version: string;
  execution_target: ExecutionTarget | string | null;
  dependencies: string[];
  expected_output: string;
  verification_criteria: Record<string, unknown>;
  constraints_json: Record<string, unknown>;
  input_hash: string;
  input_redacted_json: Record<string, unknown>;
  input_purged_at: string | null;
  output_json: Record<string, unknown> | null;
  error_json: Record<string, unknown> | null;
  status: TaskStepStatus | string;
  latest_execution_id: string | null;
  attempt: number;
  max_retries: number;
  started_at: string | null;
  finished_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface TaskEventItem {
  id: string;
  task_id: string;
  sequence: number;
  event_type: string;
  payload: Record<string, unknown>;
  created_at: string;
}

export interface TaskDetailResponse {
  task: TaskSummary;
  plans: TaskPlanItem[];
  steps: TaskStepItem[];
}

export interface PaginatedTasksResponse {
  items: TaskSummary[];
  total: number;
  limit: number;
  offset: number;
}

export interface TaskEventsListResponse {
  task_id: string;
  items: TaskEventItem[];
  total: number;
}

// ---------------------------------------------------------------------------
// M3 / M4 Mutation Request Contracts (added in M5 Wave 0)
// ---------------------------------------------------------------------------

export interface UpdateTaskRequest {
  title?: string | null;
  priority?: number | null;
  autonomy_level?: AutonomyLevel | null;
  execution_preferences?: Record<string, unknown> | null;
}

export interface PlanTaskRequest {
  provider?: string | null;
  replan?: boolean;
}

export interface CancelTaskRequest {
  reason?: string | null;
}

export interface RetryTaskRequest {
  replan?: boolean;
}

export interface ApproveActionRequest {
  expected_action_hash?: string | null;
  reason?: string | null;
}

export interface RejectActionRequest {
  reason?: string | null;
}

export interface CancelApprovalRequest {
  reason?: string | null;
}

export interface CancelExecutionRequest {
  reason?: string | null;
}

export interface RetryExecutionRequest {
  approval_ttl_seconds?: number | null;
}

export interface ReapprovalRequest {
  ttl_seconds?: number | null;
}

// ---------------------------------------------------------------------------
// M5 — Dashboard Summary & Realtime Task Stream Contracts
// ---------------------------------------------------------------------------

export interface DashboardTasksSummary {
  by_status: Record<TaskStatus | string, number>;
  active_total: number;
}

export interface DashboardApprovalsSummary {
  pending_total: number;
  next_expires_at: string | null;
}

export interface DashboardExecutionsSummary {
  active_total: number;
  last_24h_by_status: Record<ExecutionStatus | string, number>;
}

export interface DashboardSummary {
  generated_at: string;
  tasks: DashboardTasksSummary;
  approvals: DashboardApprovalsSummary | null;
  executions: DashboardExecutionsSummary | null;
}

export interface RealtimeTicketRequest {
  task_id: string;
}

export interface RealtimeTicketResponse {
  ticket: string;
  expires_at: string;
  task_id: string;
  ws_path: string;
}

export type TaskStreamCloseCode =
  | 1000
  | 4000
  | 4003
  | 4400
  | 4401
  | 4403
  | 4429
  | 1011;

export type TaskStreamClientFrame =
  | {
      type: "auth";
      ticket: string;
      after_sequence: number;
    }
  | {
      type: "ping";
    };

export type TaskStreamServerFrame =
  | {
      type: "ready";
      task_id: string;
      latest_sequence: number;
      server_time: string;
    }
  | {
      type: "event";
      event: TaskEventItem;
    }
  | {
      type: "heartbeat";
      server_time: string;
    }
  | {
      type: "reauth_required";
      reason: string;
    }
  | {
      type: "error";
      code: string;
      message: string;
    };

// =============================================================================
// Milestone 6 — Memory Engine, Knowledge Pipeline & Task Context Provenance
// =============================================================================

export type MemoryType =
  | "conversational"
  | "preference"
  | "episodic"
  | "semantic"
  | "procedural"
  | "knowledge";
export type MemoryStatus = "active" | "proposed" | "rejected" | "archived" | "expired";
export type MemoryTrustLevel = "verified" | "system_recorded" | "inferred";
export type MemorySourceType =
  | "user"
  | "task"
  | "conversation"
  | "document"
  | "agent_extraction";
export type EmbeddingStatus = "pending" | "ready" | "skipped_policy" | "failed";
export type RetrievalMode = "hybrid" | "lexical_only";

export interface MemoryItem {
  id: string;
  memory_type: MemoryType;
  status: MemoryStatus;
  trust_level: MemoryTrustLevel;
  data_classification: DataClassification | string;
  title: string | null;
  content: string;
  content_hash: string;
  tags: string[];
  metadata: Record<string, unknown>;
  source_type: MemorySourceType;
  source_task_id: string | null;
  source_conversation_id: string | null;
  source_document_id: string | null;
  confidence: number;
  has_embedding: boolean;
  embedding_provider: string | null;
  embedding_model: string | null;
  embedding_dimensions: number | null;
  embedding_status: EmbeddingStatus;
  expires_at: string | null;
  reviewed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface CreateMemoryRequest {
  memory_type: MemoryType;
  title?: string | null;
  content: string;
  data_classification?: DataClassification;
  tags?: string[];
  expires_at?: string | null;
  source_conversation_id?: string | null;
  metadata?: Record<string, unknown>;
}

export interface UpdateMemoryRequest {
  title?: string | null;
  content?: string | null;
  tags?: string[] | null;
  data_classification?: DataClassification | null;
  status?: "active" | "archived" | null;
  expires_at?: string | null;
  clear_expires_at?: boolean;
}

export interface PaginatedMemoriesResponse {
  items: MemoryItem[];
  total: number;
  limit: number;
  offset: number;
}

export interface MemorySearchRequest {
  query: string;
  memory_types?: MemoryType[] | null;
  data_classifications?: DataClassification[] | null;
  source_conversation_id?: string | null;
  include_knowledge?: boolean;
  limit?: number;
}

export interface MemorySearchHit {
  source_kind: "memory" | "knowledge_chunk";
  id: string;
  document_id: string | null;
  title: string | null;
  excerpt: string;
  memory_type: MemoryType | null;
  trust_level: MemoryTrustLevel | null;
  data_classification: DataClassification | string;
  source_type: string | null;
  source_task_id: string | null;
  source_conversation_id: string | null;
  vector_score: number | null;
  lexical_score: number | null;
  rrf_score: number;
  retrieval_mode: RetrievalMode;
  created_at: string;
}

export interface MemorySearchResponse {
  query: string;
  retrieval_mode: RetrievalMode;
  embedding_status: EmbeddingStatus;
  hits: MemorySearchHit[];
  total: number;
}

export interface DeleteMemoryResponse {
  status: "deleted";
  id: string;
}

export type KnowledgeSourceType = "upload" | "text" | "execution_artifact";
export type IndexingStatus =
  | "pending"
  | "indexing"
  | "ready"
  | "ready_lexical_only"
  | "failed";

export interface KnowledgeDocumentItem {
  id: string;
  title: string;
  filename: string;
  media_type: string;
  source_type: KnowledgeSourceType;
  source_artifact_id: string | null;
  data_classification: DataClassification | string;
  sha256: string;
  size_bytes: number;
  indexing_status: IndexingStatus;
  chunk_count: number;
  error_message: string | null;
  tags: string[];
  metadata: Record<string, unknown>;
  indexed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface CreateKnowledgeTextRequest {
  title: string;
  filename?: string;
  content: string;
  media_type?: string | null;
  data_classification?: DataClassification;
  tags?: string[];
  metadata?: Record<string, unknown>;
}

export interface CreateKnowledgeFromArtifactRequest {
  title?: string | null;
  data_classification?: DataClassification;
  tags?: string[];
}

export interface UpdateKnowledgeDocumentRequest {
  title?: string | null;
  tags?: string[] | null;
  data_classification?: DataClassification | null;
}

export interface PaginatedKnowledgeDocumentsResponse {
  items: KnowledgeDocumentItem[];
  total: number;
  limit: number;
  offset: number;
}

export interface DocumentChunkItem {
  id: string;
  document_id: string;
  chunk_index: number;
  content: string;
  char_count: number;
  sha256: string;
  data_classification: DataClassification | string;
  metadata: Record<string, unknown>;
  has_embedding: boolean;
  embedding_provider: string | null;
  embedding_model: string | null;
  embedding_dimensions: number | null;
  embedding_status: EmbeddingStatus;
  created_at: string;
}

export interface PaginatedDocumentChunksResponse {
  items: DocumentChunkItem[];
  total: number;
  limit: number;
  offset: number;
}

export interface DeleteKnowledgeDocumentResponse {
  status: "deleted";
  id: string;
}

export interface TaskMemoryRetrievalItem {
  id: string;
  task_id: string;
  plan_id: string | null;
  source_kind: "memory" | "knowledge_chunk";
  memory_id: string | null;
  document_id: string | null;
  chunk_id: string | null;
  retrieval_mode: RetrievalMode;
  score: number;
  excerpt: string;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface TaskContextResponse {
  task_id: string;
  plan_id: string | null;
  degraded: boolean;
  items: TaskMemoryRetrievalItem[];
  total: number;
}

export interface ExtractTaskMemoriesRequest {
  provider?: string | null;
  mode?: "auto" | "inline" | "async";
}

export interface ExtractTaskMemoriesResponse {
  task_id: string;
  status: "queued" | "completed" | "skipped_policy";
  created_count: number;
  memories: MemoryItem[];
}



