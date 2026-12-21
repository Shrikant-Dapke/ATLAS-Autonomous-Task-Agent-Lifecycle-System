"use client";

import type { TaskEventItem } from "@atlas/shared-types";
import { formatDateTime } from "@/lib/format";
import { TONE_DOT_CLASSES } from "@/lib/status-maps";
import { formatTaskEvent } from "@/lib/task-events-format";
import { JsonTextViewer } from "@/components/ui";

export function TaskTimeline({
  events,
}: {
  events: readonly TaskEventItem[];
}) {
  if (!events.length) {
    return (
      <p className="rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/50 px-4 py-3 text-xs text-[var(--atlas-text-muted)]">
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
      {ordered.map((event) => {
        const meta = formatTaskEvent(event);
        return (
          <li
            key={event.id}
            className="space-y-2 rounded-xl border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-canvas)]/50 p-3.5 text-xs"
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded border border-[var(--atlas-border-strong)] bg-[var(--atlas-bg-surface)] px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums text-[var(--atlas-text-secondary)]">
                    #{event.sequence}
                  </span>
                  <span
                    aria-hidden="true"
                    className={`h-2 w-2 rounded-full ${TONE_DOT_CLASSES[meta.tone]}`}
                  />
                  <span className="font-semibold text-[var(--atlas-text-primary)]">
                    {meta.label}
                  </span>
                  <span className="rounded-full border border-[var(--atlas-border-subtle)] bg-[var(--atlas-bg-elevated)] px-2 py-0.5 font-mono text-[10px] text-[var(--atlas-text-muted)]">
                    {event.event_type}
                  </span>
                </div>
                {meta.summary && (
                  <p className="text-[11px] text-[var(--atlas-text-secondary)]">
                    {meta.summary}
                  </p>
                )}
              </div>

              <time
                dateTime={event.created_at}
                className="font-mono text-[11px] tabular-nums text-[var(--atlas-text-muted)]"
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
        );
      })}
    </ol>
  );
}
