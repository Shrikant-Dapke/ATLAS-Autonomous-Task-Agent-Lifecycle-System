"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function ConfirmDialog({
  open,
  title,
  description,
  children,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  tone = "danger",
  isSubmitting = false,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  description?: string;
  children?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: "primary" | "warning" | "danger";
  isSubmitting?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const titleId = useId();
  const descId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    cancelBtnRef.current?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !isSubmitting) {
        event.preventDefault();
        onCancel();
        return;
      }

      if (event.key === "Tab" && dialogRef.current) {
        const focusables = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
        ).filter(
          (el) =>
            !el.hasAttribute("hidden") &&
            el.getAttribute("aria-hidden") !== "true" &&
            !el.closest("[hidden], [aria-hidden='true']"),
        );

        if (focusables.length === 0) {
          event.preventDefault();
          return;
        }

        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;

        if (event.shiftKey) {
          if (active === first || !dialogRef.current.contains(active)) {
            event.preventDefault();
            last.focus();
          }
        } else if (active === last || !dialogRef.current.contains(active)) {
          event.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      previousFocusRef.current?.focus();
    };
  }, [isSubmitting, onCancel, open]);

  if (!open) return null;

  const confirmClasses =
    tone === "danger"
      ? "atlas-on-accent border-rose-500/70 bg-rose-600 text-white hover:bg-rose-500"
      : tone === "warning"
        ? "border-amber-500/60 bg-amber-500 text-slate-950 hover:bg-amber-400"
        : "border-cyan-500/60 bg-cyan-500 text-slate-950 hover:bg-cyan-400";

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--atlas-backdrop)] p-4 backdrop-blur-sm"
      role="presentation"
      onClick={() => {
        if (!isSubmitting) onCancel();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descId : undefined}
        className="atlas-fade-in w-full max-w-lg rounded-2xl border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-elevated)] p-6 shadow-[var(--atlas-shadow-elevated)] space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="space-y-1.5">
          <h2
            id={titleId}
            className="text-lg font-semibold tracking-tight text-[var(--atlas-text-primary)]"
          >
            {title}
          </h2>
          {description && (
            <p
              id={descId}
              className="text-sm leading-relaxed text-[var(--atlas-text-secondary)]"
            >
              {description}
            </p>
          )}
        </div>
        {children && (
          <div className="text-sm text-[var(--atlas-text-primary)]">
            {children}
          </div>
        )}
        <div className="flex flex-wrap justify-end gap-2 border-t border-[var(--atlas-border-subtle)] pt-4">
          <button
            ref={cancelBtnRef}
            type="button"
            disabled={isSubmitting}
            onClick={onCancel}
            className="rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] px-4 py-2 text-xs font-medium text-[var(--atlas-text-primary)] transition-colors hover:bg-[var(--atlas-bg-canvas)] disabled:opacity-50"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            disabled={isSubmitting}
            onClick={onConfirm}
            className={`rounded-lg border px-4 py-2 text-xs font-semibold transition-colors disabled:opacity-50 ${confirmClasses}`}
          >
            {isSubmitting ? "Submitting..." : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
