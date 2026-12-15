import type { RoleName } from "@atlas/shared-types";

export interface PasswordPolicyCheck {
  valid: boolean;
  lengthOk: boolean;
  hasLetter: boolean;
  hasDigit: boolean;
  message: string | null;
}

export function validatePasswordPolicy(password: string): PasswordPolicyCheck {
  const lengthOk = password.length >= 10 && password.length <= 128;
  const hasLetter = /[A-Za-z]/.test(password);
  const hasDigit = /[0-9]/.test(password);
  const valid = lengthOk && hasLetter && hasDigit;

  let message: string | null = null;
  if (!lengthOk) {
    message = "Password must be between 10 and 128 characters long.";
  } else if (!hasLetter || !hasDigit) {
    message = "Password must include at least one letter and one number.";
  }

  return { valid, lengthOk, hasLetter, hasDigit, message };
}

export function validateEmailAddress(email: string): boolean {
  const trimmed = email.trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed);
}

/**
 * Sanitize redirect targets to prevent open-redirect vulnerabilities.
 * Only permits relative paths beginning with a single `/` (never `//` or `/\`).
 */
export function sanitizeNextPath(rawPath: string | null | undefined, fallback = "/"): string {
  if (!rawPath) return fallback;
  const trimmed = rawPath.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.startsWith("/\\")) {
    return fallback;
  }
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) {
    return fallback;
  }
  return trimmed;
}

export function hasAnyRole(
  userRoles: readonly string[] | undefined,
  required: readonly RoleName[],
): boolean {
  if (!userRoles || userRoles.length === 0) return false;
  return required.some((r) => userRoles.includes(r));
}

export function hasPermission(
  userPermissions: readonly string[] | undefined,
  permission: string,
): boolean {
  if (!userPermissions || userPermissions.length === 0) return false;
  return userPermissions.includes(permission);
}
