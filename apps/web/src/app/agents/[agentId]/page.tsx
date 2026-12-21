import { AppShell } from "@/components/AppShell";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import { AgentDetailView } from "@/components/agents";

export default async function AgentDetailPage({
  params,
}: {
  params: Promise<{ agentId: string }>;
}) {
  const { agentId } = await params;

  return (
    <AppShell
      title="Agent Studio"
      subtitle="Inspect capabilities, compare immutable versions, validate changes, and manage agent lifecycle."
    >
      <ProtectedRoute requiredPermission="agents:read">
        <AgentDetailView agentId={agentId} />
      </ProtectedRoute>
    </AppShell>
  );
}
