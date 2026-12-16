import crypto from "node:crypto";
import WebSocket from "ws";

import { DeviceIdentity } from "./device-identity";
import { LocalDesktopExecutor, LocalToolExecutionError } from "./local-executor";
import {
  BridgeConnectionState,
  BridgeFrame,
  DesktopBridgeStatus,
  ExecRequestPayload,
  MAX_BRIDGE_FRAME_BYTES,
} from "./protocol";
import { WorkspaceGuardError } from "./workspace-guard";

export interface BridgeWsClientOptions {
  wsBaseUrl: string;
  requireWss: boolean;
  deviceId: string;
  identity: DeviceIdentity;
  executor: LocalDesktopExecutor;
  fetchTicket: () => Promise<string>;
  onStatusChange?: (status: DesktopBridgeStatus) => void;
  reconnectBaseDelayMs?: number;
  reconnectMaxDelayMs?: number;
}

export function normalizeBridgeWsUrl(rawBaseUrl: string, requireWss: boolean): string {
  const trimmed = rawBaseUrl.replace(/\/+$/, "");
  const parsed = new URL(trimmed);
  if (parsed.protocol === "https:") {
    parsed.protocol = "wss:";
  } else if (parsed.protocol === "http:") {
    parsed.protocol = "ws:";
  }
  if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
    throw new Error(`Unsupported bridge WebSocket protocol: ${parsed.protocol}`);
  }
  if (requireWss && parsed.protocol !== "wss:") {
    throw new Error("Secure wss:// protocol is required for desktop bridge connections.");
  }
  const basePath = parsed.pathname.replace(/\/+$/, "");
  parsed.pathname = `${basePath}/ws/bridge`;
  return parsed.toString();
}

const NON_RETRYABLE_CLOSE_CODES = new Set([4001, 4003, 4401, 4403]);

export class DesktopBridgeWsClient {
  private ws: WebSocket | null = null;
  private state: BridgeConnectionState = "disconnected";
  private connectedAt: string | null = null;
  private lastHeartbeatAt: string | null = null;
  private lastError: string | null = null;
  private manualDisconnect = false;
  private reconnectAttempts = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private currentTicketHash = "";
  private readonly activeExecutions = new Map<string, AbortController>();
  private readonly seenCorrelations = new Map<string, string>(); // correlation_id -> serialized frame

  constructor(private readonly options: BridgeWsClientOptions) {}

  getStatus(): DesktopBridgeStatus {
    return {
      state: this.state,
      deviceId: this.options.deviceId,
      connectedAt: this.connectedAt,
      lastHeartbeatAt: this.lastHeartbeatAt,
      activeExecutionsCount: this.activeExecutions.size,
      lastError: this.lastError,
    };
  }

  private setState(next: BridgeConnectionState, error?: string | null): void {
    this.state = next;
    if (error !== undefined) {
      this.lastError = error;
    }
    this.options.onStatusChange?.(this.getStatus());
  }

  async connect(): Promise<void> {
    this.manualDisconnect = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    const wsUrl = normalizeBridgeWsUrl(this.options.wsBaseUrl, this.options.requireWss);
    this.setState("connecting", null);

    const ticket = await this.options.fetchTicket();
    this.currentTicketHash = crypto.createHash("sha256").update(ticket, "utf8").digest("hex");

    await new Promise<void>((resolve, reject) => {
      const socket = new WebSocket(wsUrl);
      this.ws = socket;
      let settled = false;

      socket.once("open", () => {
        this.setState("authenticating", null);
        this.sendFrame({
          protocol_version: 1,
          message_id: crypto.randomUUID(),
          correlation_id: crypto.randomUUID(),
          type: "auth.init",
          timestamp: new Date().toISOString(),
          payload: { ticket },
        });
      });

      socket.on("message", (data) => {
        void this.handleMessage(data, () => {
          if (!settled) {
            settled = true;
            resolve();
          }
        });
      });

      socket.once("error", (err) => {
        this.setState("error", err.message);
        if (!settled) {
          settled = true;
          reject(err);
        }
      });

      socket.once("close", (code, reasonBuf) => {
        const reason = reasonBuf.toString("utf8") || `closed (${code})`;
        this.ws = null;
        if (!settled) {
          settled = true;
          reject(new Error(`Bridge closed during handshake: ${reason}`));
        }
        if (!this.manualDisconnect) {
          if (NON_RETRYABLE_CLOSE_CODES.has(code)) {
            this.setState("error", reason);
          } else {
            this.scheduleReconnect(reason);
          }
        } else {
          this.setState("disconnected", null);
        }
      });
    });
  }

  disconnect(): void {
    this.manualDisconnect = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    for (const controller of this.activeExecutions.values()) {
      controller.abort();
    }
    this.activeExecutions.clear();
    if (this.ws) {
      this.ws.close(1000, "client_disconnect");
      this.ws = null;
    }
    this.connectedAt = null;
    this.setState("disconnected", null);
  }

  private scheduleReconnect(reason: string): void {
    this.reconnectAttempts += 1;
    const base = this.options.reconnectBaseDelayMs ?? 1000;
    const maxDelay = this.options.reconnectMaxDelayMs ?? 30_000;
    const delay = Math.min(maxDelay, base * 2 ** (this.reconnectAttempts - 1));
    this.setState("reconnecting", reason);
    this.reconnectTimer = setTimeout(() => {
      void this.connect().catch(() => {
        // Error state + next reconnect handled by close/error handlers
      });
    }, delay);
  }

  private sendFrame(frame: BridgeFrame): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return;
    }
    const serialized = JSON.stringify(frame);
    if (Buffer.byteLength(serialized, "utf8") > MAX_BRIDGE_FRAME_BYTES) {
      throw new Error("Outgoing bridge frame exceeds 256 KiB limit.");
    }
    this.ws.send(serialized);
  }

  private async handleMessage(raw: WebSocket.RawData, onAuthOk: () => void): Promise<void> {
    const text = typeof raw === "string" ? raw : raw.toString("utf8");
    if (Buffer.byteLength(text, "utf8") > MAX_BRIDGE_FRAME_BYTES) {
      return;
    }
    let frame: BridgeFrame;
    try {
      frame = JSON.parse(text) as BridgeFrame;
    } catch {
      return;
    }
    if (!frame || frame.protocol_version !== 1) {
      return;
    }

    if (frame.type === "auth.challenge") {
      const nonce = String(frame.payload.nonce ?? "");
      const signature = this.options.identity.signChallenge(
        nonce,
        this.options.deviceId,
        this.currentTicketHash,
      );
      this.sendFrame({
        protocol_version: 1,
        message_id: crypto.randomUUID(),
        correlation_id: frame.correlation_id,
        type: "auth.response",
        timestamp: new Date().toISOString(),
        payload: { signature },
      });
      return;
    }

    if (frame.type === "auth.ok") {
      this.reconnectAttempts = 0;
      this.connectedAt = new Date().toISOString();
      this.lastHeartbeatAt = this.connectedAt;
      this.setState("connected", null);
      onAuthOk();
      return;
    }

    if (this.state !== "connected") {
      return;
    }

    if (frame.type === "heartbeat.ping") {
      this.lastHeartbeatAt = new Date().toISOString();
      this.sendFrame({
        protocol_version: 1,
        message_id: crypto.randomUUID(),
        correlation_id: frame.correlation_id,
        type: "heartbeat.pong",
        timestamp: this.lastHeartbeatAt,
        payload: {},
      });
      this.options.onStatusChange?.(this.getStatus());
      return;
    }

    if (frame.type === "exec.cancel") {
      const executionId = String(frame.payload.execution_id ?? "");
      this.activeExecutions.get(executionId)?.abort();
      return;
    }

    if (frame.type === "exec.request") {
      const cachedReply = this.seenCorrelations.get(frame.correlation_id);
      if (cachedReply) {
        this.ws?.send(cachedReply);
        return;
      }

      const payload = frame.payload as unknown as ExecRequestPayload;
      const controller = new AbortController();
      this.activeExecutions.set(payload.execution_id, controller);
      this.options.onStatusChange?.(this.getStatus());

      const timeoutSec = Number.isFinite(payload.timeout_seconds) ? payload.timeout_seconds : 30;
      const timeoutTimer = setTimeout(
        () => controller.abort(),
        Math.max(1000, timeoutSec * 1000),
      );

      let replyFrame: BridgeFrame;
      try {
        const output = await this.options.executor.execute(payload, controller.signal);
        replyFrame = {
          protocol_version: 1,
          message_id: crypto.randomUUID(),
          correlation_id: frame.correlation_id,
          type: "exec.result",
          timestamp: new Date().toISOString(),
          payload: { status: "completed", output },
        };
      } catch (err) {
        const code =
          err instanceof WorkspaceGuardError || err instanceof LocalToolExecutionError
            ? err.code
            : "LOCAL_EXECUTION_FAILED";
        const message = err instanceof Error ? err.message : "Local tool execution failed";
        replyFrame = {
          protocol_version: 1,
          message_id: crypto.randomUUID(),
          correlation_id: frame.correlation_id,
          type: "exec.error",
          timestamp: new Date().toISOString(),
          payload: { error_code: code, message },
        };
      } finally {
        clearTimeout(timeoutTimer);
        this.activeExecutions.delete(payload.execution_id);
        this.options.onStatusChange?.(this.getStatus());
      }

      const encoded = JSON.stringify(replyFrame);
      if (this.seenCorrelations.size >= 200) {
        const oldest = this.seenCorrelations.keys().next().value;
        if (oldest) this.seenCorrelations.delete(oldest);
      }
      this.seenCorrelations.set(frame.correlation_id, encoded);
      this.sendFrame(replyFrame);
    }
  }
}
