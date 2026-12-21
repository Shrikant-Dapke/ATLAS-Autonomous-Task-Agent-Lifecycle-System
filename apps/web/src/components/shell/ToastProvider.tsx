"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

export type ToastTone = "info" | "success" | "warning" | "error";

export interface ToastInput {
  tone?: ToastTone;
  title: string;
  description?: string;
  durationMs?: number;
}

export interface ToastItem {
  id: string;
  tone: ToastTone;
  title: string;
  description?: string;
}

export interface ToastContextValue {
  toasts: readonly ToastItem[];
  pushToast: (input: ToastInput) => string;
  dismissToast: (id: string) => void;
}

const MAX_VISIBLE_TOASTS = 4;
const DEFAULT_DURATION_MS = 4500;

const DEFAULT_TOAST_CONTEXT: ToastContextValue = {
  toasts: [],
  pushToast: () => "",
  dismissToast: () => {},
};

const ToastContext = createContext<ToastContextValue>(DEFAULT_TOAST_CONTEXT);

const TONE_STYLES: Record<
  ToastTone,
  { border: string; dot: string; icon: string }
> = {
  info: {
    border: "border-[var(--atlas-border-strong)]",
    dot: "bg-[var(--atlas-accent-primary)]",
    icon: "text-[var(--atlas-accent-primary)]",
  },
  success: {
    border: "border-[var(--atlas-status-ok)]/40",
    dot: "bg-[var(--atlas-status-ok)]",
    icon: "text-[var(--atlas-status-ok)]",
  },
  warning: {
    border: "border-[var(--atlas-status-warn)]/45",
    dot: "bg-[var(--atlas-status-warn)]",
    icon: "text-[var(--atlas-status-warn)]",
  },
  error: {
    border: "border-[var(--atlas-status-danger)]/50",
    dot: "bg-[var(--atlas-status-danger)]",
    icon: "text-[var(--atlas-status-danger)]",
  },
};

function createToastId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return `toast-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const timersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(
    new Map(),
  );

  const dismissToast = useCallback((id: string) => {
    const existing = timersRef.current.get(id);
    if (existing !== undefined) {
      clearTimeout(existing);
      timersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const pushToast = useCallback(
    (input: ToastInput): string => {
      const id = createToastId();
      const tone = input.tone ?? "info";
      const durationMs = input.durationMs ?? DEFAULT_DURATION_MS;
      const next: ToastItem = {
        id,
        tone,
        title: input.title,
        description: input.description,
      };

      setToasts((prev) => {
        const trimmed =
          prev.length >= MAX_VISIBLE_TOASTS
            ? prev.slice(prev.length - (MAX_VISIBLE_TOASTS - 1))
            : prev;
        return [...trimmed, next];
      });

      if (durationMs > 0) {
        const timer = setTimeout(() => {
          timersRef.current.delete(id);
          setToasts((prev) => prev.filter((item) => item.id !== id));
        }, durationMs);
        timersRef.current.set(id, timer);
      }

      return id;
    },
    [],
  );

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const timer of timers.values()) {
        clearTimeout(timer);
      }
      timers.clear();
    };
  }, []);

  const value = useMemo<ToastContextValue>(
    () => ({ toasts, pushToast, dismissToast }),
    [dismissToast, pushToast, toasts],
  );

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div
        aria-live="polite"
        aria-label="Notifications"
        className="pointer-events-none fixed inset-x-3 bottom-4 z-40 flex flex-col gap-2.5 sm:inset-x-auto sm:right-4 sm:w-full sm:max-w-sm"
      >
        {toasts.map((toast) => {
          const style = TONE_STYLES[toast.tone];
          return (
            <div
              key={toast.id}
              role={toast.tone === "error" ? "alert" : "status"}
              className={`atlas-fade-in pointer-events-auto flex items-start gap-3 rounded-xl border bg-[var(--atlas-bg-elevated)] px-4 py-3 text-[var(--atlas-text-primary)] shadow-[var(--atlas-shadow-elevated)] ${style.border}`}
            >
              <span
                aria-hidden="true"
                className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${style.dot}`}
              />
              <div className="min-w-0 flex-1 space-y-0.5">
                <p className="text-xs font-semibold leading-snug">
                  {toast.title}
                </p>
                {toast.description && (
                  <p className="text-xs leading-relaxed text-[var(--atlas-text-secondary)]">
                    {toast.description}
                  </p>
                )}
              </div>
              <button
                type="button"
                aria-label="Dismiss notification"
                onClick={() => dismissToast(toast.id)}
                className="shrink-0 rounded-md p-1 text-[var(--atlas-text-muted)] transition-colors hover:bg-[var(--atlas-border-subtle)] hover:text-[var(--atlas-text-primary)]"
              >
                <svg
                  className="h-3.5 w-3.5"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  aria-hidden="true"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M6 18L18 6M6 6l12 12"
                  />
                </svg>
              </button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
}

/**
 * Returns global toast controls. Safe no-op when rendered outside ToastProvider.
 */
export function useToast(): ToastContextValue {
  return useContext(ToastContext);
}
