import { AppShell } from "@/components/AppShell";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import { TaskDetailView } from "@/components/tasks";

export default async function TaskDetailPage({
  params,
}: {
  params: Promise<{ taskId: string }>;
}) {
  const { taskId } = await params;

  return (
    <AppShell
      title="Task Detail"
      subtitle="Monitor live task progress, inspect DAG plan revisions, review linked approvals and executions, and manage lifecycle controls."
    >
      <ProtectedRoute requiredPermission="tasks:read:own">
        <TaskDetailView taskId={taskId} />
      </ProtectedRoute>
    </AppShell>
  );
}
