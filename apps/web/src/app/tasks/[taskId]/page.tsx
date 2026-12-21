import { AppShell } from "@/components/AppShell";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import { TaskDetailView } from "@/components/tasks";

export default async function TaskDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ taskId: string }>;
  searchParams?: Promise<{ step?: string | string[] }>;
}) {
  const { taskId } = await params;
  const resolvedSearchParams = searchParams ? await searchParams : undefined;
  const rawStep = resolvedSearchParams?.step;
  const initialStepKey =
    typeof rawStep === "string" && rawStep.trim().length > 0
      ? rawStep.trim()
      : null;

  return (
    <AppShell
      title="Mission Control"
      subtitle="Inspect the validated Mission DAG, review intelligence briefs, authorize approvals, and monitor live execution."
    >
      <ProtectedRoute requiredPermission="tasks:read:own">
        <TaskDetailView taskId={taskId} initialStepKey={initialStepKey} />
      </ProtectedRoute>
    </AppShell>
  );
}
