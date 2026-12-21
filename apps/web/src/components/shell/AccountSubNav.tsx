"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useAuth } from "@/lib/auth-context";
import { hasPermission } from "@/lib/validation";

const ACCOUNT_TABS: ReadonlyArray<{
  href: string;
  label: string;
  requiredPermission?: string;
}> = [
  { href: "/profile", label: "Profile" },
  { href: "/settings", label: "Settings" },
  { href: "/sessions", label: "Sessions" },
  { href: "/admin", label: "Admin Console", requiredPermission: "users:list" },
];

export function AccountSubNav() {
  const pathname = usePathname();
  const { profile } = useAuth();
  const permissions = profile?.permissions;

  const visibleTabs = ACCOUNT_TABS.filter(
    (tab) =>
      !tab.requiredPermission ||
      hasPermission(permissions, tab.requiredPermission),
  );

  return (
    <nav
      aria-label="Account navigation"
      className="inline-flex flex-wrap rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-surface)] p-1"
    >
      {visibleTabs.map((tab) => {
        const active = pathname === tab.href;
        return (
          <Link
            key={tab.href}
            href={tab.href}
            aria-current={active ? "page" : undefined}
            className={`rounded-lg px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              active
                ? "border border-[var(--atlas-accent-primary)]/40 bg-[var(--atlas-accent-primary-soft)] text-[var(--atlas-accent-primary)]"
                : "text-[var(--atlas-text-secondary)] hover:text-[var(--atlas-text-primary)]"
            }`}
          >
            {tab.label}
          </Link>
        );
      })}
    </nav>
  );
}
