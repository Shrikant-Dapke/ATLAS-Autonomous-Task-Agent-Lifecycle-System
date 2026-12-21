import { sanitizeNextPath } from "@/lib/validation";

export const DEFAULT_POST_AUTH_PATH = "/dashboard";

const OAUTH_NEXT_COOKIE_NAME = "atlas_oauth_next";
const OAUTH_NEXT_MAX_AGE_SECONDS = 600;

const AUTH_LOOP_PATHS = new Set<string>([
  "/login",
  "/register",
  "/auth/callback/google",
  "/forgot-password",
  "/reset-password",
]);

function extractPathname(pathWithQuery: string): string {
  const qIndex = pathWithQuery.indexOf("?");
  const hIndex = pathWithQuery.indexOf("#");
  let end = pathWithQuery.length;
  if (qIndex !== -1 && qIndex < end) end = qIndex;
  if (hIndex !== -1 && hIndex < end) end = hIndex;
  const raw = pathWithQuery.slice(0, end);
  if (raw.length > 1 && raw.endsWith("/")) {
    return raw.slice(0, -1);
  }
  return raw;
}

function isAuthLoopPath(pathWithQuery: string): boolean {
  return AUTH_LOOP_PATHS.has(extractPathname(pathWithQuery));
}

/**
 * Resolve a post-authentication redirect destination safely.
 * Preserves sanitized relative app paths (`?next=`), blocks open redirects and auth loops,
 * and falls back to `/dashboard` by default.
 */
export function resolvePostAuthPath(
  rawPath: string | null | undefined,
  fallback = DEFAULT_POST_AUTH_PATH,
): string {
  const sanitized = sanitizeNextPath(rawPath, "");
  if (!sanitized || isAuthLoopPath(sanitized)) {
    return fallback;
  }
  return sanitized;
}

/**
 * Build a `/login` or `/register` URL preserving a sanitized non-default `?next=` destination.
 */
export function buildAuthRouteWithNext(
  basePath: "/login" | "/register",
  rawNext: string | null | undefined,
): string {
  const resolved = resolvePostAuthPath(rawNext, "");
  if (!resolved || resolved === DEFAULT_POST_AUTH_PATH) {
    return basePath;
  }
  return `${basePath}?next=${encodeURIComponent(resolved)}`;
}

function buildCookieSecurityAttrs(): string {
  if (typeof window !== "undefined" && window.location.protocol === "https:") {
    return "; Secure";
  }
  return "";
}

/**
 * Clear the transient first-party OAuth post-auth redirect cookie.
 */
export function clearOAuthNextPath(): void {
  if (typeof document === "undefined") return;
  document.cookie = `${OAUTH_NEXT_COOKIE_NAME}=; Path=/; Max-Age=0; SameSite=Lax${buildCookieSecurityAttrs()}`;
}

/**
 * Persist a sanitized relative post-auth destination in a short-lived first-party cookie
 * so `?next=` survives the external Google OAuth redirect round-trip without using web storage.
 */
export function persistOAuthNextPath(rawNext: string | null | undefined): void {
  if (typeof document === "undefined") return;
  const resolved = resolvePostAuthPath(rawNext, "");
  if (!resolved || resolved === DEFAULT_POST_AUTH_PATH) {
    clearOAuthNextPath();
    return;
  }
  document.cookie = `${OAUTH_NEXT_COOKIE_NAME}=${encodeURIComponent(resolved)}; Path=/; Max-Age=${OAUTH_NEXT_MAX_AGE_SECONDS}; SameSite=Lax${buildCookieSecurityAttrs()}`;
}

/**
 * Read, immediately clear, and re-sanitize the transient OAuth redirect cookie.
 */
export function consumeOAuthNextPath(): string | null {
  if (typeof document === "undefined") return null;
  const prefix = `${OAUTH_NEXT_COOKIE_NAME}=`;
  const match = document.cookie
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(prefix));

  clearOAuthNextPath();
  if (!match) return null;

  const rawValue = match.slice(prefix.length);
  if (!rawValue) return null;
  try {
    const decoded = decodeURIComponent(rawValue);
    const resolved = resolvePostAuthPath(decoded, "");
    return resolved || null;
  } catch {
    return null;
  }
}
