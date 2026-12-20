export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function formatRelativeTime(
  iso: string | null | undefined,
  nowMs: number = Date.now(),
): string {
  if (!iso) return "—";
  const ts = new Date(iso).getTime();
  if (Number.isNaN(ts)) return iso;
  const diffSec = Math.round((ts - nowMs) / 1000);
  const absSec = Math.abs(diffSec);

  if (absSec < 5) return "just now";
  const suffix = diffSec < 0 ? "ago" : "from now";

  if (absSec < 60) return `${absSec}s ${suffix}`;
  const mins = Math.floor(absSec / 60);
  if (mins < 60) return `${mins}m ${suffix}`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ${suffix}`;
  const days = Math.floor(hours / 24);
  return `${days}d ${suffix}`;
}

export function formatDurationMs(
  durationMs: number | null | undefined,
): string {
  if (durationMs === null || durationMs === undefined || !Number.isFinite(durationMs)) {
    return "—";
  }
  if (durationMs < 0) return "—";
  if (durationMs < 1000) return `${Math.round(durationMs)}ms`;
  const totalSec = durationMs / 1000;
  if (totalSec < 60) return `${totalSec.toFixed(totalSec < 10 ? 2 : 1)}s`;
  const mins = Math.floor(totalSec / 60);
  const remSec = Math.round(totalSec % 60);
  return `${mins}m ${remSec}s`;
}

export function formatDurationBetween(
  startedAt: string | null | undefined,
  finishedAt: string | null | undefined,
): string {
  if (!startedAt || !finishedAt) return "—";
  const startMs = new Date(startedAt).getTime();
  const endMs = new Date(finishedAt).getTime();
  if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs < startMs) {
    return "—";
  }
  return formatDurationMs(endMs - startMs);
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) {
    return "—";
  }
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unitIdx = 0;
  while (value >= 1024 && unitIdx < units.length - 1) {
    value /= 1024;
    unitIdx += 1;
  }
  return `${value.toFixed(value >= 100 ? 0 : 1)} ${units[unitIdx]}`;
}

export function truncateHash(
  hash: string | null | undefined,
  head = 8,
  tail = 6,
): string {
  if (!hash) return "—";
  if (hash.length <= head + tail + 3) return hash;
  return `${hash.slice(0, head)}…${hash.slice(-tail)}`;
}

export function formatCountdown(
  expiresAtIso: string | null | undefined,
  nowMs: number = Date.now(),
): {
  label: string;
  remainingMs: number;
  isExpired: boolean;
  isUrgent: boolean;
} {
  if (!expiresAtIso) {
    return {
      label: "—",
      remainingMs: 0,
      isExpired: false,
      isUrgent: false,
    };
  }
  const expiresMs = new Date(expiresAtIso).getTime();
  if (Number.isNaN(expiresMs)) {
    return {
      label: "—",
      remainingMs: 0,
      isExpired: false,
      isUrgent: false,
    };
  }
  const remainingMs = expiresMs - nowMs;
  if (remainingMs <= 0) {
    return {
      label: "0s remaining",
      remainingMs: 0,
      isExpired: true,
      isUrgent: true,
    };
  }
  const totalSec = Math.ceil(remainingMs / 1000);
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;

  let label: string;
  if (hours > 0) {
    label = `${hours}h ${mins}m ${secs}s`;
  } else if (mins > 0) {
    label = `${mins}m ${secs}s`;
  } else {
    label = `${secs}s`;
  }
  return {
    label,
    remainingMs,
    isExpired: false,
    isUrgent: remainingMs < 120_000,
  };
}

/**
 * Sanitize untrusted artifact filenames for safe browser Blob downloads.
 * Strips directory paths, control characters, quotes, and Windows reserved chars.
 */
export function sanitizeDownloadFilename(
  rawName: string | null | undefined,
  fallback = "artifact.bin",
): string {
  if (!rawName) return fallback;
  const base = rawName.split(/[\\/]/).pop() ?? "";
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, "_")
    .replace(/^\.+/, "")
    .trim();
  if (!cleaned) return fallback;
  return cleaned.slice(0, 128);
}

/**
 * Extract a filename from a Content-Disposition header (supporting filename* and filename).
 */
export function parseContentDispositionFilename(
  headerValue: string | null | undefined,
): string | null {
  if (!headerValue) return null;
  const utf8Match = headerValue.match(/filename\*\s*=\s*UTF-8''([^;]+)/i);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1].trim());
    } catch {
      return utf8Match[1].trim();
    }
  }
  const plainMatch = headerValue.match(/filename\s*=\s*"([^"]+)"|filename\s*=\s*([^;\s]+)/i);
  const raw = plainMatch?.[1] ?? plainMatch?.[2] ?? null;
  return raw ? raw.trim() : null;
}

export function isApprovalOverduePending(
  status: string,
  expiresAtIso: string | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  if (status !== "pending" || !expiresAtIso) return false;
  const expiresMs = new Date(expiresAtIso).getTime();
  if (Number.isNaN(expiresMs)) return false;
  return nowMs >= expiresMs;
}
