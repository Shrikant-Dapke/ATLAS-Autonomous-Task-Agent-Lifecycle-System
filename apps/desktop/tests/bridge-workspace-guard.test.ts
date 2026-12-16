import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WorkspaceGuardError, WorkspaceRegistry } from "../src/main/bridge/workspace-guard";

describe("WorkspaceRegistry & WorkspaceGuard security boundaries", () => {
  let tmpRoot: string;
  let workspaceDir: string;
  let outsideDir: string;

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "atlas-ws-guard-"));
    workspaceDir = path.join(tmpRoot, "workspace");
    outsideDir = path.join(tmpRoot, "outside");
    await fs.mkdir(workspaceDir, { recursive: true });
    await fs.mkdir(outsideDir, { recursive: true });
    await fs.writeFile(path.join(workspaceDir, "hello.txt"), "hello", "utf8");
    await fs.writeFile(path.join(outsideDir, "secret.txt"), "top-secret", "utf8");
  });

  afterEach(async () => {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  it("blocks traversal, drive prefixes, UNC, ADS, reserved names, and sensitive dotfiles", async () => {
    const registry = new WorkspaceRegistry();
    const ws = await registry.registerDirectory(workspaceDir, { accessMode: "read_write" });

    const maliciousPaths = [
      "../outside/secret.txt",
      "sub/../../outside/secret.txt",
      "/etc/passwd",
      "\\windows\\system32\\drivers\\etc\\hosts",
      "\\\\server\\share\\file.txt",
      "C:\\Users\\secret.txt",
      "hello.txt:hidden_stream",
      "~/id_rsa",
      "CON",
      "NUL.txt",
      ".env",
      ".env.production",
      ".git/config",
      ".git/hooks/pre-commit",
      "subrepo/.git/hooks/pre-commit",
      "nested/.git/config",
      ".ssh/id_rsa",
      "nested/id_ed25519",
      "bad\x00file.txt",
    ];

    for (const badPath of maliciousPaths) {
      await expect(
        registry.resolveTarget(ws.rootPathHash, badPath, {
          requireWrite: false,
          allowNonExistentLeaf: true,
        }),
      ).rejects.toBeInstanceOf(WorkspaceGuardError);
    }

    const ok = await registry.resolveTarget(ws.rootPathHash, "hello.txt");
    expect(ok.targetPath.toLowerCase()).toBe(
      (await fs.realpath(path.join(workspaceDir, "hello.txt"))).toLowerCase(),
    );
  });

  it("blocks symlink/junction escapes outside the authorized workspace root", async () => {
    const registry = new WorkspaceRegistry();
    const ws = await registry.registerDirectory(workspaceDir, { accessMode: "read_write" });

    const linkPath = path.join(workspaceDir, "escape-link");
    try {
      await fs.symlink(outsideDir, linkPath, process.platform === "win32" ? "junction" : "dir");
    } catch {
      // If environment disallows symlinks/junctions, skip symlink creation cleanly
      return;
    }

    await expect(
      registry.resolveTarget(ws.rootPathHash, "escape-link/secret.txt", {
        requireWrite: false,
        allowNonExistentLeaf: false,
      }),
    ).rejects.toThrow(/escapes authorized workspace root/i);

    await expect(
      registry.resolveTarget(ws.rootPathHash, "escape-link/new-file.txt", {
        requireWrite: true,
        allowNonExistentLeaf: true,
      }),
    ).rejects.toThrow(/escapes authorized workspace root/i);
  });

  it("enforces read_only mode and unknown workspace hash denial", async () => {
    const registry = new WorkspaceRegistry();
    const ro = await registry.registerDirectory(workspaceDir, { accessMode: "read_only" });

    await expect(
      registry.resolveTarget(ro.rootPathHash, "new.txt", {
        requireWrite: true,
        allowNonExistentLeaf: true,
      }),
    ).rejects.toThrow(/read-only/i);

    await expect(registry.resolveTarget("f".repeat(64), "hello.txt")).rejects.toThrow(
      /not authorized/i,
    );
  });

  it("blocks dangling intermediate symlinks/junctions when creating new files", async () => {
    const registry = new WorkspaceRegistry();
    const ws = await registry.registerDirectory(workspaceDir, { accessMode: "read_write" });

    const danglingTarget = path.join(outsideDir, "soon-deleted-dir");
    const linkPath = path.join(workspaceDir, "dangling_dir");
    try {
      await fs.mkdir(danglingTarget, { recursive: true });
      await fs.symlink(danglingTarget, linkPath, process.platform === "win32" ? "junction" : "dir");
      await fs.rm(danglingTarget, { recursive: true, force: true });
    } catch {
      return;
    }

    await expect(
      registry.resolveTarget(ws.rootPathHash, "dangling_dir/sub/pwn.txt", {
        requireWrite: true,
        allowNonExistentLeaf: true,
      }),
    ).rejects.toThrow(/symlink/i);
  });

  it("clears all registered workspaces cleanly on logout", async () => {
    const registry = new WorkspaceRegistry();
    const ws = await registry.registerDirectory(workspaceDir, { accessMode: "read_only" });
    expect(registry.list()).toHaveLength(1);
    registry.clear();
    expect(registry.list()).toHaveLength(0);
    await expect(registry.resolveTarget(ws.rootPathHash, "hello.txt")).rejects.toThrow(
      /not authorized/i,
    );
  });
});
