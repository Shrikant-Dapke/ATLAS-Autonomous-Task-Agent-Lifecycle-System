"use client";

import { Suspense } from "react";
import { AppShell } from "@/components/AppShell";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import { MemoryHubView } from "@/components/memory";
import { LoadingState } from "@/components/ui";

export default function MemoryPage() {
  return (
    <ProtectedRoute>
      <AppShell
        title="Memory & Knowledge"
        subtitle="Persistent personal memory, proposed review governance, and semantic knowledge documents."
      >
        <Suspense fallback={<LoadingState label="Loading Memory Hub..." />}>
          <MemoryHubView />
        </Suspense>
      </AppShell>
    </ProtectedRoute>
  );
}
