"use client";

import type { ReactNode } from "react";

export function EmptyState({
  title,
  description,
  icon,
  action,
}: {
  title: string;
  description?: string;
  icon?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="rounded-xl border border-dashed border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] px-6 py-10 text-center">
      {icon && (
        <div
          aria-hidden="true"
          className="mx-auto mb-3 inline-flex h-10 w-10 items-center justify-center rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-elevated)] text-[var(--atlas-text-muted)]"
        >
          {icon}
        </div>
      )}
      <p className="text-sm font-medium text-[var(--atlas-text-primary)]">
        {title}
      </p>
      {description && (
        <p className="mx-auto mt-1.5 max-w-md text-xs leading-relaxed text-[var(--atlas-text-secondary)]">
          {description}
        </p>
      )}
      {action && <div className="mt-4 flex justify-center">{action}</div>}
    </div>
  );
}
