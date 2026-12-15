"use client";

import { validatePasswordPolicy } from "@/lib/validation";

export function PasswordStrengthIndicator({ password }: { password: string }) {
  if (!password) return null;
  const check = validatePasswordPolicy(password);
  const score = [check.lengthOk, check.hasLetter, check.hasDigit].filter(Boolean).length;

  return (
    <div className="mt-2 space-y-1.5 text-xs">
      <div className="grid grid-cols-3 gap-1.5">
        <div
          className={`h-1 rounded-full ${
            score >= 1 ? (check.valid ? "bg-emerald-500" : "bg-amber-500") : "bg-slate-800"
          }`}
        />
        <div
          className={`h-1 rounded-full ${
            score >= 2 ? (check.valid ? "bg-emerald-500" : "bg-amber-500") : "bg-slate-800"
          }`}
        />
        <div
          className={`h-1 rounded-full ${check.valid ? "bg-emerald-500" : "bg-slate-800"}`}
        />
      </div>
      <div className="flex flex-wrap gap-3 text-slate-400">
        <span className={check.lengthOk ? "text-emerald-400" : "text-slate-400"}>
          10-128 chars
        </span>
        <span className={check.hasLetter ? "text-emerald-400" : "text-slate-400"}>Letter</span>
        <span className={check.hasDigit ? "text-emerald-400" : "text-slate-400"}>Number</span>
      </div>
    </div>
  );
}
