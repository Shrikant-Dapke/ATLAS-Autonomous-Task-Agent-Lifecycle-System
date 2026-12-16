import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LocalDesktopExecutor } from "../src/main/bridge/local-executor";
import { WorkspaceRegistry } from "../src/main/bridge/workspace-guard";

const execFileAsync = promisify(execFile);

describe("LocalDesktopExecutor (fs.read, fs.write, git.inspect)", () => {
  let workspaceDir: string;
  let registry: WorkspaceRegistry;
  let executor: LocalDesktopExecutor;
  let rootHash: string;

  beforeEach(async () => {
    workspaceDir = await fs.mkdtemp(path.join(os.tmpdir(), "atlas-local-exec-"));
    await fs.writeFile(path.join(workspaceDir, "README.md"), "# ATLAS Test Repo\n", "utf8");
    await fs.writeFile(path.join(workspaceDir, ".env"), "SECRET=should_stay_hidden\n", "utf8");
    registry = new WorkspaceRegistry();
    const ws = await registry.registerDirectory(workspaceDir, { accessMode: "read_write" });
    rootHash = ws.rootPathHash;
    executor = new LocalDesktopExecutor(registry);
  });

  afterEach(async () => {
    await fs.rm(workspaceDir, { recursive: true, force: true });
  });

  it("reads files, lists directories while hiding .env, and enforces write modes", async () => {
    const controller = new AbortController();

    const listing = await executor.execute(
      {
        execution_id: "exec-1",
        idempotency_key: "idem-1",
        tool_name: "fs.read",
        tool_version: "1.0.0",
        workspace_id: "ws-1",
        root_path_hash: rootHash,
        arguments: { operation: "list_dir", relative_path: "." },
        timeout_seconds: 10,
      },
      controller.signal,
    );
    const names = (listing.entries as Array<{ name: string }>).map((e) => e.name);
    expect(names).toContain("README.md");
    expect(names).not.toContain(".env");

    const readRes = await executor.execute(
      {
        execution_id: "exec-2",
        idempotency_key: "idem-2",
        tool_name: "fs.read",
        tool_version: "1.0.0",
        workspace_id: "ws-1",
        root_path_hash: rootHash,
        arguments: { operation: "read_file", relative_path: "README.md", max_bytes: 5 },
        timeout_seconds: 10,
      },
      controller.signal,
    );
    expect(readRes.content).toBe("# ATL");
    expect(readRes.truncated).toBe(true);

    const createRes = await executor.execute(
      {
        execution_id: "exec-3",
        idempotency_key: "idem-3",
        tool_name: "fs.write",
        tool_version: "1.0.0",
        workspace_id: "ws-1",
        root_path_hash: rootHash,
        arguments: { relative_path: "notes/out.txt", content: "v1", mode: "create_only" },
        timeout_seconds: 10,
      },
      controller.signal,
    );
    expect(createRes.created).toBe(true);
    expect(createRes.bytes_written).toBe(2);

    await expect(
      executor.execute(
        {
          execution_id: "exec-4",
          idempotency_key: "idem-4",
          tool_name: "fs.write",
          tool_version: "1.0.0",
          workspace_id: "ws-1",
          root_path_hash: rootHash,
          arguments: { relative_path: "notes/out.txt", content: "v2", mode: "create_only" },
          timeout_seconds: 10,
        },
        controller.signal,
      ),
    ).rejects.toThrow(/already exists/i);

    const overwriteRes = await executor.execute(
      {
        execution_id: "exec-5",
        idempotency_key: "idem-5",
        tool_name: "fs.write",
        tool_version: "1.0.0",
        workspace_id: "ws-1",
        root_path_hash: rootHash,
        arguments: { relative_path: "notes/out.txt", content: "v2-updated", mode: "overwrite" },
        timeout_seconds: 10,
      },
      controller.signal,
    );
    expect(overwriteRes.created).toBe(false);
    expect(await fs.readFile(path.join(workspaceDir, "notes/out.txt"), "utf8")).toBe("v2-updated");
  });

  it("executes read-only git.inspect operations safely without shell", async () => {
    await execFileAsync("git", ["init"], { cwd: workspaceDir, shell: false });
    await execFileAsync("git", ["config", "user.email", "test@example.com"], {
      cwd: workspaceDir,
      shell: false,
    });
    await execFileAsync("git", ["config", "user.name", "ATLAS Test"], {
      cwd: workspaceDir,
      shell: false,
    });
    await execFileAsync("git", ["add", "README.md"], { cwd: workspaceDir, shell: false });
    await execFileAsync("git", ["commit", "-m", "initial commit"], {
      cwd: workspaceDir,
      shell: false,
    });

    const controller = new AbortController();
    const statusRes = await executor.execute(
      {
        execution_id: "exec-git-1",
        idempotency_key: "idem-git-1",
        tool_name: "git.inspect",
        tool_version: "1.0.0",
        workspace_id: "ws-1",
        root_path_hash: rootHash,
        arguments: { operation: "status" },
        timeout_seconds: 10,
      },
      controller.signal,
    );
    expect(statusRes.operation).toBe("status");

    const logRes = await executor.execute(
      {
        execution_id: "exec-git-2",
        idempotency_key: "idem-git-2",
        tool_name: "git.inspect",
        tool_version: "1.0.0",
        workspace_id: "ws-1",
        root_path_hash: rootHash,
        arguments: { operation: "log", max_entries: 5 },
        timeout_seconds: 10,
      },
      controller.signal,
    );
    expect(String(logRes.output)).toContain("initial commit");
  });
});
