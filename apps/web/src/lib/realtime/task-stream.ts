import type {
  RealtimeTicketResponse,
  TaskEventItem,
  TaskStreamClientFrame,
  TaskStreamServerFrame,
} from "@atlas/shared-types";
import type { StreamConnectionState } from "@/components/ui/ConnectionIndicator";

export interface WebSocketLike {
  readonly readyState: number;
  onopen: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export type WebSocketFactory = (url: string) => WebSocketLike;

export interface TaskStreamClientOptions {
  taskId: string;
  initialSequence?: number;
  requestTicket: (taskId: string) => Promise<RealtimeTicketResponse>;
  fetchMissedEvents: (
    taskId: string,
    afterSequence: number,
  ) => Promise<TaskEventItem[]>;
  onEvent: (event: TaskEventItem) => void;
  onStateChange: (state: StreamConnectionState, detail?: string | null) => void;
  onTerminalClose?: () => void;
  onAuthRevoked?: (reason: string) => void;
  refreshAuth?: () => Promise<boolean>;
  resolveWsUrl?: (wsPath: string) => string;
  createWebSocket?: WebSocketFactory;
  nowFn?: () => number;
  jitterFn?: () => number;
  initialBackoffMs?: number;
  maxBackoffMs?: number;
  maxFailuresBeforePolling?: number;
  pollIntervalMs?: number;
  pingIntervalMs?: number;
}

const WS_READY_STATE_CONNECTING = 0;
const WS_READY_STATE_OPEN = 1;

const NON_RETRYABLE_CLOSE_CODES = new Set([4003, 4400, 4403]);

/**
 * Builds a same-origin WebSocket URL from a server-provided ws_path.
 * Never appends tickets or tokens to URL query parameters.
 */
export function buildDefaultTaskWsUrl(wsPath: string): string {
  const normalizedPath = wsPath.startsWith("/") ? wsPath : `/${wsPath}`;
  if (typeof window === "undefined" || !window.location) {
    return `ws://localhost:3000${normalizedPath}`;
  }
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${window.location.host}${normalizedPath}`;
}

function isAbortLike(err: unknown): boolean {
  return (
    err instanceof Error &&
    (err.name === "AbortError" || err.name === "SilentRefreshAbortedError")
  );
}

/**
 * Framework-free WebSocket client for `/api/v1/ws/tasks/{task_id}`.
 *
 * Protocol invariants:
 * - Always requests a fresh single-use ticket before every connection attempt.
 * - Sends the ticket strictly in the first JSON `auth` frame, never in the URL.
 * - Deduplicates events with `sequence <= lastSequence`.
 * - Buffers out-of-order events (`sequence > lastSequence + 1`) and runs a
 *   single-flight REST gap repair before advancing the cursor.
 * - Handles backend close codes: 1000 terminal, 4000 immediate reauth reconnect,
 *   4401 single token refresh attempt, 4003/4400/4403 non-retryable,
 *   4429 polling fallback, and transient codes with jittered exponential backoff.
 */
export class TaskStreamClient {
  private readonly options: TaskStreamClientOptions;
  private readonly resolveWsUrl: (wsPath: string) => string;
  private readonly createWebSocket: WebSocketFactory;
  private readonly nowFn: () => number;
  private readonly jitterFn: () => number;
  private readonly initialBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly maxFailuresBeforePolling: number;
  private readonly pollIntervalMs: number;
  private readonly pingIntervalMs: number;

  private generation = 0;
  private stopped = false;
  private lastSequence: number;
  private consecutiveFailures = 0;
  private authRefreshAttempted = false;
  private gapRepairInFlight = false;
  private bufferedEvents = new Map<number, TaskEventItem>();
  private activeSocket: WebSocketLike | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private visibilityCleanup: (() => void) | null = null;
  private lastErrorMessage: string | null = null;
  private state: StreamConnectionState = "idle";

  constructor(options: TaskStreamClientOptions) {
    this.options = options;
    this.lastSequence = Math.max(0, options.initialSequence ?? 0);
    this.resolveWsUrl = options.resolveWsUrl ?? buildDefaultTaskWsUrl;
    this.createWebSocket =
      options.createWebSocket ?? ((url: string) => new WebSocket(url));
    this.nowFn = options.nowFn ?? (() => Date.now());
    this.jitterFn = options.jitterFn ?? (() => Math.random());
    this.initialBackoffMs = options.initialBackoffMs ?? 1000;
    this.maxBackoffMs = options.maxBackoffMs ?? 30_000;
    this.maxFailuresBeforePolling = options.maxFailuresBeforePolling ?? 3;
    this.pollIntervalMs = options.pollIntervalMs ?? 5000;
    this.pingIntervalMs = options.pingIntervalMs ?? 20_000;
  }

  getLastSequence(): number {
    return this.lastSequence;
  }

  getState(): StreamConnectionState {
    return this.state;
  }

  updateCursor(sequence: number): void {
    if (Number.isFinite(sequence) && sequence > this.lastSequence) {
      this.lastSequence = Math.floor(sequence);
      for (const seq of this.bufferedEvents.keys()) {
        if (seq <= this.lastSequence) {
          this.bufferedEvents.delete(seq);
        }
      }
    }
  }

  start(): void {
    this.clearTimersAndListeners();
    this.closeActiveSocket();
    this.stopped = false;
    this.consecutiveFailures = 0;
    this.authRefreshAttempted = false;
    this.gapRepairInFlight = false;
    this.bufferedEvents.clear();
    this.lastErrorMessage = null;
    this.generation += 1;
    const gen = this.generation;
    void this.connect(gen);
  }

  stop(): void {
    this.stopped = true;
    this.generation += 1;
    this.clearTimersAndListeners();
    this.closeActiveSocket();
    this.gapRepairInFlight = false;
    this.bufferedEvents.clear();
    this.setState("closed");
  }

  private setState(next: StreamConnectionState, detail?: string | null): void {
    this.state = next;
    this.options.onStateChange(next, detail);
  }

  private clearTimersAndListeners(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.pollTimer !== null) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.visibilityCleanup !== null) {
      this.visibilityCleanup();
      this.visibilityCleanup = null;
    }
  }

  private closeActiveSocket(): void {
    const socket = this.activeSocket;
    this.activeSocket = null;
    if (!socket) return;
    socket.onopen = null;
    socket.onmessage = null;
    socket.onclose = null;
    socket.onerror = null;
    if (
      socket.readyState === WS_READY_STATE_CONNECTING ||
      socket.readyState === WS_READY_STATE_OPEN
    ) {
      try {
        socket.close(1000, "client_closed");
      } catch {
        // Ignore close errors on already-disposed sockets.
      }
    }
  }

  private isCurrentGen(gen: number): boolean {
    return !this.stopped && gen === this.generation;
  }

  private async connect(gen: number): Promise<void> {
    if (!this.isCurrentGen(gen)) return;
    this.clearTimersAndListeners();
    this.closeActiveSocket();
    this.lastErrorMessage = null;
    this.setState(
      this.consecutiveFailures > 0 ? "reconnecting" : "connecting",
    );

    let ticketResp: RealtimeTicketResponse;
    try {
      ticketResp = await this.options.requestTicket(this.options.taskId);
    } catch (err) {
      if (!this.isCurrentGen(gen) || isAbortLike(err)) return;
      const status =
        typeof err === "object" && err !== null && "status" in err
          ? Number((err as { status?: unknown }).status)
          : NaN;
      if (status === 401) {
        await this.handleUnauthorizedClose(gen);
        return;
      }
      if (status === 403 || status === 404) {
        this.stopped = true;
        this.generation += 1;
        this.setState("error", "Access denied");
        return;
      }
      if (status === 429) {
        this.enterPollingFallback(gen, "rate limited");
        return;
      }
      this.handleTransientFailure(gen);
      return;
    }

    if (!this.isCurrentGen(gen)) return;

    const expiresMs = Date.parse(ticketResp.expires_at);
    if (Number.isNaN(expiresMs) || expiresMs <= this.nowFn()) {
      this.handleTransientFailure(gen, "ticket expired");
      return;
    }

    // Consume ticket into local scope only; never place ticket in URL.
    let oneTimeTicket: string | null = ticketResp.ticket;
    const wsUrl = this.resolveWsUrl(ticketResp.ws_path);

    let socket: WebSocketLike;
    try {
      socket = this.createWebSocket(wsUrl);
    } catch {
      oneTimeTicket = null;
      this.handleTransientFailure(gen, "socket error");
      return;
    }

    this.activeSocket = socket;

    socket.onopen = () => {
      if (!this.isCurrentGen(gen) || this.activeSocket !== socket) {
        return;
      }
      const ticketToSend = oneTimeTicket;
      oneTimeTicket = null;
      if (!ticketToSend) {
        this.closeActiveSocket();
        this.handleTransientFailure(gen, "ticket unavailable");
        return;
      }
      const authFrame: TaskStreamClientFrame = {
        type: "auth",
        ticket: ticketToSend,
        after_sequence: this.lastSequence,
      };
      try {
        socket.send(JSON.stringify(authFrame));
      } catch {
        this.closeActiveSocket();
        this.handleTransientFailure(gen, "handshake failed");
      }
    };

    socket.onmessage = (event: MessageEvent) => {
      if (!this.isCurrentGen(gen) || this.activeSocket !== socket) {
        return;
      }
      if (typeof event.data !== "string") {
        return;
      }
      let frame: TaskStreamServerFrame;
      try {
        frame = JSON.parse(event.data) as TaskStreamServerFrame;
      } catch {
        return;
      }
      this.handleServerFrame(gen, frame);
    };

    socket.onerror = () => {
      // Final handling occurs in onclose per WebSocket spec.
    };

    socket.onclose = (event: CloseEvent) => {
      if (!this.isCurrentGen(gen) || this.activeSocket !== socket) {
        return;
      }
      this.activeSocket = null;
      this.clearTimersAndListeners();
      void this.handleClose(gen, event.code, event.reason);
    };
  }

  private handleServerFrame(gen: number, frame: TaskStreamServerFrame): void {
    if (!frame || typeof frame !== "object" || !("type" in frame)) {
      return;
    }
    switch (frame.type) {
      case "ready": {
        this.consecutiveFailures = 0;
        this.authRefreshAttempted = false;
        this.lastErrorMessage = null;
        this.setState("connected");
        this.startPingTimer(gen);
        return;
      }
      case "event": {
        if (frame.event && typeof frame.event.sequence === "number") {
          this.handleIncomingEvent(gen, frame.event);
        }
        return;
      }
      case "heartbeat": {
        return;
      }
      case "reauth_required": {
        // Server will follow with close code 4000; do not reuse old ticket.
        this.lastErrorMessage = frame.reason || "reauth_required";
        return;
      }
      case "error": {
        this.lastErrorMessage = frame.message || frame.code || "Stream error";
        return;
      }
      default: {
        return;
      }
    }
  }

  private startPingTimer(gen: number): void {
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.pingIntervalMs <= 0) return;
    this.pingTimer = setInterval(() => {
      if (!this.isCurrentGen(gen)) return;
      const socket = this.activeSocket;
      if (!socket || socket.readyState !== WS_READY_STATE_OPEN) return;
      try {
        const pingFrame: TaskStreamClientFrame = { type: "ping" };
        socket.send(JSON.stringify(pingFrame));
      } catch {
        // Socket close handler will manage reconnection.
      }
    }, this.pingIntervalMs);
  }

  private handleIncomingEvent(gen: number, event: TaskEventItem): void {
    const seq = Math.floor(event.sequence);
    if (seq <= this.lastSequence) {
      return;
    }
    if (!this.gapRepairInFlight && seq === this.lastSequence + 1) {
      this.lastSequence = seq;
      this.options.onEvent(event);
      return;
    }
    this.bufferedEvents.set(seq, event);
    if (!this.gapRepairInFlight) {
      void this.runGapRepair(gen);
    }
  }

  private async runGapRepair(gen: number): Promise<void> {
    if (this.gapRepairInFlight || !this.isCurrentGen(gen)) return;
    this.gapRepairInFlight = true;
    try {
      const missed = await this.options.fetchMissedEvents(
        this.options.taskId,
        this.lastSequence,
      );
      if (!this.isCurrentGen(gen)) return;
      const merged = new Map<number, TaskEventItem>(this.bufferedEvents);
      for (const ev of missed) {
        if (ev.sequence > this.lastSequence) {
          merged.set(ev.sequence, ev);
        }
      }
      this.bufferedEvents.clear();
      const ordered = Array.from(merged.values()).sort(
        (a, b) => a.sequence - b.sequence,
      );
      for (const ev of ordered) {
        if (ev.sequence <= this.lastSequence) {
          continue;
        }
        this.lastSequence = ev.sequence;
        this.options.onEvent(ev);
      }
    } catch {
      // Keep buffered events until next poll/reconnect catch-up.
    } finally {
      this.gapRepairInFlight = false;
    }
  }

  private async handleClose(
    gen: number,
    code: number,
    reason?: string,
  ): Promise<void> {
    if (!this.isCurrentGen(gen)) return;

    if (code === 1000) {
      this.stopped = true;
      this.generation += 1;
      this.setState("closed");
      this.options.onTerminalClose?.();
      return;
    }

    if (code === 4000) {
      this.consecutiveFailures = 0;
      this.setState("reconnecting", "refreshing stream");
      this.scheduleReconnect(gen, 0);
      return;
    }

    if (code === 4401) {
      await this.handleUnauthorizedClose(gen);
      return;
    }

    if (NON_RETRYABLE_CLOSE_CODES.has(code)) {
      this.stopped = true;
      this.generation += 1;
      this.setState(
        "error",
        this.lastErrorMessage || reason || `Closed (${code})`,
      );
      return;
    }

    if (code === 4429) {
      this.enterPollingFallback(gen, "connection limit reached");
      return;
    }

    this.handleTransientFailure(gen);
  }

  private async handleUnauthorizedClose(gen: number): Promise<void> {
    if (!this.isCurrentGen(gen)) return;
    if (!this.authRefreshAttempted && this.options.refreshAuth) {
      this.authRefreshAttempted = true;
      this.setState("reconnecting", "refreshing session");
      let refreshed = false;
      try {
        refreshed = await this.options.refreshAuth();
      } catch {
        refreshed = false;
      }
      if (!this.isCurrentGen(gen)) return;
      if (refreshed) {
        this.consecutiveFailures = 0;
        this.scheduleReconnect(gen, 0);
        return;
      }
    }
    this.stopped = true;
    this.generation += 1;
    const message = this.lastErrorMessage || "Session expired or revoked.";
    this.setState("error", message);
    this.options.onAuthRevoked?.(message);
  }

  private handleTransientFailure(gen: number, detail?: string): void {
    if (!this.isCurrentGen(gen)) return;
    this.consecutiveFailures += 1;
    if (this.consecutiveFailures >= this.maxFailuresBeforePolling) {
      this.enterPollingFallback(gen, detail);
      return;
    }
    const exponent = Math.max(0, this.consecutiveFailures - 1);
    const baseDelay = Math.min(
      this.maxBackoffMs,
      this.initialBackoffMs * Math.pow(2, exponent),
    );
    const jitterFactor = 0.8 + this.jitterFn() * 0.4;
    const delayMs = Math.max(0, Math.round(baseDelay * jitterFactor));
    this.setState("reconnecting", detail ?? `retry ${this.consecutiveFailures}`);
    this.scheduleReconnect(gen, delayMs);
  }

  private scheduleReconnect(gen: number, delayMs: number): void {
    if (!this.isCurrentGen(gen)) return;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.isCurrentGen(gen)) return;
      void this.connect(gen);
    }, delayMs);
  }

  private enterPollingFallback(gen: number, detail?: string): void {
    if (!this.isCurrentGen(gen)) return;
    this.clearTimersAndListeners();
    this.closeActiveSocket();
    this.setState("polling", detail);

    const pollOnce = () => {
      if (!this.isCurrentGen(gen)) return;
      if (
        typeof document !== "undefined" &&
        document.visibilityState === "hidden"
      ) {
        return;
      }
      void this.runGapRepair(gen);
    };

    this.pollTimer = setInterval(pollOnce, this.pollIntervalMs);
    if (typeof document !== "undefined") {
      const onVisibility = () => {
        if (
          this.isCurrentGen(gen) &&
          document.visibilityState === "visible"
        ) {
          void this.runGapRepair(gen);
        }
      };
      document.addEventListener("visibilitychange", onVisibility);
      this.visibilityCleanup = () => {
        document.removeEventListener("visibilitychange", onVisibility);
      };
    }
    pollOnce();
  }
}
