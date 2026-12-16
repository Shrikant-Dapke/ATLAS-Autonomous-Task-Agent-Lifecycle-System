import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

import { ExecRequestPayload } from "./protocol";
import { SENSITIVE_BASENAMES, WorkspaceGuardError, WorkspaceRegistry } from "./workspace-guard";

const execFileAsync = promisify(execFile);

const MAX_READ_BYTES = 65_536;
const MAX_WRITE_BYTES = 262_144;
const MAX_GIT_OUTPUT_BYTES = 65_536;

export class LocalToolExecutionError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "LocalToolExecutionError";
    this.code = code;
  }
}

export class LocalDesktopExecutor {
  constructor(private readonly registry: WorkspaceRegistry) {}

  async execute(
    request: ExecRequestPayload,
    signal: AbortSignal,
  ): Promise<Record<string, unknown>> {
    if (signal.aborted) {
      throw new LocalToolExecutionError("EXECUTION_CANCELLED", "Execution was cancelled.");
    }

    switch (request.tool_name) {
      case "fs.read":
        return this.executeFsRead(request);
      case "fs.write":
        return this.executeFsWrite(request);
      case "git.inspect":
        return this.executeGitInspect(request, signal);
      default:
        throw new LocalToolExecutionError(
          "UNSUPPORTED_LOCAL_TOOL",
          `Tool '${request.tool_name}' is not permitted on the local desktop bridge.`,
        );
    }
  }

  private async executeFsRead(request: ExecRequestPayload): Promise<Record<string, unknown>> {
    const operation = String(request.arguments.operation ?? "");
    const relativePath = String(request.arguments.relative_path ?? "");
    const rawMax = Number(request.arguments.max_bytes ?? MAX_READ_BYTES);
    const requestedMax = Number.isFinite(rawMax) ? rawMax : MAX_READ_BYTES;
    const maxBytes = Math.max(1, Math.min(requestedMax, MAX_READ_BYTES));

    const { targetPath } = await this.registry.resolveTarget(
      request.root_path_hash,
      relativePath,
      { requireWrite: false, allowNonExistentLeaf: false },
    );

    if (operation === "list_dir") {
      const dirents = await fs.readdir(targetPath, { withFileTypes: true });
      const entries: Array<{ name: string; kind: "file" | "directory"; size_bytes: number }> = [];
      for (const dirent of dirents.slice(0, 500)) {
        const nameLower = dirent.name.toLowerCase();
        if (
          SENSITIVE_BASENAMES.has(nameLower) ||
          nameLower.startsWith(".env.") ||
          nameLower === ".ssh"
        ) {
          continue;
        }
        const full = path.join(targetPath, dirent.name);
        let sizeBytes = 0;
        if (dirent.isFile()) {
          const st = await fs.stat(full);
          sizeBytes = st.size;
        }
        entries.push({
          name: dirent.name,
          kind: dirent.isDirectory() ? "directory" : "file",
          size_bytes: sizeBytes,
        });
      }
      return {
        operation: "list_dir",
        relative_path: relativePath,
        entries,
      };
    }

    if (operation === "read_file") {
      const st = await fs.stat(targetPath);
      if (!st.isFile()) {
        throw new LocalToolExecutionError("NOT_A_FILE", "Target path is not a regular file.");
      }
      const handle = await fs.open(targetPath, "r");
      try {
        const buf = Buffer.alloc(maxBytes + 1);
        const { bytesRead } = await handle.read(buf, 0, maxBytes + 1, 0);
        const truncated = bytesRead > maxBytes;
        const slice = buf.subarray(0, Math.min(bytesRead, maxBytes));
        return {
          operation: "read_file",
          relative_path: relativePath,
          content: slice.toString("utf8"),
          truncated,
        };
      } finally {
        await handle.close();
      }
    }

    throw new LocalToolExecutionError("TOOL_INPUT_INVALID", `Invalid fs.read operation: ${operation}`);
  }

  private async executeFsWrite(request: ExecRequestPayload): Promise<Record<string, unknown>> {
    const relativePath = String(request.arguments.relative_path ?? "");
    const content = String(request.arguments.content ?? "");
    const mode = String(request.arguments.mode ?? "");

    if (Buffer.byteLength(content, "utf8") > MAX_WRITE_BYTES) {
      throw new LocalToolExecutionError(
        "TOOL_INPUT_INVALID",
        "Write payload exceeds 256 KiB local write limit.",
      );
    }

    const { targetPath } = await this.registry.resolveTarget(
      request.root_path_hash,
      relativePath,
      { requireWrite: true, allowNonExistentLeaf: true },
    );

    let exists = false;
    try {
      const st = await fs.lstat(targetPath);
      if (st.isSymbolicLink()) {
        throw new WorkspaceGuardError("WORKSPACE_PATH_ESCAPE", "Writing through symlinks is blocked.");
      }
      exists = true;
    } catch (err) {
      if (err instanceof WorkspaceGuardError) {
        throw err;
      }
      if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
        throw err;
      }
    }

    if (mode === "create_only" && exists) {
      throw new LocalToolExecutionError(
        "FILE_ALREADY_EXISTS",
        "Target file already exists and mode='create_only'.",
      );
    }
    if (mode !== "create_only" && mode !== "overwrite") {
      throw new LocalToolExecutionError("TOOL_INPUT_INVALID", `Invalid fs.write mode: ${mode}`);
    }

    await fs.mkdir(path.dirname(targetPath), { recursive: true });
    await fs.writeFile(targetPath, content, { encoding: "utf8", flag: mode === "create_only" ? "wx" : "w" });
    return {
      relative_path: relativePath,
      bytes_written: Buffer.byteLength(content, "utf8"),
      created: !exists,
    };
  }

  private async executeGitInspect(
    request: ExecRequestPayload,
    signal: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const operation = String(request.arguments.operation ?? "");
    const rawRelative = request.arguments.relative_path
      ? String(request.arguments.relative_path)
      : ".";
    const rawMaxEntries = Number(request.arguments.max_entries ?? 10);
    const maxEntries = Math.max(
      1,
      Math.min(Number.isFinite(rawMaxEntries) ? rawMaxEntries : 10, 50),
    );

    const { workspace, targetPath } = await this.registry.resolveTarget(
      request.root_path_hash,
      rawRelative,
      { requireWrite: false, allowNonExistentLeaf: false },
    );
    const relArg =
      targetPath === workspace.realRootPath
        ? "."
        : path.relative(workspace.realRootPath, targetPath);

    const gitSafetyFlags = [
      "-c",
      "core.fsmonitor=false",
      "-c",
      "core.pager=cat",
      "-c",
      "protocol.ext.allow=never",
    ];
    let args: string[];
    if (operation === "status") {
      args = [...gitSafetyFlags, "status", "--short", "--", relArg];
    } else if (operation === "diff") {
      args = [...gitSafetyFlags, "diff", "--no-ext-diff", "--", relArg];
    } else if (operation === "log") {
      args = [...gitSafetyFlags, "log", `-n`, String(maxEntries), "--oneline", "--", relArg];
    } else {
      throw new LocalToolExecutionError(
        "TOOL_INPUT_INVALID",
        `Invalid git.inspect operation: ${operation}`,
      );
    }

    const { stdout } = await execFileAsync("git", args, {
      cwd: workspace.realRootPath,
      shell: false,
      timeout: Math.max(1000, request.timeout_seconds * 1000),
      maxBuffer: MAX_GIT_OUTPUT_BYTES * 2,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      signal,
    });

    const buf = Buffer.from(stdout, "utf8");
    const truncated = buf.byteLength > MAX_GIT_OUTPUT_BYTES;
    const output = truncated
      ? buf.subarray(0, MAX_GIT_OUTPUT_BYTES).toString("utf8")
      : stdout;

    return {
      operation,
      output,
      truncated,
    };
  }
}
