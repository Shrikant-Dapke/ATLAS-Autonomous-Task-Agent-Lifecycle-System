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

export interface UserProfile {
  id: string;
  email: string;
  email_verified: boolean;
  email_verified_at: string | null;
  full_name: string | null;
  avatar_url: string | null;
  is_active: boolean;
  has_password: boolean;
  created_at: string;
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
