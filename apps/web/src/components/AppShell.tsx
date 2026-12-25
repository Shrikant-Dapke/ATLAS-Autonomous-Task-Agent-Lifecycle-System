"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import type { ThemePreference } from "@atlas/shared-types";
import {
  CommandPalette,
  SystemStatusPill,
  useShellStatus,
  useToast,
} from "@/components/shell";
import { useAuth } from "@/lib/auth-context";
import { useTheme } from "@/lib/theme-context";
import { hasPermission } from "@/lib/validation";

interface NavItem {
  href: string;
  label: string;
  prefetch?: boolean;
  badge?: number | null;
  icon: ReactNode;
}

const ICON_PROPS = {
  className: "h-4 w-4 shrink-0",
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.8,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": true as const,
};

function IconOverview() {
  return (
    <svg {...ICON_PROPS}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 3v4M12 17v4M3 12h4M17 12h4" />
    </svg>
  );
}

function IconDashboard() {
  return (
    <svg {...ICON_PROPS}>
      <rect x="3" y="3" width="8" height="8" rx="1.5" />
      <rect x="13" y="3" width="8" height="5" rx="1.5" />
      <rect x="13" y="10" width="8" height="11" rx="1.5" />
      <rect x="3" y="13" width="8" height="8" rx="1.5" />
    </svg>
  );
}

function IconTasks() {
  return (
    <svg {...ICON_PROPS}>
      <path d="M9 6h11M9 12h11M9 18h11" />
      <circle cx="4.5" cy="6" r="1.25" />
      <circle cx="4.5" cy="12" r="1.25" />
      <circle cx="4.5" cy="18" r="1.25" />
    </svg>
  );
}

function IconApprovals() {
  return (
    <svg {...ICON_PROPS}>
      <path d="M12 3 4 7v5c0 4.8 3.4 8.7 8 9.9 4.6-1.2 8-5.1 8-9.9V7l-8-4Z" />
      <path d="m9 12 2 2 4-4" />
    </svg>
  );
}

function IconExecutions() {
  return (
    <svg {...ICON_PROPS}>
      <polyline points="4 17 10 11 4 5" />
      <line x1="12" y1="19" x2="20" y2="19" />
    </svg>
  );
}

function IconAgents() {
  return (
    <svg {...ICON_PROPS}>
      <rect x="4" y="8" width="16" height="12" rx="3" />
      <path d="M12 4v4M9 13h.01M15 13h.01M9 17h6" />
    </svg>
  );
}

function IconMemory() {
  return (
    <svg {...ICON_PROPS}>
      <path d="M12 3a5 5 0 0 0-5 5v1a3 3 0 0 0-2 5.24A4 4 0 0 0 9 21h6a4 4 0 0 0 4-6.76A3 3 0 0 0 17 9V8a5 5 0 0 0-5-5Z" />
      <path d="M12 3v18M8 12h8" />
    </svg>
  );
}

function IconCapabilities() {
  return (
    <svg {...ICON_PROPS}>
      <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76Z" />
    </svg>
  );
}

function resolveSectionLabel(pathname: string, title?: string): string {
  if (title) return title;
  if (pathname === "/") return "Overview";
  if (pathname.startsWith("/dashboard")) return "Command Center";
  if (pathname.startsWith("/tasks/new")) return "New Mission";
  if (pathname.startsWith("/tasks/")) return "Mission Detail";
  if (pathname.startsWith("/tasks")) return "Missions";
  if (pathname.startsWith("/approvals/")) return "Approval Detail";
  if (pathname.startsWith("/approvals")) return "Approval Center";
  if (pathname.startsWith("/executions/")) return "Execution Detail";
  if (pathname.startsWith("/executions")) return "Execution Explorer";
  if (pathname.startsWith("/agents")) return "Agent Studio";
  if (pathname.startsWith("/capabilities")) return "Capabilities Hub";
  if (pathname.startsWith("/memory")) return "Memory & Knowledge";
  if (pathname.startsWith("/profile")) return "Profile";
  if (pathname.startsWith("/settings")) return "Settings";
  if (pathname.startsWith("/sessions")) return "Active Sessions";
  if (pathname.startsWith("/admin")) return "Admin Console";
  if (pathname.startsWith("/login")) return "Sign In";
  if (pathname.startsWith("/register")) return "Register";
  return "ATLAS";
}

function ThemeSegmentedControl({
  preference,
  onSelect,
  disabled,
}: {
  preference: ThemePreference;
  onSelect: (next: ThemePreference) => void;
  disabled?: boolean;
}) {
  const options: Array<{ value: ThemePreference; label: string }> = [
    { value: "dark", label: "Dark" },
    { value: "light", label: "Light" },
    { value: "system", label: "System" },
  ];
  return (
    <div
      role="group"
      aria-label="Theme preference"
      className="grid grid-cols-3 gap-1 rounded-lg border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] p-1"
    >
      {options.map((opt) => {
        const active = preference === opt.value;
        return (
          <button
            key={opt.value}
            type="button"
            disabled={disabled}
            aria-pressed={active}
            onClick={() => onSelect(opt.value)}
            className={`rounded-md px-2 py-1 text-[11px] font-medium transition-colors disabled:opacity-50 ${
              active
                ? "bg-[var(--atlas-accent-primary-soft)] text-[var(--atlas-accent-primary)]"
                : "text-[var(--atlas-text-secondary)] hover:text-[var(--atlas-text-primary)]"
            }`}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

export function AppShell({
  title,
  subtitle,
  children,
}: {
  title?: string;
  subtitle?: string;
  children: ReactNode;
}) {
  const pathname = usePathname() || "/";
  const router = useRouter();
  const auth = useAuth();
  const { user, profile, logout, isLoggingOut } = auth;
  const { preference, resolvedTheme, isSaving, setThemePreference } =
    useTheme();
  const { pendingApprovalsCount } = useShellStatus();
  const { pushToast } = useToast();

  const [railCollapsed, setRailCollapsed] = useState(false);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);

  const accountMenuId = useId();
  const accountContainerRef = useRef<HTMLDivElement | null>(null);
  const accountTriggerRef = useRef<HTMLButtonElement | null>(null);
  const mobileCloseRef = useRef<HTMLButtonElement | null>(null);

  const permissions = profile?.permissions;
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

  const operationsItems = useMemo<NavItem[]>(
    () => [
      { href: "/", label: "Overview", icon: <IconOverview /> },
      ...(canViewTasks
        ? [
            {
              href: "/dashboard",
              label: "Dashboard",
              icon: <IconDashboard />,
            },
            { href: "/tasks", label: "Tasks", icon: <IconTasks /> },
          ]
        : []),
      ...(canViewApprovals
        ? [
            {
              href: "/approvals",
              label: "Approvals",
              badge: pendingApprovalsCount,
              icon: <IconApprovals />,
            },
          ]
        : []),
      ...(canViewExecutions
        ? [
            {
              href: "/executions",
              label: "Executions",
              icon: <IconExecutions />,
            },
          ]
        : []),
    ],
    [canViewApprovals, canViewExecutions, canViewTasks, pendingApprovalsCount],
  );

  const capabilitiesItems = useMemo<NavItem[]>(
    () => [
      ...(canViewAgents
        ? [{ href: "/agents", label: "Agents", icon: <IconAgents /> }]
        : []),
      ...(canViewCapabilities
        ? [
            {
              href: "/capabilities",
              label: "Capabilities",
              icon: <IconCapabilities />,
            },
          ]
        : []),
      ...(canViewMemory
        ? [{ href: "/memory", label: "Memory", icon: <IconMemory /> }]
        : []),
    ],
    [canViewAgents, canViewCapabilities, canViewMemory],
  );

  const accountLinks = useMemo(
    () => [
      { href: "/profile", label: "Profile" },
      { href: "/settings", label: "Settings" },
      { href: "/sessions", label: "Sessions" },
      ...(canAccessAdmin ? [{ href: "/admin", label: "Admin" }] : []),
    ],
    [canAccessAdmin],
  );

  // Close transient menus on route change.
  useEffect(() => {
    setMobileDrawerOpen(false);
    setAccountMenuOpen(false);
  }, [pathname]);

  // Dismiss account popover on Escape or outside click.
  useEffect(() => {
    if (!accountMenuOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setAccountMenuOpen(false);
        accountTriggerRef.current?.focus();
      }
    };
    const onMouseDown = (event: MouseEvent) => {
      if (
        accountContainerRef.current &&
        !accountContainerRef.current.contains(event.target as Node)
      ) {
        setAccountMenuOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    document.addEventListener("mousedown", onMouseDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("mousedown", onMouseDown);
    };
  }, [accountMenuOpen]);

  // Focus close button and support Escape in mobile drawer.
  useEffect(() => {
    if (!mobileDrawerOpen) return;
    mobileCloseRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setMobileDrawerOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mobileDrawerOpen]);

  const isRouteActive = (href: string): boolean =>
    href === "/"
      ? pathname === "/"
      : pathname === href || pathname.startsWith(`${href}/`);

  const handleSignOut = async () => {
    await logout(false);
    router.push("/");
  };

  const handleThemeSelect = async (next: ThemePreference) => {
    try {
      await setThemePreference(next);
      pushToast({
        tone: "success",
        title: `Theme set to ${next}`,
        description: user
          ? "Saved to your account preferences."
          : "Applied for this session.",
      });
    } catch {
      pushToast({
        tone: "error",
        title: "Failed to save theme preference",
        description: "Reverted to your previous setting.",
      });
    }
  };

  const sectionLabel = resolveSectionLabel(pathname, title);
  const displayName = user?.full_name || user?.email || "Account";
  const displayInitial = displayName.charAt(0).toUpperCase() || "A";

  const renderNavLink = (item: NavItem, compact: boolean) => {
    const active = isRouteActive(item.href);
    const hasBadge = typeof item.badge === "number" && item.badge > 0;
    return (
      <Link
        key={item.href}
        href={item.href}
        prefetch={item.prefetch}
        title={compact ? item.label : undefined}
        aria-current={active ? "page" : undefined}
        onClick={() => setMobileDrawerOpen(false)}
        className={`group relative flex items-center gap-3 rounded-xl px-3 py-2 text-xs font-medium transition-colors ${
          compact ? "justify-center px-2" : "justify-between"
        } ${
          active
            ? "border border-[var(--atlas-accent-primary)]/30 bg-[var(--atlas-accent-primary-soft)] text-[var(--atlas-accent-primary)]"
            : "border border-transparent text-[var(--atlas-text-secondary)] hover:bg-[var(--atlas-bg-elevated)] hover:text-[var(--atlas-text-primary)]"
        }`}
      >
        <span className="flex min-w-0 items-center gap-2.5">
          {item.icon}
          {!compact && <span className="truncate">{item.label}</span>}
        </span>
        {hasBadge && !compact && (
          <span
            aria-label={`${item.badge} pending`}
            className="atlas-tabular shrink-0 rounded-full border border-[var(--atlas-status-warn)]/45 bg-[var(--atlas-status-warn-soft)] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[var(--atlas-status-warn)]"
          >
            {item.badge}
          </span>
        )}
        {hasBadge && compact && (
          <span
            aria-label={`${item.badge} pending`}
            className="atlas-pulse absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-[var(--atlas-status-warn)]"
          />
        )}
      </Link>
    );
  };

  if (!user) {
    return (
      <div className="min-h-screen bg-[var(--atlas-bg-canvas)] text-[var(--atlas-text-primary)]">
        <a
          href="#atlas-main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[80] focus:rounded-lg focus:border focus:border-[var(--atlas-accent-primary)] focus:bg-[var(--atlas-bg-elevated)] focus:px-3 py-2 focus:text-xs focus:font-semibold focus:text-[var(--atlas-text-primary)]"
        >
          Skip to main content
        </a>

        <header className="sticky top-0 z-30 h-14 border-b border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-rail)]/90 backdrop-blur-md">
          <div className="mx-auto flex h-full max-w-7xl items-center justify-between gap-3 px-4 sm:px-6">
            <Link href="/" className="flex items-center gap-2.5">
              <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--atlas-accent-primary)]/35 bg-[var(--atlas-accent-primary-soft)] font-mono text-sm font-bold text-[var(--atlas-accent-primary)]">
                A
              </span>
              <div className="leading-tight">
                <span className="text-sm font-semibold tracking-wide text-[var(--atlas-text-primary)]">
                  ATLAS
                </span>
                <span className="ml-2 hidden text-[11px] text-[var(--atlas-text-muted)] sm:inline">
                  Autonomous Control Plane
                </span>
              </div>
            </Link>

            <nav
              aria-label="Primary navigation"
              className="flex items-center gap-2"
            >
              <button
                type="button"
                aria-label="Open command palette"
                onClick={() => setPaletteOpen(true)}
                className="hidden items-center gap-2 rounded-lg border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] px-2.5 py-1.5 text-xs text-[var(--atlas-text-secondary)] transition-colors hover:border-[var(--atlas-border-strong)] hover:text-[var(--atlas-text-primary)] md:inline-flex"
              >
                <span>Commands</span>
                <kbd className="rounded border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] px-1 font-mono text-[10px] text-[var(--atlas-text-muted)]">
                  Ctrl K
                </kbd>
              </button>
              <SystemStatusPill />
              <button
                type="button"
                aria-label={`Switch to ${resolvedTheme === "dark" ? "light" : "dark"} theme`}
                onClick={() =>
                  void handleThemeSelect(
                    resolvedTheme === "dark" ? "light" : "dark",
                  )
                }
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] text-[var(--atlas-text-secondary)] transition-colors hover:border-[var(--atlas-border-strong)] hover:text-[var(--atlas-text-primary)]"
              >
                {resolvedTheme === "dark" ? (
                  <svg {...ICON_PROPS}>
                    <circle cx="12" cy="12" r="4" />
                    <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
                  </svg>
                ) : (
                  <svg {...ICON_PROPS}>
                    <path d="M21 12.79A9 9 0 1 1 11.21 3a7 7 0 0 0 9.79 9.79Z" />
                  </svg>
                )}
              </button>
              <Link
                href="/"
                aria-current={pathname === "/" ? "page" : undefined}
                className={`hidden rounded-lg px-3 py-1.5 text-xs font-medium transition-colors sm:inline-flex ${
                  pathname === "/"
                    ? "border border-[var(--atlas-accent-primary)]/30 bg-[var(--atlas-accent-primary-soft)] text-[var(--atlas-accent-primary)]"
                    : "text-[var(--atlas-text-secondary)] hover:bg-[var(--atlas-bg-elevated)] hover:text-[var(--atlas-text-primary)]"
                }`}
              >
                Overview
              </Link>
              <Link
                href="/login"
                className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                  pathname === "/login"
                    ? "border border-[var(--atlas-accent-primary)]/30 bg-[var(--atlas-accent-primary-soft)] text-[var(--atlas-accent-primary)]"
                    : "text-[var(--atlas-text-secondary)] hover:bg-[var(--atlas-bg-elevated)] hover:text-[var(--atlas-text-primary)]"
                }`}
              >
                Sign In
              </Link>
              <Link
                href="/register"
                className="atlas-on-accent rounded-lg bg-[var(--atlas-accent-primary)] px-3 py-1.5 text-xs font-semibold text-slate-950 transition-opacity hover:opacity-90"
              >
                Register
              </Link>
            </nav>
          </div>
        </header>

        <main
          id="atlas-main-content"
          tabIndex={-1}
          className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8 space-y-6 focus:outline-none"
        >
          {(title || subtitle) && (
            <div className="border-b border-[var(--atlas-border-subtle)] pb-4">
              {title && (
                <h1 className="text-2xl font-semibold tracking-tight text-[var(--atlas-text-primary)]">
                  {title}
                </h1>
              )}
              {subtitle && (
                <p className="mt-1 text-sm text-[var(--atlas-text-secondary)]">
                  {subtitle}
                </p>
              )}
            </div>
          )}
          {children}
        </main>

        <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
      </div>
    );
  }

  return (
    <div className="flex min-h-screen bg-[var(--atlas-bg-canvas)] text-[var(--atlas-text-primary)]">
      <a
        href="#atlas-main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[80] focus:rounded-lg focus:border focus:border-[var(--atlas-accent-primary)] focus:bg-[var(--atlas-bg-elevated)] focus:px-3 focus:py-2 focus:text-xs focus:font-semibold focus:text-[var(--atlas-text-primary)]"
      >
        Skip to main content
      </a>

      {/* Desktop Collapsible Left Navigation Rail */}
      <aside
        aria-label="Primary navigation"
        className={`hidden shrink-0 flex-col border-r border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-rail)] transition-[width] duration-150 lg:sticky lg:top-0 lg:flex lg:h-screen ${
          railCollapsed ? "w-[68px]" : "w-60"
        }`}
      >
        <div
          className={`flex h-14 items-center border-b border-[var(--atlas-border-subtle)] px-3 ${
            railCollapsed ? "justify-center" : "justify-between"
          }`}
        >
          <Link
            href={canViewTasks ? "/dashboard" : "/"}
            className="flex min-w-0 items-center gap-2.5"
            title="ATLAS"
          >
            <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--atlas-accent-primary)]/35 bg-[var(--atlas-accent-primary-soft)] font-mono text-sm font-bold text-[var(--atlas-accent-primary)]">
              A
            </span>
            {!railCollapsed && (
              <div className="min-w-0 leading-tight">
                <p className="truncate text-sm font-semibold tracking-wide text-[var(--atlas-text-primary)]">
                  ATLAS
                </p>
                <p className="truncate text-[10px] font-medium uppercase tracking-widest text-[var(--atlas-text-muted)]">
                  Control Plane
                </p>
              </div>
            )}
          </Link>
          {!railCollapsed && (
            <button
              type="button"
              aria-label="Collapse navigation rail"
              aria-expanded={!railCollapsed}
              onClick={() => setRailCollapsed(true)}
              className="rounded-lg p-1.5 text-[var(--atlas-text-muted)] transition-colors hover:bg-[var(--atlas-bg-elevated)] hover:text-[var(--atlas-text-primary)]"
            >
              <svg {...ICON_PROPS}>
                <path d="m15 18-6-6 6-6" />
              </svg>
            </button>
          )}
        </div>

        <nav className="flex-1 overflow-y-auto px-2.5 py-4 space-y-5">
          {railCollapsed && (
            <button
              type="button"
              aria-label="Expand navigation rail"
              aria-expanded={false}
              onClick={() => setRailCollapsed(false)}
              className="mx-auto flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--atlas-border-subtle)] text-[var(--atlas-text-muted)] transition-colors hover:bg-[var(--atlas-bg-elevated)] hover:text-[var(--atlas-text-primary)]"
            >
              <svg {...ICON_PROPS}>
                <path d="m9 18 6-6-6-6" />
              </svg>
            </button>
          )}

          <div className="space-y-1">
            {!railCollapsed && (
              <p className="px-3 pb-1 text-[10px] font-semibold uppercase tracking-widest text-[var(--atlas-text-muted)]">
                Operations
              </p>
            )}
            {operationsItems.map((item) => renderNavLink(item, railCollapsed))}
          </div>

          {capabilitiesItems.length > 0 && (
            <div className="space-y-1">
              {!railCollapsed && (
                <p className="px-3 pb-1 text-[10px] font-semibold uppercase tracking-widest text-[var(--atlas-text-muted)]">
                  Capabilities
                </p>
              )}
              {capabilitiesItems.map((item) =>
                renderNavLink(item, railCollapsed),
              )}
            </div>
          )}
        </nav>

        {/* Account Footer with Popover + Direct Sign Out */}
        <div
          ref={accountContainerRef}
          className="relative border-t border-[var(--atlas-border-subtle)] p-2.5 space-y-2"
        >
          {accountMenuOpen && (
            <div
              id={accountMenuId}
              role="region"
              aria-label="Account menu"
              className={`atlas-fade-in absolute bottom-full z-50 mb-2 w-60 rounded-2xl border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-elevated)] p-3 shadow-[var(--atlas-shadow-elevated)] space-y-3 ${
                railCollapsed ? "left-2" : "left-2.5"
              }`}
            >
              <div className="space-y-0.5 px-2">
                <p className="truncate text-xs font-semibold text-[var(--atlas-text-primary)]">
                  {displayName}
                </p>
                <p className="truncate text-[11px] text-[var(--atlas-text-muted)]">
                  {user.email} · {user.roles[0] ?? "USER"}
                </p>
              </div>
              <div className="space-y-0.5 border-t border-[var(--atlas-border-subtle)] pt-2">
                {accountLinks.map((link) => (
                  <Link
                    key={link.href}
                    href={link.href}
                    className={`block rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors ${
                      isRouteActive(link.href)
                        ? "bg-[var(--atlas-accent-primary-soft)] text-[var(--atlas-accent-primary)]"
                        : "text-[var(--atlas-text-secondary)] hover:bg-[var(--atlas-border-subtle)] hover:text-[var(--atlas-text-primary)]"
                    }`}
                  >
                    {link.label}
                  </Link>
                ))}
              </div>
              <div className="space-y-1.5 border-t border-[var(--atlas-border-subtle)] pt-2">
                <p className="px-1 text-[10px] font-semibold uppercase tracking-widest text-[var(--atlas-text-muted)]">
                  Theme
                </p>
                <ThemeSegmentedControl
                  preference={preference}
                  disabled={isSaving}
                  onSelect={(next) => void handleThemeSelect(next)}
                />
              </div>
            </div>
          )}

          <button
            ref={accountTriggerRef}
            type="button"
            aria-expanded={accountMenuOpen}
            aria-controls={accountMenuId}
            aria-label="Toggle account menu"
            onClick={() => setAccountMenuOpen((prev) => !prev)}
            className={`flex w-full items-center gap-2.5 rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] px-2.5 py-2 text-left transition-colors hover:border-[var(--atlas-border-strong)] ${
              railCollapsed ? "justify-center px-1.5" : ""
            }`}
          >
            <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--atlas-accent-ai-soft)] font-mono text-xs font-semibold text-[var(--atlas-accent-ai)]">
              {displayInitial}
            </span>
            {!railCollapsed && (
              <div className="min-w-0 flex-1 leading-tight">
                <p className="truncate text-xs font-medium text-[var(--atlas-text-primary)]">
                  {displayName}
                </p>
                <p className="truncate text-[10px] text-[var(--atlas-text-muted)]">
                  {user.roles[0] ?? "USER"}
                </p>
              </div>
            )}
          </button>

          <button
            type="button"
            disabled={isLoggingOut}
            onClick={() => void handleSignOut()}
            className={`w-full rounded-lg border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--atlas-text-secondary)] transition-colors hover:border-[var(--atlas-border-strong)] hover:bg-[var(--atlas-bg-elevated)] hover:text-[var(--atlas-text-primary)] disabled:opacity-50 ${
              railCollapsed ? "px-1 text-[10px]" : ""
            }`}
          >
            {railCollapsed ? "Out" : "Sign Out"}
          </button>
        </div>
      </aside>

      {/* Mobile Navigation Drawer */}
      {mobileDrawerOpen && (
        <div
          className="fixed inset-0 z-50 lg:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Mobile navigation"
        >
          <div
            className="absolute inset-0 bg-[var(--atlas-backdrop)] backdrop-blur-sm"
            onClick={() => setMobileDrawerOpen(false)}
          />
          <aside className="atlas-fade-in relative flex h-full w-72 max-w-[85vw] flex-col border-r border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-rail)]">
            <div className="flex h-14 items-center justify-between border-b border-[var(--atlas-border-subtle)] px-4">
              <span className="text-sm font-semibold tracking-wide text-[var(--atlas-text-primary)]">
                ATLAS
              </span>
              <button
                ref={mobileCloseRef}
                type="button"
                aria-label="Close navigation menu"
                onClick={() => setMobileDrawerOpen(false)}
                className="rounded-lg p-1.5 text-[var(--atlas-text-secondary)] hover:bg-[var(--atlas-bg-elevated)] hover:text-[var(--atlas-text-primary)]"
              >
                <svg {...ICON_PROPS}>
                  <path d="M6 18 18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
            <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-5">
              <div className="space-y-1">
                <p className="px-3 pb-1 text-[10px] font-semibold uppercase tracking-widest text-[var(--atlas-text-muted)]">
                  Operations
                </p>
                {operationsItems.map((item) => renderNavLink(item, false))}
              </div>
              {capabilitiesItems.length > 0 && (
                <div className="space-y-1">
                  <p className="px-3 pb-1 text-[10px] font-semibold uppercase tracking-widest text-[var(--atlas-text-muted)]">
                    Capabilities
                  </p>
                  {capabilitiesItems.map((item) => renderNavLink(item, false))}
                </div>
              )}
              <div className="space-y-1 border-t border-[var(--atlas-border-subtle)] pt-4">
                <p className="px-3 pb-1 text-[10px] font-semibold uppercase tracking-widest text-[var(--atlas-text-muted)]">
                  Account
                </p>
                {accountLinks.map((link) => (
                  <Link
                    key={link.href}
                    href={link.href}
                    onClick={() => setMobileDrawerOpen(false)}
                    className={`block rounded-xl px-3 py-2 text-xs font-medium transition-colors ${
                      isRouteActive(link.href)
                        ? "bg-[var(--atlas-accent-primary-soft)] text-[var(--atlas-accent-primary)]"
                        : "text-[var(--atlas-text-secondary)] hover:bg-[var(--atlas-bg-elevated)] hover:text-[var(--atlas-text-primary)]"
                    }`}
                  >
                    {link.label}
                  </Link>
                ))}
              </div>
              <div className="space-y-1.5 border-t border-[var(--atlas-border-subtle)] px-2 pt-4">
                <p className="px-1 text-[10px] font-semibold uppercase tracking-widest text-[var(--atlas-text-muted)]">
                  Theme
                </p>
                <ThemeSegmentedControl
                  preference={preference}
                  disabled={isSaving}
                  onSelect={(next) => void handleThemeSelect(next)}
                />
              </div>
            </nav>
            <div className="border-t border-[var(--atlas-border-subtle)] p-3">
              <button
                type="button"
                disabled={isLoggingOut}
                onClick={() => void handleSignOut()}
                className="w-full rounded-lg border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] px-3 py-2 text-xs font-medium text-[var(--atlas-text-primary)] hover:bg-[var(--atlas-bg-elevated)] disabled:opacity-50"
              >
                Sign Out
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Main Column: Top Command Bar + Fluid Content Canvas */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-3 border-b border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-rail)]/90 px-4 backdrop-blur-md sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              aria-label="Open navigation menu"
              onClick={() => setMobileDrawerOpen(true)}
              className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] text-[var(--atlas-text-secondary)] hover:bg-[var(--atlas-bg-elevated)] hover:text-[var(--atlas-text-primary)] lg:hidden"
            >
              <svg {...ICON_PROPS}>
                <path d="M4 6h16M4 12h16M4 18h16" />
              </svg>
            </button>
            <div className="flex min-w-0 items-center gap-2 text-xs">
              <span className="hidden font-mono text-[11px] uppercase tracking-wider text-[var(--atlas-text-muted)] sm:inline">
                ATLAS
              </span>
              <span
                aria-hidden="true"
                className="hidden text-[var(--atlas-text-muted)] sm:inline"
              >
                /
              </span>
              <span className="truncate text-sm font-medium text-[var(--atlas-text-primary)]">
                {sectionLabel}
              </span>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              aria-label="Open command palette"
              onClick={() => setPaletteOpen(true)}
              className="inline-flex items-center gap-2 rounded-lg border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] px-2.5 py-1.5 text-xs text-[var(--atlas-text-secondary)] transition-colors hover:border-[var(--atlas-border-strong)] hover:text-[var(--atlas-text-primary)]"
            >
              <svg
                className="h-3.5 w-3.5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                aria-hidden="true"
              >
                <circle cx="11" cy="11" r="7" />
                <path strokeLinecap="round" d="m20 20-3.5-3.5" />
              </svg>
              <span className="hidden md:inline">Quick Command</span>
              <kbd className="hidden rounded border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)] px-1 font-mono text-[10px] text-[var(--atlas-text-muted)] sm:inline">
                Ctrl K
              </kbd>
            </button>

            <SystemStatusPill />

            {canCreateTask && (
              <Link
                href="/tasks/new"
                className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--atlas-accent-primary)] px-3 py-1.5 text-xs font-semibold text-slate-950 transition-opacity hover:opacity-90 whitespace-nowrap"
              >
                <span aria-hidden="true">+</span>
                <span className="hidden sm:inline">New Mission</span>
                <span className="sm:hidden">New</span>
              </Link>
            )}
          </div>
        </header>

        <main
          id="atlas-main-content"
          tabIndex={-1}
          className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:px-6 lg:px-8 lg:py-8 space-y-6 focus:outline-none"
        >
          {(title || subtitle) && (
            <div className="border-b border-[var(--atlas-border-subtle)] pb-4">
              {title && (
                <h1 className="text-2xl font-semibold tracking-tight text-[var(--atlas-text-primary)]">
                  {title}
                </h1>
              )}
              {subtitle && (
                <p className="mt-1 text-sm text-[var(--atlas-text-secondary)]">
                  {subtitle}
                </p>
              )}
            </div>
          )}
          {children}
        </main>
      </div>

      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
    </div>
  );
}
