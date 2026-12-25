"use client";

import { Suspense } from "react";
import { AppShell } from "@/components/AppShell";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import { CapabilitiesHub } from "@/components/capabilities";
import { LoadingState } from "@/components/ui";

export default function CapabilitiesPage() {
  return (
    <ProtectedRoute>
      <AppShell
        title="Capabilities Hub"
        subtitle="Discover platform tools, manage paired desktop devices, and govern authorized local workspaces."
      >
        <Suspense fallback={<LoadingState label="Loading Capabilities Hub..." />}>
          <CapabilitiesHub />
        </Suspense>
      </AppShell>
    </ProtectedRoute>
  );
}
