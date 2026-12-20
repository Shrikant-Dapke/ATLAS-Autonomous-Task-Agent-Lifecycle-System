"use client";

import type { TaskEventItem } from "@atlas/shared-types";
import { formatDateTime } from "@/lib/format";
import { JsonTextViewer } from "@/components/ui";

export function TaskTimeline({
  events,
}: {
  events: readonly TaskEventItem[];
}) {
  if (!events.length) {
    return (
      <p className="rounded-xl border border-slate-800 bg-slate-900/40 px-4 py-3 text-xs text-slate-400">
        No task events recorded yet.
      </p>
    );
  }

  const ordered = [...events].sort((a, b) => a.sequence - b.sequence);

  return (
    <ol
      aria-label="Task event timeline"
      className="space-y-2.5"
      aria-live="polite"
    >
      {ordered.map((event) => (
        <li
          key={event.id}
          className="rounded-xl border border-slate-800 bg-slate-900/60 p-3.5 space-y-2 text-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded border border-slate-700 bg-slate-950 px-2 py-0.5 font-mono text-[11px] font-medium text-slate-300">
                #{event.sequence}
              </span>
              <span className="rounded-full border border-cyan-500/40 bg-cyan-500/10 px-2.5 py-0.5 font-mono text-[11px] font-medium text-cyan-200">
                {event.event_type}
              </span>
            </div>
            <time
              dateTime={event.created_at}
              className="text-[11px] text-slate-400"
            >
              {formatDateTime(event.created_at)}
            </time>
          </div>
          <JsonTextViewer
            data={event.payload}
            title="Event Payload"
            defaultExpanded={false}
            emptyLabel="No payload."
          />
        </li>
      ))}
    </ol>
  );
}
