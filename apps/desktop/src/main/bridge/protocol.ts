export type BridgeConnectionState =
  | "disconnected"
  | "connecting"
  | "authenticating"
  | "connected"
  | "reconnecting"
  | "error";

export interface DesktopBridgeStatus {
  state: BridgeConnectionState;
  deviceId: string | null;
  connectedAt: string | null;
  lastHeartbeatAt: string | null;
  activeExecutionsCount: number;
  lastError: string | null;
}

export type WorkspaceAccessMode = "read_only" | "read_write";

export interface PickedWorkspaceSummary {
  label: string;
  displayPath: string;
  rootPathHash: string;
  accessMode: WorkspaceAccessMode;
}

export type BridgeMessageType =
  | "auth.init"
  | "auth.challenge"
  | "auth.response"
  | "auth.ok"
  | "heartbeat.ping"
  | "heartbeat.pong"
  | "exec.request"
  | "exec.ack"
  | "exec.cancel"
  | "exec.event"
  | "exec.result"
  | "exec.error";

export interface BridgeFrame<TPayload = Record<string, unknown>> {
  protocol_version: 1;
  message_id: string;
  correlation_id: string;
  type: BridgeMessageType;
  timestamp: string;
  payload: TPayload;
}

export interface ExecRequestPayload {
  execution_id: string;
  idempotency_key: string;
  tool_name: string;
  tool_version: string;
  workspace_id: string;
  root_path_hash: string;
  arguments: Record<string, unknown>;
  timeout_seconds: number;
}

export const MAX_BRIDGE_FRAME_BYTES = 262_144;
