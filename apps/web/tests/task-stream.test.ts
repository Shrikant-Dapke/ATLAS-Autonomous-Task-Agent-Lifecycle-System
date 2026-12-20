import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  RealtimeTicketResponse,
  TaskEventItem,
} from "@atlas/shared-types";
import {
  TaskStreamClient,
  type WebSocketLike,
} from "../src/lib/realtime/task-stream";
import type { StreamConnectionState } from "../src/components/ui/ConnectionIndicator";

class FakeWebSocket implements WebSocketLike {
  readonly url: string;
  readyState = 0;
  sent: string[] = [];
  closeCalls: Array<{ code?: number; reason?: string }> = [];
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;

  constructor(url: string) {
    this.url = url;
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(code?: number, reason?: string): void {
    this.readyState = 3;
    this.closeCalls.push({ code, reason });
  }

  triggerOpen(): void {
    this.readyState = 1;
    this.onopen?.(new Event("open"));
  }

  triggerMessage(data: unknown): void {
    this.onmessage?.({
      data: typeof data === "string" ? data : JSON.stringify(data),
    } as MessageEvent);
  }

  triggerClose(code: number, reason = ""): void {
    this.readyState = 3;
    this.onclose?.({ code, reason } as CloseEvent);
  }
}

function makeTicket(
  ticket: string,
  expiresAtIso = "2030-01-01T00:00:30Z",
): RealtimeTicketResponse {
  return {
    ticket,
    expires_at: expiresAtIso,
    task_id: "task-1",
    ws_path: "/api/v1/ws/tasks/task-1",
  };
}

function makeEvent(seq: number, type = "step.updated"): TaskEventItem {
  return {
    id: `ev-${seq}`,
    task_id: "task-1",
    sequence: seq,
    event_type: type,
    payload: { seq },
    created_at: "2026-12-20T07:00:00Z",
  };
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
  }
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("TaskStreamClient", () => {
  it("acquires ticket, keeps ticket out of URL, sends auth frame, and handles ready + events", async () => {
    const sockets: FakeWebSocket[] = [];
    const received: number[] = [];
    const states: StreamConnectionState[] = [];
    const requestTicket = vi.fn().mockResolvedValue(makeTicket("tkt-1"));

    const client = new TaskStreamClient({
      taskId: "task-1",
      initialSequence: 2,
      requestTicket,
      fetchMissedEvents: vi.fn().mockResolvedValue([]),
      onEvent: (ev) => received.push(ev.sequence),
      onStateChange: (s) => states.push(s),
      resolveWsUrl: (p) => `ws://example.test${p}`,
      createWebSocket: (url) => {
        const ws = new FakeWebSocket(url);
        sockets.push(ws);
        return ws;
      },
      nowFn: () => Date.parse("2030-01-01T00:00:00Z"),
    });

    client.start();
    await flushMicrotasks();

    expect(requestTicket).toHaveBeenCalledTimes(1);
    expect(sockets).toHaveLength(1);
    expect(sockets[0].url).toBe("ws://example.test/api/v1/ws/tasks/task-1");
    expect(sockets[0].url).not.toContain("tkt-1");

    sockets[0].triggerOpen();
    expect(JSON.parse(sockets[0].sent[0])).toEqual({
      type: "auth",
      ticket: "tkt-1",
      after_sequence: 2,
    });

    sockets[0].triggerMessage({
      type: "ready",
      task_id: "task-1",
      latest_sequence: 2,
      server_time: "2030-01-01T00:00:00Z",
    });
    expect(states).toContain("connected");

    // Duplicate <= 2 dropped, seq 3 delivered
    sockets[0].triggerMessage({ type: "event", event: makeEvent(2) });
    sockets[0].triggerMessage({ type: "event", event: makeEvent(3) });
    expect(received).toEqual([3]);
    expect(client.getLastSequence()).toBe(3);

    client.stop();
  });

  it("buffers out-of-order events and runs REST gap repair before advancing cursor", async () => {
    const sockets: FakeWebSocket[] = [];
    const received: number[] = [];
    const fetchMissedEvents = vi
      .fn()
      .mockResolvedValue([makeEvent(2), makeEvent(3)]);

    const client = new TaskStreamClient({
      taskId: "task-1",
      initialSequence: 1,
      requestTicket: vi.fn().mockResolvedValue(makeTicket("tkt-gap")),
      fetchMissedEvents,
      onEvent: (ev) => received.push(ev.sequence),
      onStateChange: () => {},
      resolveWsUrl: (p) => `ws://example.test${p}`,
      createWebSocket: (url) => {
        const ws = new FakeWebSocket(url);
        sockets.push(ws);
        return ws;
      },
      nowFn: () => Date.parse("2030-01-01T00:00:00Z"),
    });

    client.start();
    await flushMicrotasks();
    sockets[0].triggerOpen();
    sockets[0].triggerMessage({
      type: "ready",
      task_id: "task-1",
      latest_sequence: 4,
      server_time: "2030-01-01T00:00:00Z",
    });

    // Receive seq 4 before 2 and 3
    sockets[0].triggerMessage({ type: "event", event: makeEvent(4) });
    await flushMicrotasks();

    expect(fetchMissedEvents).toHaveBeenCalledWith("task-1", 1);
    expect(received).toEqual([2, 3, 4]);
    expect(client.getLastSequence()).toBe(4);
    client.stop();
  });

  it("rejects already-expired tickets before opening a socket and retries with a fresh ticket", async () => {
    const sockets: FakeWebSocket[] = [];
    const requestTicket = vi
      .fn()
      .mockResolvedValueOnce(makeTicket("tkt-expired", "2029-12-31T23:59:59Z"))
      .mockResolvedValueOnce(makeTicket("tkt-fresh", "2030-01-01T00:00:30Z"));

    const client = new TaskStreamClient({
      taskId: "task-1",
      requestTicket,
      fetchMissedEvents: vi.fn().mockResolvedValue([]),
      onEvent: () => {},
      onStateChange: () => {},
      resolveWsUrl: (p) => `ws://example.test${p}`,
      createWebSocket: (url) => {
        const ws = new FakeWebSocket(url);
        sockets.push(ws);
        return ws;
      },
      nowFn: () => Date.parse("2030-01-01T00:00:00Z"),
      jitterFn: () => 0.5,
      initialBackoffMs: 100,
    });

    client.start();
    await flushMicrotasks();
    expect(sockets).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(150);
    await flushMicrotasks();
    expect(requestTicket).toHaveBeenCalledTimes(2);
    expect(sockets).toHaveLength(1);
    sockets[0].triggerOpen();
    expect(JSON.parse(sockets[0].sent[0]).ticket).toBe("tkt-fresh");
    client.stop();
  });

  it("acquires a fresh ticket on close code 4000 (reauth_required) and preserves cursor", async () => {
    const sockets: FakeWebSocket[] = [];
    const requestTicket = vi
      .fn()
      .mockResolvedValueOnce(makeTicket("tkt-1"))
      .mockResolvedValueOnce(makeTicket("tkt-2"));

    const client = new TaskStreamClient({
      taskId: "task-1",
      requestTicket,
      fetchMissedEvents: vi.fn().mockResolvedValue([]),
      onEvent: () => {},
      onStateChange: () => {},
      resolveWsUrl: (p) => `ws://example.test${p}`,
      createWebSocket: (url) => {
        const ws = new FakeWebSocket(url);
        sockets.push(ws);
        return ws;
      },
      nowFn: () => Date.parse("2030-01-01T00:00:00Z"),
    });

    client.start();
    await flushMicrotasks();
    sockets[0].triggerOpen();
    sockets[0].triggerMessage({
      type: "ready",
      task_id: "task-1",
      latest_sequence: 1,
      server_time: "2030-01-01T00:00:00Z",
    });
    sockets[0].triggerMessage({ type: "event", event: makeEvent(1) });
    sockets[0].triggerMessage({
      type: "reauth_required",
      reason: "max_lifetime_reached",
    });
    sockets[0].triggerClose(4000, "max_lifetime_reached");

    await vi.advanceTimersByTimeAsync(10);
    await flushMicrotasks();

    expect(requestTicket).toHaveBeenCalledTimes(2);
    expect(sockets).toHaveLength(2);
    sockets[1].triggerOpen();
    expect(JSON.parse(sockets[1].sent[0])).toEqual({
      type: "auth",
      ticket: "tkt-2",
      after_sequence: 1,
    });
    client.stop();
  });

  it("handles 4401 by refreshing auth once, reconnecting on success, and stopping on failure", async () => {
    const sockets: FakeWebSocket[] = [];
    const onAuthRevoked = vi.fn();
    const requestTicket = vi
      .fn()
      .mockResolvedValueOnce(makeTicket("tkt-1"))
      .mockResolvedValueOnce(makeTicket("tkt-2"));
    const refreshAuth = vi.fn().mockResolvedValueOnce(true);

    const client = new TaskStreamClient({
      taskId: "task-1",
      requestTicket,
      fetchMissedEvents: vi.fn().mockResolvedValue([]),
      onEvent: () => {},
      onStateChange: () => {},
      onAuthRevoked,
      refreshAuth,
      resolveWsUrl: (p) => `ws://example.test${p}`,
      createWebSocket: (url) => {
        const ws = new FakeWebSocket(url);
        sockets.push(ws);
        return ws;
      },
      nowFn: () => Date.parse("2030-01-01T00:00:00Z"),
    });

    client.start();
    await flushMicrotasks();
    sockets[0].triggerOpen();
    sockets[0].triggerClose(4401, "session_invalid");
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(10);
    await flushMicrotasks();

    expect(refreshAuth).toHaveBeenCalledTimes(1);
    expect(requestTicket).toHaveBeenCalledTimes(2);
    expect(onAuthRevoked).not.toHaveBeenCalled();

    // Second 4401 without ready resets stops immediately without second refresh
    sockets[1].triggerOpen();
    sockets[1].triggerClose(4401, "session_invalid");
    await flushMicrotasks();

    expect(refreshAuth).toHaveBeenCalledTimes(1);
    expect(onAuthRevoked).toHaveBeenCalledTimes(1);
    expect(client.getState()).toBe("error");
  });

  it("stops permanently on 1000 (terminal) and non-retryable 4003/4400/4403 close codes", async () => {
    for (const code of [4003, 4400, 4403]) {
      const sockets: FakeWebSocket[] = [];
      const requestTicket = vi.fn().mockResolvedValue(makeTicket("tkt"));
      const client = new TaskStreamClient({
        taskId: "task-1",
        requestTicket,
        fetchMissedEvents: vi.fn().mockResolvedValue([]),
        onEvent: () => {},
        onStateChange: () => {},
        resolveWsUrl: (p) => `ws://example.test${p}`,
        createWebSocket: (url) => {
          const ws = new FakeWebSocket(url);
          sockets.push(ws);
          return ws;
        },
        nowFn: () => Date.parse("2030-01-01T00:00:00Z"),
      });
      client.start();
      await flushMicrotasks();
      sockets[0].triggerClose(code, "denied");
      await vi.advanceTimersByTimeAsync(60_000);
      expect(requestTicket).toHaveBeenCalledTimes(1);
      expect(client.getState()).toBe("error");
    }

    const sockets: FakeWebSocket[] = [];
    const onTerminalClose = vi.fn();
    const requestTicket = vi.fn().mockResolvedValue(makeTicket("tkt-end"));
    const client = new TaskStreamClient({
      taskId: "task-1",
      requestTicket,
      fetchMissedEvents: vi.fn().mockResolvedValue([]),
      onEvent: () => {},
      onStateChange: () => {},
      onTerminalClose,
      resolveWsUrl: (p) => `ws://example.test${p}`,
      createWebSocket: (url) => {
        const ws = new FakeWebSocket(url);
        sockets.push(ws);
        return ws;
      },
      nowFn: () => Date.parse("2030-01-01T00:00:00Z"),
    });
    client.start();
    await flushMicrotasks();
    sockets[0].triggerClose(1000, "task_terminal");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(onTerminalClose).toHaveBeenCalledTimes(1);
    expect(requestTicket).toHaveBeenCalledTimes(1);
    expect(client.getState()).toBe("closed");
  });

  it("switches to polling fallback on 4429 and after 3 consecutive transient failures", async () => {
    const fetchMissedEvents = vi.fn().mockResolvedValue([makeEvent(1)]);
    const received: number[] = [];
    const sockets: FakeWebSocket[] = [];

    // Direct 4429 fallback
    const client4429 = new TaskStreamClient({
      taskId: "task-1",
      requestTicket: vi.fn().mockResolvedValue(makeTicket("tkt-1")),
      fetchMissedEvents,
      onEvent: (ev) => received.push(ev.sequence),
      onStateChange: () => {},
      resolveWsUrl: (p) => `ws://example.test${p}`,
      createWebSocket: (url) => {
        const ws = new FakeWebSocket(url);
        sockets.push(ws);
        return ws;
      },
      nowFn: () => Date.parse("2030-01-01T00:00:00Z"),
      pollIntervalMs: 1000,
    });
    client4429.start();
    await flushMicrotasks();
    sockets[0].triggerClose(4429, "limit");
    await flushMicrotasks();
    expect(client4429.getState()).toBe("polling");
    expect(received).toEqual([1]);
    client4429.stop();

    // 3 transient failures with backoff -> polling fallback
    const transientSockets: FakeWebSocket[] = [];
    const reqTicket = vi.fn().mockImplementation(async () => makeTicket("tkt-x"));
    const clientBackoff = new TaskStreamClient({
      taskId: "task-1",
      requestTicket: reqTicket,
      fetchMissedEvents: vi.fn().mockResolvedValue([]),
      onEvent: () => {},
      onStateChange: () => {},
      resolveWsUrl: (p) => `ws://example.test${p}`,
      createWebSocket: (url) => {
        const ws = new FakeWebSocket(url);
        transientSockets.push(ws);
        return ws;
      },
      nowFn: () => Date.parse("2030-01-01T00:00:00Z"),
      jitterFn: () => 0.5,
      initialBackoffMs: 100,
      maxFailuresBeforePolling: 3,
      pollIntervalMs: 5000,
    });

    clientBackoff.start();
    await flushMicrotasks();
    transientSockets[0].triggerClose(1011, "err1");
    await vi.advanceTimersByTimeAsync(110);
    await flushMicrotasks();
    transientSockets[1].triggerClose(1006, "err2");
    await vi.advanceTimersByTimeAsync(210);
    await flushMicrotasks();
    transientSockets[2].triggerClose(1011, "err3");
    await flushMicrotasks();

    expect(reqTicket).toHaveBeenCalledTimes(3);
    expect(clientBackoff.getState()).toBe("polling");
    clientBackoff.stop();
  });

  it("ignores late ticket responses and socket callbacks after stop()", async () => {
    let resolveLateTicket!: (t: RealtimeTicketResponse) => void;
    const requestTicket = vi.fn().mockReturnValue(
      new Promise<RealtimeTicketResponse>((resolve) => {
        resolveLateTicket = resolve;
      }),
    );
    const sockets: FakeWebSocket[] = [];
    const onEvent = vi.fn();

    const client = new TaskStreamClient({
      taskId: "task-1",
      requestTicket,
      fetchMissedEvents: vi.fn().mockResolvedValue([]),
      onEvent,
      onStateChange: () => {},
      resolveWsUrl: (p) => `ws://example.test${p}`,
      createWebSocket: (url) => {
        const ws = new FakeWebSocket(url);
        sockets.push(ws);
        return ws;
      },
      nowFn: () => Date.parse("2030-01-01T00:00:00Z"),
    });

    client.start();
    client.stop();

    resolveLateTicket(makeTicket("tkt-late"));
    await flushMicrotasks();

    expect(sockets).toHaveLength(0);
    expect(onEvent).not.toHaveBeenCalled();
    expect(client.getState()).toBe("closed");
  });
});
