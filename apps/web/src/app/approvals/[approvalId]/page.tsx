import { AppShell } from "@/components/AppShell";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import { ApprovalDetailView } from "@/components/approvals";

export default async function ApprovalDetailPage({
  params,
}: {
  params: Promise<{ approvalId: string }>;
}) {
  const { approvalId } = await params;

  return (
    <AppShell
      title="Approval Detail"
      subtitle="Inspect the requested action, review policy decisions, and record your authorization."
    >
      <ProtectedRoute requiredPermission="approvals:read:own">
        <ApprovalDetailView approvalId={approvalId} />
      </ProtectedRoute>
    </AppShell>
  );
}
