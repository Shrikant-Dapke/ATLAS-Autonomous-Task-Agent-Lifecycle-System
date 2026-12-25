import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  API_REQUEST_TIMEOUT_MS,
  DESKTOP_TRANSPORT_HEADER,
  MAX_API_BODY_BYTES,
  MAX_API_RESPONSE_BYTES,
  buildInternalMainApiUrl,
  buildValidatedApiUrl,
  getSecureWebPreferences,
  isAllowedApiRoute,
  isAllowedExternalUrl,
  isAllowedNavigationUrl,
  isTrustedSenderFrameUrl,
  validateApiRequest,
  validateRootPathHash,
  validateWorkspaceAccessMode,
} from "../src/main/window-security";

describe("Electron window security hardening", () => {
  it("enforces contextIsolation, sandbox, webSecurity, and disables nodeIntegration", () => {
    const prefs = getSecureWebPreferences("/path/to/preload.js");
    expect(prefs).toEqual({
      preload: "/path/to/preload.js",
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
    });
  });

  it("allows only https or localhost http external URLs", () => {
    expect(isAllowedExternalUrl("https://accounts.google.com/o/oauth2/v2/auth")).toBe(true);
    expect(isAllowedExternalUrl("http://localhost:3000")).toBe(true);
    expect(isAllowedExternalUrl("http://127.0.0.1:8000/docs")).toBe(true);

    expect(isAllowedExternalUrl("http://example.com")).toBe(false);
    expect(isAllowedExternalUrl("file:///C:/Windows/System32")).toBe(false);
    expect(isAllowedExternalUrl("javascript:alert(1)")).toBe(false);
    expect(isAllowedExternalUrl("not-a-url")).toBe(false);
  });

  it("blocks top-level navigation and untrusted IPC sender frames with Windows drive-case parity", () => {
    const devOrigin = "http://localhost:5173";
    const rendererUrl = "file:///D:/atlas/out/renderer/index.html";

    expect(isAllowedNavigationUrl("http://localhost:5173/dashboard", devOrigin, rendererUrl)).toBe(
      true,
    );
    expect(
      isAllowedNavigationUrl("file:///d:/atlas/out/renderer/index.html", undefined, rendererUrl, "win32"),
    ).toBe(true);
    expect(
      isTrustedSenderFrameUrl("file:///D:/atlas/out/renderer/index.html", undefined, rendererUrl, "win32"),
    ).toBe(true);
    expect(isTrustedSenderFrameUrl(undefined, devOrigin, rendererUrl)).toBe(false);

    expect(isAllowedNavigationUrl("https://evil.example.com", devOrigin, rendererUrl)).toBe(false);
    expect(isAllowedNavigationUrl("file:///C:/Windows/System32/calc.exe", devOrigin, rendererUrl)).toBe(
      false,
    );
    expect(isAllowedNavigationUrl("javascript:alert(1)", devOrigin, rendererUrl)).toBe(false);

    // Non-Windows file:// checks hostname parity as well as pathname
    const posixRendererUrl = "file:///opt/atlas/out/renderer/index.html";
    expect(
      isAllowedNavigationUrl(
        "file:///opt/atlas/out/renderer/index.html",
        undefined,
        posixRendererUrl,
        "linux",
      ),
    ).toBe(true);
    expect(
      isAllowedNavigationUrl(
        "file://evil/opt/atlas/out/renderer/index.html",
        undefined,
        posixRendererUrl,
        "linux",
      ),
    ).toBe(false);
  });
});

describe("Desktop IPC API proxy validation (dual pre/post-normalization + desktop channel)", () => {
  it("allows health, ready, and /auth/desktop/* endpoints with explicit Bearer and refresh_token", () => {
    expect(API_REQUEST_TIMEOUT_MS).toBe(10_000);
    expect(MAX_API_RESPONSE_BYTES).toBe(262_144);

    const loginReq = validateApiRequest({
      method: "post",
      path: "/auth/desktop/login",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "desk@example.com", password: "StrongPassword1" }),
    });
    expect(loginReq.method).toBe("POST");
    expect(loginReq.headers).toEqual({ "content-type": "application/json" });
    expect(buildValidatedApiUrl("http://localhost:8000/api/v1", loginReq.path)).toBe(
      "http://localhost:8000/api/v1/auth/desktop/login",
    );

    const refreshReq = validateApiRequest({
      method: "POST",
      path: "/auth/desktop/refresh",
      headers: {
        Authorization: "Bearer access-1",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ refresh_token: "opaque-refresh-token" }),
    });
    expect(refreshReq.headers.authorization).toBe("Bearer access-1");
    expect(refreshReq.headers.cookie).toBeUndefined();
    expect(refreshReq.headers[DESKTOP_TRANSPORT_HEADER]).toBeUndefined();

    expect(buildValidatedApiUrl("http://localhost:8000/api/v1", "/auth/sessions/123")).toBe(
      "http://localhost:8000/api/v1/auth/sessions/123",
    );
  });

  it("rejects percent-encoded traversal before AND after URL normalization", () => {
    // Pre-normalization check blocks raw & encoded traversal/separators
    for (const badPath of [
      "/auth/../admin",
      "/auth/%2e%2e/%2e%2e/%2e%2e/admin/secrets",
      "/auth/desktop/%2e%2e/login",
      "/auth/%252e%252e/admin",
      "/auth/desktop/login%2f..%2fadmin",
      "/auth/desktop/login#fragment",
      "/auth/desktop/login\\..\\admin",
      "/auth/desktop/login\t/../../admin",
      "/auth/desktop/login\x1f/admin",
    ]) {
      expect(() => validateApiRequest({ method: "GET", path: badPath })).toThrow();
    }

    // Control characters also blocked by buildValidatedApiUrl defense-in-depth
    expect(() =>
      buildValidatedApiUrl("http://localhost:8000/api/v1", "/auth/desktop/\t../admin"),
    ).toThrow();

    // Post-normalization defense-in-depth inside buildValidatedApiUrl catches traversal even alone
    expect(() =>
      buildValidatedApiUrl("http://localhost:8000/api/v1", "/auth/desktop/../../admin/secrets"),
    ).toThrow();
    expect(() =>
      buildValidatedApiUrl("http://localhost:8000/api/v1", "/auth/%2e%2e/%2e%2e/admin/secrets"),
    ).toThrow();
  });

  it("rejects web-only paths, transport header spoofing, arbitrary URLs, and oversized bodies", () => {
    expect(() => validateApiRequest({ method: "POST", path: "/auth/login", body: "{}" })).toThrow();
    expect(() => validateApiRequest({ method: "POST", path: "/auth/refresh", body: "{}" })).toThrow();
    expect(() => validateApiRequest({ method: "GET", path: "https://evil.com/steal" })).toThrow();
    expect(() => validateApiRequest({ method: "GET", path: "//evil.com/steal" })).toThrow();
    expect(() => validateApiRequest({ method: "GET", path: "/admin/secrets" })).toThrow();
    expect(() => validateApiRequest({ method: "POST", path: "/bridge/ticket", body: "{}" })).toThrow();
    expect(() => validateApiRequest({ method: "PUT", path: "/auth/me" })).toThrow();

    for (const forbiddenHeader of [
      DESKTOP_TRANSPORT_HEADER,
      "Origin",
      "Cookie",
      "Sec-Fetch-Mode",
      "X-Forwarded-For",
    ]) {
      expect(() =>
        validateApiRequest({
          method: "POST",
          path: "/auth/desktop/login",
          headers: { [forbiddenHeader]: "spoof" },
          body: "{}",
        }),
      ).toThrow();
    }

    expect(() =>
      validateApiRequest({
        method: "GET",
        path: "/health",
        body: "unexpected",
      }),
    ).toThrow();
    expect(() =>
      validateApiRequest({
        method: "POST",
        path: "/auth/desktop/login",
        body: "x".repeat(MAX_API_BODY_BYTES + 1),
      }),
    ).toThrow();
  });

  it("validates workspace accessMode and 64-char hex rootPathHash IPC inputs", () => {
    expect(validateWorkspaceAccessMode(undefined)).toBe("read_only");
    expect(validateWorkspaceAccessMode("read_only")).toBe("read_only");
    expect(validateWorkspaceAccessMode("read_write")).toBe("read_write");
    for (const invalidMode of ["admin", "rw", "", null, 123, {}]) {
      expect(() => validateWorkspaceAccessMode(invalidMode)).toThrow();
    }

    const upperHash = "ABCDEF0123456789".repeat(4);
    expect(validateRootPathHash(upperHash)).toBe(upperHash.toLowerCase());
    for (const invalidHash of ["", "abc", "../etc/passwd", "z".repeat(64), null, 42]) {
      expect(() => validateRootPathHash(invalidHash)).toThrow();
    }
  });

  it("allows /devices and /bridge/ticket via buildInternalMainApiUrl while keeping renderer IPC blocked", () => {
    expect(buildInternalMainApiUrl("http://localhost:8000/api/v1", "/devices")).toBe(
      "http://localhost:8000/api/v1/devices",
    );
    expect(buildInternalMainApiUrl("http://localhost:8000/api/v1", "/bridge/ticket")).toBe(
      "http://localhost:8000/api/v1/bridge/ticket",
    );
    expect(() =>
      buildInternalMainApiUrl("http://localhost:8000/api/v1", "/admin" as "/devices"),
    ).toThrow();
    expect(() =>
      buildInternalMainApiUrl("http://localhost:8000/api/v1", "/bridge/ticket/../admin" as "/bridge/ticket"),
    ).toThrow();
    // Renderer IPC proxy MUST still block /bridge/ticket
    expect(() => validateApiRequest({ method: "POST", path: "/bridge/ticket", body: "{}" })).toThrow();
    expect(() => buildValidatedApiUrl("http://localhost:8000/api/v1", "/bridge/ticket")).toThrow();
  });

  it("enforces strict method + exact regex allowlist for Wave 7 desktop routes", () => {
    const sampleUuid = "11111111-2222-3333-4444-555555555555";
    const allowed: Array<[string, string]> = [
      ["GET", "/dashboard/summary"],
      ["GET", "/users/me"],
      ["GET", "/users/me/preferences"],
      ["GET", "/tasks"],
      ["POST", "/tasks"],
      ["GET", `/tasks/${sampleUuid}`],
      ["POST", `/tasks/${sampleUuid}/plan`],
      ["POST", `/tasks/${sampleUuid}/execute`],
      ["POST", `/tasks/${sampleUuid}/cancel`],
      ["POST", `/tasks/${sampleUuid}/retry`],
      ["GET", `/tasks/${sampleUuid}/events`],
      ["GET", "/agents"],
      ["GET", `/agents/${sampleUuid}`],
      ["GET", "/tools"],
      ["GET", "/tools/doc.generate"],
      ["GET", `/approvals/${sampleUuid}`],
      ["POST", `/approvals/${sampleUuid}/approve`],
      ["POST", `/approvals/${sampleUuid}/reject`],
      ["POST", `/approvals/${sampleUuid}/cancel`],
      ["DELETE", `/workspaces/${sampleUuid}`],
      ["POST", `/devices/${sampleUuid}/revoke`],
    ];
    for (const [method, routePath] of allowed) {
      expect(isAllowedApiRoute(method, routePath)).toBe(true);
      const req = validateApiRequest({ method, path: routePath });
      expect(buildValidatedApiUrl("http://localhost:8000/api/v1", req.path, req.method)).toBe(
        `http://localhost:8000/api/v1${routePath}`,
      );
    }

    // Unauthorized HTTP methods on allowed paths MUST reject
    const disallowedMethodPairs: Array<[string, string]> = [
      ["POST", "/dashboard/summary"],
      ["PATCH", "/users/me"],
      ["PATCH", "/users/me/preferences"],
      ["DELETE", `/tasks/${sampleUuid}`],
      ["PATCH", `/tasks/${sampleUuid}`],
      ["POST", "/agents"],
      ["PATCH", `/agents/${sampleUuid}`],
      ["PATCH", "/tools/doc.generate/1.0.0"],
      ["GET", "/auth/desktop/login"],
      ["DELETE", `/approvals/${sampleUuid}`],
      ["GET", `/tasks/${sampleUuid}/plan`],
      ["DELETE", `/devices/${sampleUuid}/revoke`],
    ];
    for (const [method, routePath] of disallowedMethodPairs) {
      expect(isAllowedApiRoute(method, routePath)).toBe(false);
      expect(() => validateApiRequest({ method, path: routePath })).toThrow();
      expect(() =>
        buildValidatedApiUrl(
          "http://localhost:8000/api/v1",
          routePath,
          method as "GET" | "POST" | "PATCH" | "DELETE",
        ),
      ).toThrow();
    }

    // Blocked paths and malformed IDs MUST reject
    for (const [method, badPath] of [
      ["GET", "/realtime/tickets"],
      ["POST", "/realtime/tickets"],
      ["GET", "/admin/users"],
      ["POST", "/users/me/deactivate"],
      ["POST", "/users/me/delete"],
      ["GET", "/users/me/security-events"],
      ["GET", "/tasks/not-a-uuid"],
      ["POST", "/tasks/123/plan"],
      ["GET", "/agents/not-a-uuid"],
      ["GET", "/tasks/extra/path"],
    ] as Array<[string, string]>) {
      expect(isAllowedApiRoute(method, badPath)).toBe(false);
      expect(() => validateApiRequest({ method, path: badPath })).toThrow();
    }
  });

  it("preserves strict connect-src 'none' CSP and offline system fonts in renderer assets", () => {
    const htmlPath = path.resolve(__dirname, "../src/renderer/index.html");
    const cssPath = path.resolve(__dirname, "../src/renderer/src/styles.css");
    const html = fs.readFileSync(htmlPath, "utf-8");
    const css = fs.readFileSync(cssPath, "utf-8");

    expect(html).toContain("connect-src 'none'");
    expect(html).not.toMatch(/https?:\/\/fonts\./i);
    expect(html).not.toMatch(/<script[^>]+src=["']https?:/i);
    expect(css).not.toMatch(/@import\s+url\(\s*['"]?https?:/i);
    expect(css).not.toMatch(/fonts\.googleapis\.com/i);
    expect(css).toContain('[data-theme="dark"]');
    expect(css).toContain('[data-theme="light"]');
  });
});
