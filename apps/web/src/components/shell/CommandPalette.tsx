"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ThemePreference } from "@atlas/shared-types";
import { useAuth } from "@/lib/auth-context";
import { useTheme } from "@/lib/theme-context";
import { hasPermission } from "@/lib/validation";
import { useShellStatus } from "./ShellStatusContext";
import { useToast } from "./ToastProvider";

interface PaletteItem {
  id: string;
  section: "Goal" | "Navigation" | "Actions";
  label: string;
  description: string;
  keywords: string;
  badge?: string;
  run: () => void | Promise<void>;
}

export function CommandPalette({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (next: boolean) => void;
}) {
  const router = useRouter();
  const auth = useAuth();
  const { preference, setThemePreference } = useTheme();
  const { refreshHealth, pendingApprovalsCount } = useShellStatus();
  const { pushToast } = useToast();

  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  const user = auth?.user;
  const permissions = auth?.profile?.permissions;
  const canViewTasks = hasPermission(permissions, "tasks:read:own");
  const canCreateTask = hasPermission(permissions, "tasks:create");
  const canViewApprovals = hasPermission(permissions, "approvals:read:own");
  const canViewExecutions = hasPermission(permissions, "executions:read:own");
  const canViewAgents = hasPermission(permissions, "agents:read");
  const canViewCapabilities =
    hasPermission(permissions, "tools:read") ||
    hasPermission(permissions, "devices:manage:own") ||
    hasPermission(permissions, "workspaces:manage:own");
  const canViewMemory =
    hasPermission(permissions, "memories:read:own") ||
    hasPermission(permissions, "knowledge:read:own");
  const canAccessAdmin = hasPermission(permissions, "users:list");

  // Global Ctrl+K / Cmd+K shortcut.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        (event.metaKey || event.ctrlKey) &&
        event.key.toLowerCase() === "k"
      ) {
        event.preventDefault();
        onOpenChange(!open);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onOpenChange, open]);

  // Focus management when opening/closing.
  useEffect(() => {
    if (open) {
      previousFocusRef.current =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
      setQuery("");
      setActiveIndex(0);
      requestAnimationFrame(() => {
        inputRef.current?.focus();
      });
      return;
    }
    previousFocusRef.current?.focus();
  }, [open]);

  const allItems = useMemo<PaletteItem[]>(() => {
    const go = (href: string) => {
      onOpenChange(false);
      router.push(href);
    };

    const switchTheme = async (next: ThemePreference, label: string) => {
      onOpenChange(false);
      try {
        await setThemePreference(next);
        pushToast({
          tone: "success",
          title: `Theme set to ${label}`,
          description: user
            ? "Saved to your account preferences."
            : "Applied for this session.",
        });
      } catch {
        pushToast({
          tone: "error",
          title: "Unable to save theme preference",
          description: "Reverted to your previous theme.",
        });
      }
    };

    const nav: PaletteItem[] = user
      ? [
          ...(canViewTasks
            ? [
                {
                  id: "nav-dashboard",
                  section: "Navigation" as const,
                  label: "Command Center",
                  description: "Overview of active missions, approvals, and activity",
                  keywords: "dashboard home command center overview metrics",
                  run: () => go("/dashboard"),
                },
              ]
            : []),
          ...(canCreateTask
            ? [
                {
                  id: "nav-new-task",
                  section: "Navigation" as const,
                  label: "New Mission",
                  description: "Define a natural-language goal and generate a DAG plan",
                  keywords: "create task mission goal new plan",
                  run: () => go("/tasks/new"),
                },
              ]
            : []),
          ...(canViewTasks
            ? [
                {
                  id: "nav-tasks",
                  section: "Navigation" as const,
                  label: "Missions",
                  description: "Browse and monitor autonomous tasks",
                  keywords: "tasks missions list plans",
                  run: () => go("/tasks"),
                },
              ]
            : []),
          ...(canViewApprovals
            ? [
                {
                  id: "nav-approvals",
                  section: "Navigation" as const,
                  label: "Approval Center",
                  description: "Review and authorize pending high-risk actions",
                  keywords: "approvals queue authorize review pending",
                  badge:
                    pendingApprovalsCount && pendingApprovalsCount > 0
                      ? `${pendingApprovalsCount} pending`
                      : undefined,
                  run: () => go("/approvals"),
                },
              ]
            : []),
          ...(canViewExecutions
            ? [
                {
                  id: "nav-executions",
                  section: "Navigation" as const,
                  label: "Execution Explorer",
                  description: "Inspect tool runs, policy decisions, and artifacts",
                  keywords: "executions logs artifacts tools runs",
                  run: () => go("/executions"),
                },
              ]
            : []),
          ...(canViewAgents
            ? [
                {
                  id: "nav-agents",
                  section: "Navigation" as const,
                  label: "Agent Studio",
                  description: "Inspect built-in and custom agents, tools, and versions",
                  keywords: "agents catalog registry tools versions",
                  run: () => go("/agents"),
                },
              ]
            : []),
          ...(canViewCapabilities
            ? [
                {
                  id: "nav-capabilities",
                  section: "Navigation" as const,
                  label: "Capabilities Hub",
                  description: "Inspect tools, paired desktop devices, and authorized workspaces",
                  keywords: "capabilities tools devices workspaces bridge catalog",
                  run: () => go("/capabilities"),
                },
              ]
            : []),
          ...(canViewMemory
            ? [
                {
                  id: "nav-memory",
                  section: "Navigation" as const,
                  label: "Memory & Knowledge",
                  description: "Manage memories, review queue, hybrid search, and documents",
                  keywords: "memory knowledge documents search rag proposed chunks",
                  run: () => go("/memory"),
                },
              ]
            : []),
          {
            id: "nav-overview",
            section: "Navigation",
            label: "System Overview",
            description: "Backend status and account overview",
            keywords: "overview status home",
            run: () => go("/"),
          },
          {
            id: "nav-profile",
            section: "Navigation",
            label: "Profile",
            description: "Identity details, roles, and security events",
            keywords: "profile account identity permissions",
            run: () => go("/profile"),
          },
          {
            id: "nav-settings",
            section: "Navigation",
            label: "Settings",
            description: "Theme, autonomy defaults, password, and account lifecycle",
            keywords: "settings preferences theme autonomy password",
            run: () => go("/settings"),
          },
          {
            id: "nav-sessions",
            section: "Navigation",
            label: "Active Sessions",
            description: "Inspect and revoke signed-in devices",
            keywords: "sessions devices tokens revoke security",
            run: () => go("/sessions"),
          },
          ...(canAccessAdmin
            ? [
                {
                  id: "nav-admin",
                  section: "Navigation" as const,
                  label: "Admin Console",
                  description: "Manage users, roles, account status, and audit logs",
                  keywords: "admin rbac users audit logs",
                  run: () => go("/admin"),
                },
              ]
            : []),
        ]
      : [
          {
            id: "nav-overview",
            section: "Navigation",
            label: "Overview",
            description: "ATLAS platform overview and backend readiness",
            keywords: "overview home status",
            run: () => go("/"),
          },
          {
            id: "nav-login",
            section: "Navigation",
            label: "Sign In",
            description: "Authenticate to your ATLAS workspace",
            keywords: "login sign in auth",
            run: () => go("/login"),
          },
          {
            id: "nav-register",
            section: "Navigation",
            label: "Register",
            description: "Create a new ATLAS account",
            keywords: "register signup create account",
            run: () => go("/register"),
          },
        ];

    const actions: PaletteItem[] = [
      {
        id: "action-health",
        section: "Actions",
        label: "Re-check System Health",
        description: "Probe backend API liveness, PostgreSQL, and Redis readiness",
        keywords: "health ready refresh status ping database redis",
        run: async () => {
          onOpenChange(false);
          await refreshHealth();
          pushToast({
            tone: "info",
            title: "System health refreshed",
            description: "Latest backend liveness and readiness status loaded.",
          });
        },
      },
      {
        id: "action-theme-dark",
        section: "Actions",
        label: "Theme: Obsidian Dark",
        description: "Switch to the signature dark telemetry surface",
        keywords: "theme dark obsidian mode",
        badge: preference === "dark" ? "active" : undefined,
        run: () => switchTheme("dark", "Obsidian Dark"),
      },
      {
        id: "action-theme-light",
        section: "Actions",
        label: "Theme: Calibrated Light",
        description: "Switch to the high-contrast light surface",
        keywords: "theme light bright mode",
        badge: preference === "light" ? "active" : undefined,
        run: () => switchTheme("light", "Calibrated Light"),
      },
      {
        id: "action-theme-system",
        section: "Actions",
        label: "Theme: System Default",
        description: "Match your operating system appearance automatically",
        keywords: "theme system auto os mode",
        badge: preference === "system" ? "active" : undefined,
        run: () => switchTheme("system", "System Default"),
      },
    ];

    if (user && typeof auth?.logout === "function") {
      actions.push({
        id: "action-signout",
        section: "Actions",
        label: "Sign Out",
        description: "Revoke the current session and return to Overview",
        keywords: "sign out logout exit",
        run: async () => {
          onOpenChange(false);
          await auth.logout(false);
          router.push("/");
        },
      });
    }

    return [...nav, ...actions];
  }, [
    auth,
    canAccessAdmin,
    canCreateTask,
    canViewAgents,
    canViewApprovals,
    canViewCapabilities,
    canViewExecutions,
    canViewMemory,
    canViewTasks,
    onOpenChange,
    pendingApprovalsCount,
    preference,
    pushToast,
    refreshHealth,
    router,
    setThemePreference,
    user,
  ]);

  const trimmedQuery = query.trim();

  const filteredItems = useMemo<PaletteItem[]>(() => {
    const q = trimmedQuery.toLowerCase();
    const matches = q
      ? allItems.filter((item) =>
          `${item.label} ${item.description} ${item.keywords}`
            .toLowerCase()
            .includes(q),
        )
      : allItems;

    if (user && canCreateTask && trimmedQuery.length >= 3) {
      const delegateItem: PaletteItem = {
        id: "goal-delegate",
        section: "Goal",
        label: `Delegate goal: "${trimmedQuery}"`,
        description: "Open Mission Composer with this objective pre-filled",
        keywords: trimmedQuery,
        badge: "Enter",
        run: () => {
          onOpenChange(false);
          router.push(
            `/tasks/new?objective=${encodeURIComponent(trimmedQuery)}`,
          );
        },
      };
      return [delegateItem, ...matches];
    }

    return matches;
  }, [allItems, canCreateTask, onOpenChange, router, trimmedQuery, user]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, open]);

  if (!open) return null;

  const handleInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      onOpenChange(false);
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (filteredItems.length === 0) return;
      setActiveIndex((prev) => (prev + 1) % filteredItems.length);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (filteredItems.length === 0) return;
      setActiveIndex(
        (prev) => (prev - 1 + filteredItems.length) % filteredItems.length,
      );
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      const selected = filteredItems[activeIndex];
      if (selected) {
        void selected.run();
      }
    }
  };

  let lastSection: PaletteItem["section"] | null = null;

  return (
    <div
      className="fixed inset-0 z-[70] flex items-start justify-center bg-[var(--atlas-backdrop)] px-4 pt-[12vh] backdrop-blur-sm"
      role="presentation"
      onClick={() => onOpenChange(false)}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        className="atlas-fade-in w-full max-w-xl overflow-hidden rounded-2xl border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-elevated)] shadow-[var(--atlas-shadow-elevated)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 border-b border-[var(--atlas-border-subtle)] px-4 py-3">
          <svg
            className="h-4 w-4 shrink-0 text-[var(--atlas-text-muted)]"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            aria-hidden="true"
          >
            <circle cx="11" cy="11" r="7" />
            <path strokeLinecap="round" d="m20 20-3.5-3.5" />
          </svg>
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleInputKeyDown}
            placeholder={
              user && canCreateTask
                ? "Search commands, pages, or type a goal to delegate..."
                : "Search commands or pages..."
            }
            aria-label="Search commands"
            className="w-full bg-transparent text-sm text-[var(--atlas-text-primary)] placeholder:text-[var(--atlas-text-muted)] focus:outline-none"
          />
          <kbd className="hidden shrink-0 rounded border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--atlas-text-muted)] sm:inline">
            ESC
          </kbd>
        </div>

        <div
          role="listbox"
          aria-label="Available commands"
          className="max-h-[55vh] overflow-y-auto p-2"
        >
          {filteredItems.length === 0 ? (
            <p className="px-4 py-8 text-center text-xs text-[var(--atlas-text-muted)]">
              No matching commands found.
            </p>
          ) : (
            filteredItems.map((item, idx) => {
              const showSection = item.section !== lastSection;
              lastSection = item.section;
              const isSelected = idx === activeIndex;
              return (
                <div key={item.id}>
                  {showSection && (
                    <p className="px-3 pb-1 pt-2.5 text-[10px] font-semibold uppercase tracking-widest text-[var(--atlas-text-muted)]">
                      {item.section}
                    </p>
                  )}
                  <button
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => void item.run()}
                    className={`flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2.5 text-left transition-colors ${
                      isSelected
                        ? "bg-[var(--atlas-accent-primary-soft)] text-[var(--atlas-text-primary)]"
                        : "text-[var(--atlas-text-primary)] hover:bg-[var(--atlas-border-subtle)]"
                    }`}
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">
                        {item.label}
                      </p>
                      <p className="truncate text-xs text-[var(--atlas-text-secondary)]">
                        {item.description}
                      </p>
                    </div>
                    {item.badge && (
                      <span className="shrink-0 rounded-full border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] px-2 py-0.5 font-mono text-[10px] font-medium text-[var(--atlas-accent-primary)]">
                        {item.badge}
                      </span>
                    )}
                  </button>
                </div>
              );
            })
          )}
        </div>

        <div className="flex items-center justify-between border-t border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] px-4 py-2 text-[11px] text-[var(--atlas-text-muted)]">
          <span>Use ↑ ↓ to navigate · Enter to run</span>
          <span className="font-mono">Ctrl / Cmd + K</span>
        </div>
      </div>
    </div>
  );
}
