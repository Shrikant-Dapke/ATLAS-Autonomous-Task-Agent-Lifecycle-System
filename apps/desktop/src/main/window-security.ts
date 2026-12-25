import path from "node:path";
import { fileURLToPath } from "node:url";

export interface SecureWebPreferences {
  preload: string;
  contextIsolation: true;
  nodeIntegration: false;
  sandbox: true;
  webSecurity: true;
  allowRunningInsecureContent: false;
}

export interface ApiProxyRequestInput {
  method?: string;
  path: string;
  headers?: Record<string, string>;
  body?: string | null;
}

export type AllowedApiMethod = "GET" | "POST" | "PATCH" | "DELETE";

export interface ValidatedApiRequest {
  method: AllowedApiMethod;
  path: string;
  headers: Record<string, string>;
  body?: string;
}

interface AllowedRouteRule {
  methods: ReadonlySet<AllowedApiMethod>;
  pattern: RegExp;
}

const UUID_SEG = "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";
const UUID_LOOSE = "[0-9a-fA-F-]{36}";

export const ALLOWED_API_ROUTE_RULES: readonly AllowedRouteRule[] = [
  // Liveness, readiness & authenticated identity
  { methods: new Set(["GET"]), pattern: /^\/health$/ },
  { methods: new Set(["GET"]), pattern: /^\/ready$/ },
  { methods: new Set(["GET"]), pattern: /^\/auth\/me$/ },
  { methods: new Set(["POST"]), pattern: /^\/auth\/logout-all$/ },
  { methods: new Set(["POST"]), pattern: /^\/auth\/change-password$/ },
  // Explicit desktop token-pair channel (zero cookies)
  { methods: new Set(["POST"]), pattern: /^\/auth\/desktop\/(register|login|refresh|logout)$/ },
  // Sessions & linked OAuth identities
  { methods: new Set(["GET"]), pattern: /^\/auth\/sessions$/ },
  { methods: new Set(["DELETE"]), pattern: /^\/auth\/sessions\/[0-9a-zA-Z-]+$/ },
  { methods: new Set(["GET"]), pattern: /^\/auth\/oauth\/identities$/ },
  { methods: new Set(["DELETE"]), pattern: /^\/auth\/oauth\/identities\/[a-z0-9_-]+$/ },
  // Read-only tools discovery (PATCH /tools/* strictly blocked on desktop)
  { methods: new Set(["GET"]), pattern: /^\/tools$/ },
  { methods: new Set(["GET"]), pattern: /^\/tools\/[a-zA-Z0-9._-]+$/ },
  // Scoped execution inspection & controls
  { methods: new Set(["GET"]), pattern: /^\/executions$/ },
  { methods: new Set(["GET"]), pattern: new RegExp(`^/executions/${UUID_LOOSE}$`) },
  { methods: new Set(["GET"]), pattern: new RegExp(`^/executions/${UUID_LOOSE}/artifacts$`) },
  {
    methods: new Set(["POST"]),
    pattern: new RegExp(`^/executions/${UUID_LOOSE}/(cancel|retry|reapproval)$`),
  },
  // Own-scope approvals & hash-bound decisions
  { methods: new Set(["GET"]), pattern: /^\/approvals$/ },
  { methods: new Set(["GET"]), pattern: new RegExp(`^/approvals/${UUID_LOOSE}$`) },
  {
    methods: new Set(["POST"]),
    pattern: new RegExp(`^/approvals/${UUID_LOOSE}/(approve|reject|cancel)$`),
  },
  // Enrolled devices & authorized local workspaces
  { methods: new Set(["GET", "POST"]), pattern: /^\/devices$/ },
  { methods: new Set(["POST"]), pattern: new RegExp(`^/devices/${UUID_LOOSE}/revoke$`) },
  { methods: new Set(["GET", "POST"]), pattern: /^\/workspaces$/ },
  { methods: new Set(["DELETE"]), pattern: new RegExp(`^/workspaces/${UUID_LOOSE}$`) },
  // M7 Wave 7 audited Desktop Hybrid Mission Control routes
  { methods: new Set(["GET"]), pattern: /^\/dashboard\/summary$/ },
  { methods: new Set(["GET"]), pattern: /^\/users\/me$/ },
  { methods: new Set(["GET"]), pattern: /^\/users\/me\/preferences$/ },
  { methods: new Set(["GET", "POST"]), pattern: /^\/tasks$/ },
  { methods: new Set(["GET"]), pattern: new RegExp(`^/tasks/${UUID_SEG}$`) },
  {
    methods: new Set(["POST"]),
    pattern: new RegExp(`^/tasks/${UUID_SEG}/(plan|execute|cancel|retry)$`),
  },
  { methods: new Set(["GET"]), pattern: new RegExp(`^/tasks/${UUID_SEG}/events$`) },
  { methods: new Set(["GET"]), pattern: /^\/agents$/ },
  { methods: new Set(["GET"]), pattern: new RegExp(`^/agents/${UUID_SEG}$`) },
];

export const DESKTOP_TRANSPORT_HEADER = "x-atlas-desktop-client";
export const DESKTOP_TRANSPORT_VALUE = "electron-ipc";

export const ALLOWED_API_METHODS = new Set(["GET", "POST", "PATCH", "DELETE"]);
export const ALLOWED_API_REQUEST_HEADERS = new Set([
  "authorization",
  "content-type",
  "accept",
]);
export const MAX_API_BODY_BYTES = 65_536;
export const MAX_API_RESPONSE_BYTES = 262_144;
export const API_REQUEST_TIMEOUT_MS = 10_000;

export function getSecureWebPreferences(preloadPath: string): SecureWebPreferences {
  return {
    preload: preloadPath,
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    webSecurity: true,
    allowRunningInsecureContent: false,
  };
}

export function isAllowedExternalUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === "https:") {
      return true;
    }
    if (
      parsed.protocol === "http:" &&
      (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function isAllowedNavigationUrl(
  targetUrl: string,
  allowedDevOrigin?: string,
  allowedRendererFileUrl?: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  try {
    const parsed = new URL(targetUrl);
    if (allowedDevOrigin && parsed.origin === allowedDevOrigin) {
      return true;
    }
    if (allowedRendererFileUrl && parsed.protocol === "file:") {
      const rendererParsed = new URL(allowedRendererFileUrl);
      if (rendererParsed.protocol !== "file:") {
        return false;
      }
      if (platform === "win32") {
        const targetPath = path.win32.normalize(fileURLToPath(parsed)).toLowerCase();
        const rendererPath = path.win32.normalize(fileURLToPath(rendererParsed)).toLowerCase();
        return targetPath === rendererPath;
      }
      return (
        (parsed.hostname === "" || parsed.hostname === rendererParsed.hostname) &&
        parsed.pathname === rendererParsed.pathname
      );
    }
    return false;
  } catch {
    return false;
  }
}

export function isTrustedSenderFrameUrl(
  frameUrl: string | undefined,
  allowedDevOrigin?: string,
  allowedRendererFileUrl?: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (!frameUrl) {
    return false;
  }
  return isAllowedNavigationUrl(frameUrl, allowedDevOrigin, allowedRendererFileUrl, platform);
}

export function isAllowedApiRoute(method: string, pathOnly: string): boolean {
  const normalizedMethod = method.toUpperCase() as AllowedApiMethod;
  if (!ALLOWED_API_METHODS.has(normalizedMethod)) {
    return false;
  }
  return ALLOWED_API_ROUTE_RULES.some(
    (rule) => rule.methods.has(normalizedMethod) && rule.pattern.test(pathOnly),
  );
}

export function isAllowedApiSubPath(pathOnly: string): boolean {
  return ALLOWED_API_ROUTE_RULES.some((rule) => rule.pattern.test(pathOnly));
}

const PRE_NORMALIZATION_FORBIDDEN_RE = /%2e|%2f|%5c|%25|%00|%0a|%0d|[\u0000-\u001f\u007f#\\]/i;

export function validateApiRequest(input: ApiProxyRequestInput): ValidatedApiRequest {
  const method = (input.method ?? "GET").toUpperCase();
  if (!ALLOWED_API_METHODS.has(method)) {
    throw new Error(`Disallowed HTTP method: ${method}`);
  }

  const rawPath = input.path;
  if (
    typeof rawPath !== "string" ||
    !rawPath.startsWith("/") ||
    rawPath.startsWith("//") ||
    rawPath.includes("://") ||
    rawPath.includes("..") ||
    PRE_NORMALIZATION_FORBIDDEN_RE.test(rawPath)
  ) {
    throw new Error("Invalid API request path");
  }

  const [pathOnly] = rawPath.split("?");
  if (!isAllowedApiRoute(method, pathOnly)) {
    throw new Error(`Disallowed API route: ${method} ${pathOnly}`);
  }

  const sanitizedHeaders: Record<string, string> = {};
  if (input.headers) {
    for (const [key, value] of Object.entries(input.headers)) {
      const lower = key.toLowerCase();
      if (!ALLOWED_API_REQUEST_HEADERS.has(lower)) {
        throw new Error(`Disallowed API request header: ${key}`);
      }
      if (typeof value !== "string" || /[\r\n\0]/.test(value)) {
        throw new Error(`Invalid header value for ${key}`);
      }
      sanitizedHeaders[lower] = value;
    }
  }

  let validatedBody: string | undefined;
  if (input.body !== undefined && input.body !== null) {
    if (method === "GET" || method === "DELETE") {
      throw new Error(`Request body is not allowed for ${method}`);
    }
    if (typeof input.body !== "string") {
      throw new Error("Request body must be a JSON string");
    }
    if (Buffer.byteLength(input.body, "utf8") > MAX_API_BODY_BYTES) {
      throw new Error("Request body exceeds maximum allowed size");
    }
    validatedBody = input.body;
  }

  return {
    method: method as ValidatedApiRequest["method"],
    path: rawPath,
    headers: sanitizedHeaders,
    body: validatedBody,
  };
}

export function buildValidatedApiUrl(
  apiBaseUrl: string,
  validatedPath: string,
  method?: AllowedApiMethod,
): string {
  if (typeof validatedPath !== "string" || PRE_NORMALIZATION_FORBIDDEN_RE.test(validatedPath)) {
    throw new Error("Invalid API request path before normalization");
  }

  const normalizedBaseUrl = apiBaseUrl.replace(/\/+$/, "");
  const base = new URL(normalizedBaseUrl);
  if (base.protocol !== "http:" && base.protocol !== "https:") {
    throw new Error("Invalid backend API base URL protocol");
  }

  const target = new URL(`${base.toString()}${validatedPath}`);
  if (
    target.origin !== base.origin ||
    target.protocol !== base.protocol ||
    target.hash !== "" ||
    target.username !== "" ||
    target.password !== ""
  ) {
    throw new Error("API request target origin mismatch");
  }

  const basePath = base.pathname.replace(/\/+$/, "");
  if (!target.pathname.startsWith(`${basePath}/`)) {
    throw new Error("Normalized API path escaped base path");
  }

  const normalizedSubPath = target.pathname.slice(basePath.length);
  let decodedSubPath: string;
  try {
    decodedSubPath = decodeURIComponent(normalizedSubPath);
  } catch {
    throw new Error("Malformed percent-encoded API path");
  }

  const checkPath = (candidate: string): boolean =>
    method ? isAllowedApiRoute(method, candidate) : isAllowedApiSubPath(candidate);

  if (
    normalizedSubPath.includes("..") ||
    normalizedSubPath.includes("//") ||
    decodedSubPath.includes("..") ||
    decodedSubPath.includes("\\") ||
    !checkPath(normalizedSubPath) ||
    !checkPath(decodedSubPath)
  ) {
    throw new Error(
      `Disallowed normalized API route: ${method ? `${method} ` : ""}${normalizedSubPath}`,
    );
  }

  return target.toString();
}

export function validateWorkspaceAccessMode(raw: unknown): "read_only" | "read_write" {
  if (raw === undefined) {
    return "read_only";
  }
  if (raw === "read_only" || raw === "read_write") {
    return raw;
  }
  throw new Error("Invalid workspace access mode");
}

const ROOT_PATH_HASH_RE = /^[a-f0-9]{64}$/i;

export function validateRootPathHash(raw: unknown): string {
  if (typeof raw !== "string" || !ROOT_PATH_HASH_RE.test(raw)) {
    throw new Error("Invalid workspace root_path_hash");
  }
  return raw.toLowerCase();
}

const INTERNAL_MAIN_API_PATHS = new Set<string>(["/devices", "/bridge/ticket"]);

export function buildInternalMainApiUrl(
  apiBaseUrl: string,
  subPath: "/devices" | "/bridge/ticket",
): string {
  if (!INTERNAL_MAIN_API_PATHS.has(subPath) || PRE_NORMALIZATION_FORBIDDEN_RE.test(subPath)) {
    throw new Error(`Disallowed internal main API path: ${String(subPath)}`);
  }
  const normalizedBaseUrl = apiBaseUrl.replace(/\/+$/, "");
  const base = new URL(normalizedBaseUrl);
  if (base.protocol !== "http:" && base.protocol !== "https:") {
    throw new Error("Invalid backend API base URL protocol");
  }
  const target = new URL(`${base.toString()}${subPath}`);
  const basePath = base.pathname.replace(/\/+$/, "");
  if (
    target.origin !== base.origin ||
    target.protocol !== base.protocol ||
    target.hash !== "" ||
    target.username !== "" ||
    target.password !== "" ||
    target.pathname !== `${basePath}${subPath}`
  ) {
    throw new Error("Internal main API URL normalization check failed");
  }
  return target.toString();
}
