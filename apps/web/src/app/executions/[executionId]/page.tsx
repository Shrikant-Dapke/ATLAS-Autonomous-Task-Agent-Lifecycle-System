import { AppShell } from "@/components/AppShell";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import { ExecutionDetailView } from "@/components/executions";

export default async function ExecutionDetailPage({
  params,
}: {
  params: Promise<{ executionId: string }>;
}) {
  const { executionId } = await params;

  return (
    <AppShell
      title="Execution Detail"
      subtitle="Inspect lifecycle telemetry, immutable policy decisions, approvals, invocations, and artifacts."
    >
      <ProtectedRoute requiredPermission="executions:read:own">
        <ExecutionDetailView executionId={executionId} />
      </ProtectedRoute>
    </AppShell>
  );
}
