import { describe, expect, it } from "vitest";
import { getSecureWebPreferences, isAllowedExternalUrl } from "../src/main/window-security";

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
});
