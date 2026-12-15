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
