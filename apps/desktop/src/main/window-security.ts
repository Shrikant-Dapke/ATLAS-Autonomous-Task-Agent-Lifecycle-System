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

export interface ValidatedApiRequest {
  method: "GET" | "POST" | "PATCH" | "DELETE";
  path: string;
  headers: Record<string, string>;
  body?: string;
}

export const ALLOWED_API_METHODS = new Set(["GET", "POST", "PATCH", "DELETE"]);
export const ALLOWED_API_PATH_PREFIXES = ["/health", "/ready", "/auth/"] as const;
export const ALLOWED_API_REQUEST_HEADERS = new Set([
  "authorization",
  "content-type",
  "accept",
]);
export const MAX_API_BODY_BYTES = 65_536;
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
): boolean {
  try {
    const parsed = new URL(targetUrl);
    if (allowedDevOrigin && parsed.origin === allowedDevOrigin) {
      return true;
    }
    if (allowedRendererFileUrl) {
      const normalizedTarget = `${parsed.origin}${parsed.pathname}`;
      const rendererParsed = new URL(allowedRendererFileUrl);
      const normalizedRenderer = `${rendererParsed.origin}${rendererParsed.pathname}`;
      if (parsed.protocol === "file:" && normalizedTarget === normalizedRenderer) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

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
    rawPath.includes("\\") ||
    rawPath.includes("..") ||
    /[\r\n\0]/.test(rawPath)
  ) {
    throw new Error("Invalid API request path");
  }

  const [pathOnly] = rawPath.split("?");
  const isAllowedPrefix = ALLOWED_API_PATH_PREFIXES.some((prefix) =>
    prefix.endsWith("/") ? pathOnly.startsWith(prefix) : pathOnly === prefix,
  );
  if (!isAllowedPrefix) {
    throw new Error(`Disallowed API path: ${pathOnly}`);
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

export function buildValidatedApiUrl(apiBaseUrl: string, validatedPath: string): string {
  const base = new URL(apiBaseUrl.replace(/\/+$/, ""));
  if (base.protocol !== "http:" && base.protocol !== "https:") {
    throw new Error("Invalid backend API base URL protocol");
  }
  const target = new URL(`${base.toString()}${validatedPath}`);
  if (target.origin !== base.origin) {
    throw new Error("API request target origin mismatch");
  }
  return target.toString();
}
