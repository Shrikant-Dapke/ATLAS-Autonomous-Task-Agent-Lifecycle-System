"use client";

import { TextOutputViewer } from "./TextOutputViewer";

/**
 * Pretty-prints JSON data strictly as escaped text via TextOutputViewer.
 */
export function JsonTextViewer({
  data,
  title = "JSON Data",
  defaultExpanded = true,
  showSensitiveNotice = false,
  emptyLabel = "No data.",
}: {
  data: unknown;
  title?: string;
  defaultExpanded?: boolean;
  showSensitiveNotice?: boolean;
  emptyLabel?: string;
}) {
  let formatted: string | null = null;
  if (data !== null && data !== undefined) {
    try {
      formatted = JSON.stringify(data, null, 2);
    } catch {
      formatted = String(data);
    }
  }
  return (
    <TextOutputViewer
      content={formatted}
      title={title}
      defaultExpanded={defaultExpanded}
      showSensitiveNotice={showSensitiveNotice}
      emptyLabel={emptyLabel}
    />
  );
}
