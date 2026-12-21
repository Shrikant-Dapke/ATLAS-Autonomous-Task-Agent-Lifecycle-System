"use client";

export function Pagination({
  total,
  limit,
  offset,
  onPageChange,
}: {
  total: number;
  limit: number;
  offset: number;
  onPageChange: (nextOffset: number) => void;
}) {
  if (total <= 0) return null;
  const page = Math.floor(offset / limit) + 1;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const start = offset + 1;
  const end = Math.min(total, offset + limit);

  return (
    <nav
      aria-label="Pagination"
      className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--atlas-border-subtle)] pt-4 text-xs text-[var(--atlas-text-secondary)]"
    >
      <span className="atlas-tabular">
        Showing{" "}
        <strong className="text-[var(--atlas-text-primary)]">{start}</strong>–
        <strong className="text-[var(--atlas-text-primary)]">{end}</strong> of{" "}
        <strong className="text-[var(--atlas-text-primary)]">{total}</strong>
      </span>
      <div className="flex items-center gap-2">
        <button
          type="button"
          disabled={offset <= 0}
          onClick={() => onPageChange(Math.max(0, offset - limit))}
          className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] px-3 py-1.5 text-[var(--atlas-text-primary)] transition-colors hover:bg-[var(--atlas-bg-elevated)] disabled:cursor-not-allowed disabled:opacity-40"
        >
          Previous
        </button>
        <span className="atlas-tabular px-2 text-[var(--atlas-text-secondary)]">
          Page {page} of {totalPages}
        </span>
        <button
          type="button"
          disabled={offset + limit >= total}
          onClick={() => onPageChange(offset + limit)}
          className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] px-3 py-1.5 text-[var(--atlas-text-primary)] transition-colors hover:bg-[var(--atlas-bg-elevated)] disabled:cursor-not-allowed disabled:opacity-40"
        >
          Next
        </button>
      </div>
    </nav>
  );
}
