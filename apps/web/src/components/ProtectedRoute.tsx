"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { ReactNode, useEffect } from "react";
import type { RoleName } from "@atlas/shared-types";
import { useAuth } from "@/lib/auth-context";
import { hasAnyRole, hasPermission } from "@/lib/validation";

export function ProtectedRoute({
  children,
  requiredPermission,
  requiredRoles,
}: {
  children: ReactNode;
  requiredPermission?: string;
  requiredRoles?: readonly RoleName[];
}) {
  const router = useRouter();
  const pathname = usePathname();
  const { user, profile, isBootstrapping } = useAuth();

  useEffect(() => {
    if (!isBootstrapping && !user) {
      const nextParam = encodeURIComponent(pathname || "/");
      router.replace(`/login?next=${nextParam}`);
    }
  }, [isBootstrapping, pathname, router, user]);

  if (isBootstrapping || !user) {
    return (
      <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-8 text-center">
        <p className="text-sm text-slate-400">Verifying session...</p>
      </div>
    );
  }

  const missingPermission =
    requiredPermission && !hasPermission(profile?.permissions, requiredPermission);
  const missingRole = requiredRoles && !hasAnyRole(user.roles, requiredRoles);

  if (missingPermission || missingRole) {
    return (
      <div className="rounded-xl border border-rose-800/70 bg-rose-950/30 p-8 space-y-3">
        <h2 className="text-lg font-semibold text-rose-200">Access Denied</h2>
        <p className="text-sm text-slate-300">
          Your account does not have the required permissions to view this page.
        </p>
        <Link href="/" className="inline-block text-sm text-cyan-400 hover:underline">
          Return to Overview
        </Link>
      </div>
    );
  }

  return <>{children}</>;
}
