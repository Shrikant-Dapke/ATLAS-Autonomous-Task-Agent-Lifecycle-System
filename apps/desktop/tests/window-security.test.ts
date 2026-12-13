import { describe, expect, it } from "vitest";
import {
  API_REQUEST_TIMEOUT_MS,
  MAX_API_BODY_BYTES,
  buildValidatedApiUrl,
  getSecureWebPreferences,
  isAllowedExternalUrl,
  isAllowedNavigationUrl,
  validateApiRequest,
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

  it("blocks top-level navigation outside dev origin or packaged renderer index.html", () => {
    const devOrigin = "http://localhost:5173";
    const rendererUrl = "file:///D:/atlas/out/renderer/index.html";

    expect(isAllowedNavigationUrl("http://localhost:5173/dashboard", devOrigin, rendererUrl)).toBe(
      true,
    );
    expect(isAllowedNavigationUrl("file:///D:/atlas/out/renderer/index.html", undefined, rendererUrl)).toBe(
      true,
    );

    expect(isAllowedNavigationUrl("https://evil.example.com", devOrigin, rendererUrl)).toBe(false);
    expect(isAllowedNavigationUrl("file:///C:/Windows/System32/calc.exe", devOrigin, rendererUrl)).toBe(
      false,
    );
    expect(isAllowedNavigationUrl("javascript:alert(1)", devOrigin, rendererUrl)).toBe(false);
  });
});

describe("Desktop IPC API proxy validation (distinct non-cookie auth flow)", () => {
  it("allows health, ready, and desktop auth endpoints with explicit Bearer and refresh_token", () => {
    expect(API_REQUEST_TIMEOUT_MS).toBe(10_000);

    const loginReq = validateApiRequest({
      method: "post",
      path: "/auth/login",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "desk@example.com", password: "StrongPassword1" }),
    });
    expect(loginReq.method).toBe("POST");
    expect(loginReq.headers).toEqual({ "content-type": "application/json" });
    expect(buildValidatedApiUrl("http://localhost:8000/api/v1", loginReq.path)).toBe(
      "http://localhost:8000/api/v1/auth/login",
    );

    const refreshReq = validateApiRequest({
      method: "POST",
      path: "/auth/refresh",
      headers: {
        Authorization: "Bearer access-1",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ refresh_token: "opaque-refresh-token" }),
    });
    expect(refreshReq.headers.authorization).toBe("Bearer access-1");
    expect(refreshReq.headers.cookie).toBeUndefined();
  });

  it("rejects arbitrary URLs, disallowed paths/methods, cookie/proxy headers, and oversized bodies", () => {
    expect(() => validateApiRequest({ method: "GET", path: "https://evil.com/steal" })).toThrow();
    expect(() => validateApiRequest({ method: "GET", path: "//evil.com/steal" })).toThrow();
    expect(() => validateApiRequest({ method: "GET", path: "/auth/../admin" })).toThrow();
    expect(() => validateApiRequest({ method: "GET", path: "/admin/secrets" })).toThrow();
    expect(() => validateApiRequest({ method: "PUT", path: "/auth/me" })).toThrow();
    expect(() =>
      validateApiRequest({
        method: "GET",
        path: "/auth/me",
        headers: { Cookie: "atlas_refresh_token=stolen" },
      }),
    ).toThrow();
    expect(() =>
      validateApiRequest({
        method: "POST",
        path: "/auth/login",
        headers: { "X-Forwarded-For": "127.0.0.1" },
        body: "{}",
      }),
    ).toThrow();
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
        path: "/auth/login",
        body: "x".repeat(MAX_API_BODY_BYTES + 1),
      }),
    ).toThrow();
  });
});
