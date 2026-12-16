import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

export type WorkspaceAccessMode = "read_only" | "read_write";

export interface AuthorizedLocalWorkspace {
  rootPathHash: string;
  realRootPath: string;
  displayPath: string;
  label: string;
  accessMode: WorkspaceAccessMode;
}

export class WorkspaceGuardError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "WorkspaceGuardError";
    this.code = code;
  }
}

const WINDOWS_RESERVED_NAMES = new Set([
  "CON",
  "PRN",
  "AUX",
  "NUL",
  "COM1",
  "COM2",
  "COM3",
  "COM4",
  "COM5",
  "COM6",
  "COM7",
  "COM8",
  "COM9",
  "LPT1",
  "LPT2",
  "LPT3",
  "LPT4",
  "LPT5",
  "LPT6",
  "LPT7",
  "LPT8",
  "LPT9",
]);

export const SENSITIVE_BASENAMES = new Set([
  ".env",
  ".npmrc",
  ".netrc",
  "id_rsa",
  "id_ed25519",
  "id_ecdsa",
]);

export function computeRootPathHash(realRootPath: string): string {
  return crypto.createHash("sha256").update(realRootPath, "utf8").digest("hex");
}

function isContainedWithin(realRoot: string, realCandidate: string): boolean {
  const normalizedRoot = process.platform === "win32" ? realRoot.toLowerCase() : realRoot;
  const normalizedTarget =
    process.platform === "win32" ? realCandidate.toLowerCase() : realCandidate;
  const rel = path.relative(normalizedRoot, normalizedTarget);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function assertSafeRelativeSegments(rawRelativePath: string): string[] {
  if (typeof rawRelativePath !== "string" || !rawRelativePath.trim()) {
    throw new WorkspaceGuardError("WORKSPACE_PATH_ESCAPE", "Relative path must be non-empty.");
  }
  if (/[\u0000-\u001f\u007f]/.test(rawRelativePath)) {
    throw new WorkspaceGuardError(
      "WORKSPACE_PATH_ESCAPE",
      "Control characters are prohibited in paths.",
    );
  }
  // Block UNC paths, drive letters, Windows ADS colons, leading root slashes, or tilde home expansion
  if (
    rawRelativePath.startsWith("/") ||
    rawRelativePath.startsWith("\\") ||
    rawRelativePath.startsWith("~") ||
    rawRelativePath.includes(":")
  ) {
    throw new WorkspaceGuardError(
      "WORKSPACE_PATH_ESCAPE",
      "Absolute paths, drive prefixes, UNC paths, and alternate data streams are prohibited.",
    );
  }

  const normalizedSlashes = rawRelativePath.replace(/\\/g, "/");
  if (normalizedSlashes === ".") {
    return [];
  }

  const parts = normalizedSlashes.split("/").filter((part) => part.length > 0 && part !== ".");
  for (const part of parts) {
    if (part === "..") {
      throw new WorkspaceGuardError("WORKSPACE_PATH_ESCAPE", "Parent traversal '..' is prohibited.");
    }
    const baseNoExt = part.split(".", 1)[0].toUpperCase();
    if (WINDOWS_RESERVED_NAMES.has(baseNoExt)) {
      throw new WorkspaceGuardError(
        "WORKSPACE_PATH_ESCAPE",
        `Reserved OS device filename '${part}' is prohibited.`,
      );
    }
    const lower = part.toLowerCase();
    if (SENSITIVE_BASENAMES.has(lower) || lower.startsWith(".env.")) {
      throw new WorkspaceGuardError(
        "WORKSPACE_ACCESS_DENIED",
        `Access to sensitive file '${part}' is blocked by workspace security policy.`,
      );
    }
  }

  // Block sensitive nested paths (.git/config, .git/hooks, .git/credentials, .ssh) at any depth
  const lowerParts = parts.map((p) => p.toLowerCase());
  if (lowerParts.includes(".ssh")) {
    throw new WorkspaceGuardError(
      "WORKSPACE_ACCESS_DENIED",
      "Access to '.ssh' directories is blocked.",
    );
  }
  for (let i = 0; i < lowerParts.length - 1; i += 1) {
    if (
      lowerParts[i] === ".git" &&
      (lowerParts[i + 1] === "config" ||
        lowerParts[i + 1] === "hooks" ||
        lowerParts[i + 1] === "credentials")
    ) {
      throw new WorkspaceGuardError(
        "WORKSPACE_ACCESS_DENIED",
        "Access to sensitive '.git' internals is blocked.",
      );
    }
  }

  return parts;
}

export class WorkspaceRegistry {
  private readonly workspaces = new Map<string, AuthorizedLocalWorkspace>();

  async registerDirectory(
    directoryPath: string,
    options: { label?: string; accessMode?: WorkspaceAccessMode } = {},
  ): Promise<AuthorizedLocalWorkspace> {
    const realRootPath = await fs.realpath(directoryPath);
    const stat = await fs.stat(realRootPath);
    if (!stat.isDirectory()) {
      throw new WorkspaceGuardError("WORKSPACE_INVALID", "Selected workspace is not a directory.");
    }
    const rootPathHash = computeRootPathHash(realRootPath);
    const ws: AuthorizedLocalWorkspace = {
      rootPathHash,
      realRootPath,
      displayPath: realRootPath,
      label: options.label?.trim() || path.basename(realRootPath) || realRootPath,
      accessMode: options.accessMode ?? "read_only",
    };
    this.workspaces.set(rootPathHash, ws);
    return ws;
  }

  getByHash(rootPathHash: string): AuthorizedLocalWorkspace | undefined {
    return this.workspaces.get(rootPathHash);
  }

  removeByHash(rootPathHash: string): boolean {
    return this.workspaces.delete(rootPathHash);
  }

  clear(): void {
    this.workspaces.clear();
  }

  list(): AuthorizedLocalWorkspace[] {
    return Array.from(this.workspaces.values());
  }

  async resolveTarget(
    rootPathHash: string,
    relativePath: string,
    options: { requireWrite?: boolean; allowNonExistentLeaf?: boolean } = {},
  ): Promise<{ workspace: AuthorizedLocalWorkspace; targetPath: string }> {
    const workspace = this.workspaces.get(rootPathHash);
    if (!workspace) {
      throw new WorkspaceGuardError(
        "WORKSPACE_ACCESS_DENIED",
        "Target workspace is not authorized on this desktop device.",
      );
    }
    if (options.requireWrite && workspace.accessMode !== "read_write") {
      throw new WorkspaceGuardError(
        "WORKSPACE_ACCESS_DENIED",
        "Target workspace is authorized as read-only.",
      );
    }

    const segments = assertSafeRelativeSegments(relativePath);
    if (segments.length === 0) {
      return { workspace, targetPath: workspace.realRootPath };
    }

    // Strict top-down segment walk catches both escaping and dangling intermediate symlinks.
    let current = workspace.realRootPath;
    for (let idx = 0; idx < segments.length; idx += 1) {
      const nextPath = path.join(current, segments[idx]);
      try {
        const st = await fs.lstat(nextPath);
        if (st.isSymbolicLink()) {
          if (options.requireWrite) {
            throw new WorkspaceGuardError(
              "WORKSPACE_PATH_ESCAPE",
              "Writing through symlinks is prohibited; path escapes authorized workspace root.",
            );
          }
          let resolved: string;
          try {
            resolved = await fs.realpath(nextPath);
          } catch {
            throw new WorkspaceGuardError(
              "WORKSPACE_PATH_ESCAPE",
              "Dangling symlink within workspace is blocked (escapes authorized workspace root).",
            );
          }
          if (!isContainedWithin(workspace.realRootPath, resolved)) {
            throw new WorkspaceGuardError(
              "WORKSPACE_PATH_ESCAPE",
              "Resolved path escapes authorized workspace root (symlink escape blocked).",
            );
          }
          current = resolved;
        } else {
          if (!isContainedWithin(workspace.realRootPath, nextPath)) {
            throw new WorkspaceGuardError(
              "WORKSPACE_PATH_ESCAPE",
              "Target path escaped authorized workspace root.",
            );
          }
          current = nextPath;
        }
      } catch (err) {
        if (err instanceof WorkspaceGuardError) {
          throw err;
        }
        if ((err as NodeJS.ErrnoException)?.code !== "ENOENT" || !options.allowNonExistentLeaf) {
          throw err;
        }
        const finalPath = path.join(current, ...segments.slice(idx));
        if (!isContainedWithin(workspace.realRootPath, finalPath)) {
          throw new WorkspaceGuardError(
            "WORKSPACE_PATH_ESCAPE",
            "Target path escaped authorized workspace root.",
          );
        }
        return { workspace, targetPath: finalPath };
      }
    }

    const realCurrent = await fs.realpath(current);
    if (!isContainedWithin(workspace.realRootPath, realCurrent)) {
      throw new WorkspaceGuardError(
        "WORKSPACE_PATH_ESCAPE",
        "Resolved path escapes authorized workspace root (symlink escape blocked).",
      );
    }
    return { workspace, targetPath: realCurrent };
  }
}
