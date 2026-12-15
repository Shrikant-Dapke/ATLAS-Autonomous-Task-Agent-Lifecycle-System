import { describe, expect, it } from "vitest";
import {
  hasAnyRole,
  hasPermission,
  sanitizeNextPath,
  validateEmailAddress,
  validatePasswordPolicy,
} from "../src/lib/validation";

describe("validation & RBAC helpers", () => {
  it("validates password policy requirements", () => {
    expect(validatePasswordPolicy("short1").valid).toBe(false);
    expect(validatePasswordPolicy("alllettersonly").valid).toBe(false);
    expect(validatePasswordPolicy("12345678901").valid).toBe(false);
    expect(validatePasswordPolicy("ValidPass123").valid).toBe(true);
  });

  it("validates email addresses", () => {
    expect(validateEmailAddress("ada@example.com")).toBe(true);
    expect(validateEmailAddress("not-an-email")).toBe(false);
  });

  it("blocks open-redirect payloads in sanitizeNextPath", () => {
    expect(sanitizeNextPath("/profile")).toBe("/profile");
    expect(sanitizeNextPath("/admin?tab=users")).toBe("/admin?tab=users");
    expect(sanitizeNextPath("https://evil.com")).toBe("/");
    expect(sanitizeNextPath("//evil.com")).toBe("/");
    expect(sanitizeNextPath("/\\evil.com")).toBe("/");
    expect(sanitizeNextPath("/profile\nLocation: https://evil.com")).toBe("/");
    expect(sanitizeNextPath(null, "/login")).toBe("/login");
  });

  it("checks roles and permissions accurately", () => {
    expect(hasAnyRole(["USER"], ["ADMIN", "SUPER_ADMIN"])).toBe(false);
    expect(hasAnyRole(["ADMIN", "USER"], ["ADMIN", "SUPER_ADMIN"])).toBe(true);
    expect(hasPermission(["profile:read:own"], "profile:read:own")).toBe(true);
    expect(hasPermission(["profile:read:own"], "users:list")).toBe(false);
  });
});
