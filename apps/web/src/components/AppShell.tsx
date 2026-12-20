"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { ReactNode } from "react";
import { useAuth } from "@/lib/auth-context";
import { hasPermission } from "@/lib/validation";

export function AppShell({
  title,
  subtitle,
  children,
}: {
  title?: string;
  subtitle?: string;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const { user, profile, logout, isLoggingOut } = useAuth();

  const permissions = profile?.permissions;
  const canViewTasks = hasPermission(permissions, "tasks:read:own");
  const canViewApprovals = hasPermission(permissions, "approvals:read:own");
  const canViewExecutions = hasPermission(permissions, "executions:read:own");
  const canViewAgents = hasPermission(permissions, "agents:read");
  const canAccessAdmin = hasPermission(permissions, "users:list");

  const navItems: Array<{ href: string; label: string; prefetch?: boolean }> = user
    ? [
        { href: "/", label: "Overview" },
        ...(canViewTasks ? [{ href: "/dashboard", label: "Dashboard" }] : []),
        ...(canViewTasks ? [{ href: "/tasks", label: "Tasks" }] : []),
        ...(canViewApprovals ? [{ href: "/approvals", label: "Approvals" }] : []),
        ...(canViewExecutions ? [{ href: "/executions", label: "Executions" }] : []),
        ...(canViewAgents ? [{ href: "/agents", label: "Agents" }] : []),
        { href: "/profile", label: "Profile" },
        { href: "/settings", label: "Settings" },
        { href: "/sessions", label: "Sessions" },
        ...(canAccessAdmin ? [{ href: "/admin", label: "Admin" }] : []),
      ]
    : [
        { href: "/", label: "Overview" },
        { href: "/login", label: "Sign In" },
        { href: "/register", label: "Register" },
      ];

  const handleSignOut = async () => {
    await logout(false);
    router.push("/");
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <nav className="border-b border-slate-800/80 bg-slate-950/90 backdrop-blur">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-6 py-4">
          <Link href="/" className="flex items-center gap-2.5">
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-cyan-500/15 text-sm font-bold text-cyan-400 border border-cyan-500/30">
              A
            </span>
            <div>
              <span className="text-sm font-semibold tracking-wide text-white">ATLAS</span>
              <span className="ml-2 text-xs text-slate-400">Control Plane</span>
            </div>
          </Link>

          <div className="flex flex-wrap items-center gap-2">
            {navItems.map((item) => {
              const active =
                item.href === "/"
                  ? pathname === "/"
                  : pathname === item.href || pathname.startsWith(`${item.href}/`);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  prefetch={item.prefetch}
                  className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                    active
                      ? "bg-cyan-500/15 text-cyan-300 border border-cyan-500/30"
                      : "text-slate-300 hover:bg-slate-900 hover:text-white"
                  }`}
                >
                  {item.label}
                </Link>
              );
            })}
            {user && (
              <div className="ml-2 flex items-center gap-2 border-l border-slate-800 pl-3">
                <span className="hidden sm:inline text-xs text-slate-400">
                  {user.roles[0] ?? "USER"}
                </span>
                <button
                  type="button"
                  disabled={isLoggingOut}
                  onClick={() => void handleSignOut()}
                  className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-800 disabled:opacity-50"
                >
                  Sign Out
                </button>
              </div>
            )}
          </div>
        </div>
      </nav>

      <main className="mx-auto max-w-7xl px-6 py-8 space-y-6">
        {(title || subtitle) && (
          <header className="border-b border-slate-800 pb-4">
            {title && <h1 className="text-2xl font-semibold text-white">{title}</h1>}
            {subtitle && <p className="mt-1 text-sm text-slate-400">{subtitle}</p>}
          </header>
        )}
        {children}
      </main>
    </div>
  );
}
