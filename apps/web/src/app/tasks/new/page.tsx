"use client";

import Link from "next/link";
import { AppShell } from "@/components/AppShell";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import { TaskBuilderForm } from "@/components/tasks";

export default function NewTaskPage() {
  return (
    <AppShell
      title="New Task"
      subtitle="Define your objective, set autonomy and data classification boundaries, choose optional agent restrictions, and preview the validated DAG plan before execution."
    >
      <ProtectedRoute requiredPermission="tasks:create">
        <div className="space-y-4">
          <Link
            href="/tasks"
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-slate-700 hover:bg-slate-800"
          >
            &larr; Back to Tasks
          </Link>
          <TaskBuilderForm />
        </div>
      </ProtectedRoute>
    </AppShell>
  );
}
