"use client";

import { validatePasswordPolicy } from "@/lib/validation";

export function PasswordStrengthIndicator({ password }: { password: string }) {
  if (!password) return null;
  const check = validatePasswordPolicy(password);
  const score = [check.lengthOk, check.hasLetter, check.hasDigit].filter(
    Boolean,
  ).length;

  return (
    <div className="mt-2 space-y-1.5 text-xs">
      <div className="grid grid-cols-3 gap-1.5">
        <div
          className={`h-1 rounded-full transition-colors ${
            score >= 1
              ? check.valid
                ? "bg-[var(--atlas-status-ok)]"
                : "bg-[var(--atlas-status-warn)]"
              : "bg-[var(--atlas-bg-elevated)]"
          }`}
        />
        <div
          className={`h-1 rounded-full transition-colors ${
            score >= 2
              ? check.valid
                ? "bg-[var(--atlas-status-ok)]"
                : "bg-[var(--atlas-status-warn)]"
              : "bg-[var(--atlas-bg-elevated)]"
          }`}
        />
        <div
          className={`h-1 rounded-full transition-colors ${
            check.valid
              ? "bg-[var(--atlas-status-ok)]"
              : "bg-[var(--atlas-bg-elevated)]"
          }`}
        />
      </div>
      <div className="flex flex-wrap gap-3 font-mono text-[11px] text-[var(--atlas-text-muted)]">
        <span
          className={
            check.lengthOk
              ? "text-[var(--atlas-status-ok)]"
              : "text-[var(--atlas-text-muted)]"
          }
        >
          10-128 chars
        </span>
        <span
          className={
            check.hasLetter
              ? "text-[var(--atlas-status-ok)]"
              : "text-[var(--atlas-text-muted)]"
          }
        >
          Letter
        </span>
        <span
          className={
            check.hasDigit
              ? "text-[var(--atlas-status-ok)]"
              : "text-[var(--atlas-text-muted)]"
          }
        >
          Number
        </span>
      </div>
    </div>
  );
}
