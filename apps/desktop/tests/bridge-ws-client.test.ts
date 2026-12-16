import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocketServer } from "ws";
import { createEphemeralEd25519Identity } from "../src/main/bridge/device-identity";
import { LocalDesktopExecutor } from "../src/main/bridge/local-executor";
import { BridgeFrame } from "../src/main/bridge/protocol";
import { WorkspaceRegistry } from "../src/main/bridge/workspace-guard";
import { DesktopBridgeWsClient, normalizeBridgeWsUrl } from "../src/main/bridge/ws-client";

describe("DesktopBridgeWsClient outbound handshake, execution correlation, and WSS policy", () => {
  let wss: WebSocketServer | null = null;
  let tmpDir: string | null = null;

  afterEach(async () => {
    if (wss) {
      await new Promise<void>((resolve) => wss!.close(() => resolve()));
      wss = null;
    }
    if (tmpDir) {
      await fs.rm(tmpDir, { recursive: true, force: true });
      tmpDir = null;
    }
  });

  it("enforces wss:// when requireWss is true and normalizes http/https URLs", () => {
    expect(() => normalizeBridgeWsUrl("http://atlas.example.com/api/v1", true)).toThrow(/wss:\/\//);
    expect(normalizeBridgeWsUrl("https://atlas.example.com/api/v1", true)).toBe(
      "wss://atlas.example.com/api/v1/ws/bridge",
    );
    expect(normalizeBridgeWsUrl("http://localhost:8000/api/v1", false)).toBe(
      "ws://localhost:8000/api/v1/ws/bridge",
    );
  });

  it("authenticates outbound via Ed25519 challenge and executes deduplicated local requests", async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "atlas-ws-client-"));
    await fs.writeFile(path.join(tmpDir, "data.txt"), "bridge-ok", "utf8");
    const registry = new WorkspaceRegistry();
    const ws = await registry.registerDirectory(tmpDir, { accessMode: "read_only" });
    const executor = new LocalDesktopExecutor(registry);
    const identity = createEphemeralEd25519Identity();
    const deviceId = crypto.randomUUID();
    const rawTicket = "opaque-bridge-ticket-123";
    const expectedTicketHash = crypto.createHash("sha256").update(rawTicket, "utf8").digest("hex");

    const receivedFrames: BridgeFrame[] = [];
    let execResultsCount = 0;

    wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    await new Promise<void>((resolve) => wss!.once("listening", () => resolve()));
    const address = wss.address();
    const port = typeof address === "object" && address ? address.port : 0;
    expect(port).toBeGreaterThan(0);

    let handshakeUrl = "";
    wss.on("connection", (socket, req) => {
      handshakeUrl = req.url ?? "";
      const nonce = "nonce-test-1234";

      socket.on("message", (raw) => {
        const frame = JSON.parse(raw.toString("utf8")) as BridgeFrame;
        receivedFrames.push(frame);

        if (frame.type === "auth.init") {
          expect(frame.payload.ticket).toBe(rawTicket);
          socket.send(
            JSON.stringify({
              protocol_version: 1,
              message_id: crypto.randomUUID(),
              correlation_id: frame.correlation_id,
              type: "auth.challenge",
              timestamp: new Date().toISOString(),
              payload: { nonce },
            }),
          );
          return;
        }

        if (frame.type === "auth.response") {
          const spki = Buffer.concat([
            Buffer.from("302a300506032b6570032100", "hex"),
            Buffer.from(identity.publicKeyBase64, "base64"),
          ]);
          const pubObj = crypto.createPublicKey({ key: spki, format: "der", type: "spki" });
          const msg = Buffer.from(
            `atlas-bridge-auth:v1:${nonce}:${deviceId}:${expectedTicketHash}`,
            "utf8",
          );
          const validSig = crypto.verify(
            null,
            msg,
            pubObj,
            Buffer.from(String(frame.payload.signature), "base64"),
          );
          expect(validSig).toBe(true);

          socket.send(
            JSON.stringify({
              protocol_version: 1,
              message_id: crypto.randomUUID(),
              correlation_id: frame.correlation_id,
              type: "auth.ok",
              timestamp: new Date().toISOString(),
              payload: { heartbeat_interval_seconds: 15 },
            }),
          );

          // Send ping and duplicate exec.request with identical correlation_id
          socket.send(
            JSON.stringify({
              protocol_version: 1,
              message_id: crypto.randomUUID(),
              correlation_id: crypto.randomUUID(),
              type: "heartbeat.ping",
              timestamp: new Date().toISOString(),
              payload: {},
            }),
          );
          const corrId = crypto.randomUUID();
          const execFrame = JSON.stringify({
            protocol_version: 1,
            message_id: crypto.randomUUID(),
            correlation_id: corrId,
            type: "exec.request",
            timestamp: new Date().toISOString(),
            payload: {
              execution_id: crypto.randomUUID(),
              idempotency_key: "idem-ws-1",
              tool_name: "fs.read",
              tool_version: "1.0.0",
              workspace_id: "ws-1",
              root_path_hash: ws.rootPathHash,
              arguments: { operation: "read_file", relative_path: "data.txt" },
              timeout_seconds: 10,
            },
          });
          socket.send(execFrame);
          socket.send(execFrame);
          return;
        }

        if (frame.type === "exec.result") {
          execResultsCount += 1;
        }
      });
    });

    const client = new DesktopBridgeWsClient({
      wsBaseUrl: `http://127.0.0.1:${port}/api/v1`,
      requireWss: false,
      deviceId,
      identity,
      executor,
      fetchTicket: async () => rawTicket,
    });

    await client.connect();
    await new Promise((resolve) => setTimeout(resolve, 250));

    expect(handshakeUrl).toBe("/api/v1/ws/bridge");
    expect(handshakeUrl).not.toContain(rawTicket);
    expect(client.getStatus().state).toBe("connected");
    expect(receivedFrames.some((f) => f.type === "heartbeat.pong")).toBe(true);
    expect(execResultsCount).toBe(2);
    const results = receivedFrames.filter((f) => f.type === "exec.result");
    expect((results[0].payload.output as { content: string }).content).toBe("bridge-ok");
    expect(results[0].payload).toEqual(results[1].payload);

    client.disconnect();
    expect(client.getStatus().state).toBe("disconnected");
  });

  it("ignores exec.request frames sent prior to auth.ok completion", async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "atlas-ws-preauth-"));
    const registry = new WorkspaceRegistry();
    const ws = await registry.registerDirectory(tmpDir, { accessMode: "read_only" });
    const executor = new LocalDesktopExecutor(registry);
    const identity = createEphemeralEd25519Identity();
    const deviceId = crypto.randomUUID();
    const receivedFrames: BridgeFrame[] = [];

    wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    await new Promise<void>((resolve) => wss!.once("listening", () => resolve()));
    const address = wss.address();
    const port = typeof address === "object" && address ? address.port : 0;

    wss.on("connection", (socket) => {
      socket.on("message", (raw) => {
        const frame = JSON.parse(raw.toString("utf8")) as BridgeFrame;
        receivedFrames.push(frame);
        if (frame.type === "auth.init") {
          // Malicious or buggy server pushes exec.request BEFORE auth.ok
          socket.send(
            JSON.stringify({
              protocol_version: 1,
              message_id: crypto.randomUUID(),
              correlation_id: crypto.randomUUID(),
              type: "exec.request",
              timestamp: new Date().toISOString(),
              payload: {
                execution_id: crypto.randomUUID(),
                idempotency_key: "idem-preauth",
                tool_name: "fs.read",
                tool_version: "1.0.0",
                workspace_id: "ws-1",
                root_path_hash: ws.rootPathHash,
                arguments: { operation: "list_dir", relative_path: "." },
                timeout_seconds: 5,
              },
            }),
          );
          socket.send(
            JSON.stringify({
              protocol_version: 1,
              message_id: crypto.randomUUID(),
              correlation_id: frame.correlation_id,
              type: "auth.challenge",
              timestamp: new Date().toISOString(),
              payload: { nonce: "preauth-nonce" },
            }),
          );
        } else if (frame.type === "auth.response") {
          socket.send(
            JSON.stringify({
              protocol_version: 1,
              message_id: crypto.randomUUID(),
              correlation_id: frame.correlation_id,
              type: "auth.ok",
              timestamp: new Date().toISOString(),
              payload: { heartbeat_interval_seconds: 15 },
            }),
          );
        }
      });
    });

    const client = new DesktopBridgeWsClient({
      wsBaseUrl: `http://127.0.0.1:${port}/api/v1`,
      requireWss: false,
      deviceId,
      identity,
      executor,
      fetchTicket: async () => "ticket-preauth",
    });

    await client.connect();
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(receivedFrames.some((f) => f.type === "exec.result")).toBe(false);
    expect(receivedFrames.some((f) => f.type === "exec.error")).toBe(false);
    client.disconnect();
  });
});
