export class SilentRefreshAbortedError extends Error {
  constructor(message = "Silent refresh superseded by session change.") {
    super(message);
    this.name = "SilentRefreshAbortedError";
  }
}

interface CachedEntry<T> {
  value: T;
  expiresAt: number;
  timer: ReturnType<typeof setTimeout>;
}

interface OneShotEntry<T> {
  promise: Promise<T>;
  settledAt?: number;
  timer?: ReturnType<typeof setTimeout>;
}

let refreshGeneration = 0;
let inFlightRefresh: Promise<unknown> | null = null;
let cachedRefresh: CachedEntry<unknown> | null = null;

const MAX_ONE_SHOT_ENTRIES = 32;
const oneShotActions = new Map<string, OneShotEntry<unknown>>();

export function getSilentRefreshGeneration(): number {
  return refreshGeneration;
}

export function resetSilentRefreshCache(): void {
  refreshGeneration += 1;
  inFlightRefresh = null;
  if (cachedRefresh) {
    clearTimeout(cachedRefresh.timer);
    cachedRefresh = null;
  }
}

/**
 * Coalesce duplicate StrictMode mount silent-refresh calls within a short window while
 * never retaining settled promises indefinitely (expired entries auto-evict cleanly).
 */
export function dedupeSilentRefresh<T>(fn: () => Promise<T>, ttlMs = 1500): Promise<T> {
  const now = Date.now();
  if (cachedRefresh && now < cachedRefresh.expiresAt) {
    return Promise.resolve(cachedRefresh.value as T);
  }
  if (cachedRefresh) {
    clearTimeout(cachedRefresh.timer);
    cachedRefresh = null;
  }
  if (inFlightRefresh) {
    return inFlightRefresh as Promise<T>;
  }

  const callGeneration = refreshGeneration;
  const promise = fn()
    .then((result) => {
      if (inFlightRefresh === promise) {
        inFlightRefresh = null;
      }
      if (callGeneration !== refreshGeneration) {
        throw new SilentRefreshAbortedError();
      }
      if (ttlMs > 0) {
        const timer = setTimeout(() => {
          if (cachedRefresh && cachedRefresh.value === result) {
            cachedRefresh = null;
          }
        }, ttlMs);
        cachedRefresh = {
          value: result,
          expiresAt: Date.now() + ttlMs,
          timer,
        };
      }
      return result;
    })
    .catch((err) => {
      if (inFlightRefresh === promise) {
        inFlightRefresh = null;
      }
      throw err;
    });

  inFlightRefresh = promise;
  return promise;
}

/**
 * Coalesce concurrent one-shot endpoint invocations (OAuth callback, email verification)
 * caused by React StrictMode double-mounts. Rejections clear immediately to allow retry;
 * resolved entries auto-evict after `ttlMs`.
 */
export function dedupeOneShotAction<T>(
  key: string,
  fn: () => Promise<T>,
  ttlMs = 5000,
): Promise<T> {
  const existing = oneShotActions.get(key);
  if (existing) {
    return existing.promise as Promise<T>;
  }

  if (oneShotActions.size >= MAX_ONE_SHOT_ENTRIES) {
    const oldestKey = oneShotActions.keys().next().value;
    if (oldestKey !== undefined) {
      const evicted = oneShotActions.get(oldestKey);
      if (evicted?.timer) clearTimeout(evicted.timer);
      oneShotActions.delete(oldestKey);
    }
  }

  const entry: OneShotEntry<T> = {
    promise: Promise.resolve(undefined as T),
  };

  const promise = fn()
    .then((result) => {
      const current = oneShotActions.get(key);
      if (current === entry) {
        current.settledAt = Date.now();
        current.timer = setTimeout(() => {
          const latest = oneShotActions.get(key);
          if (latest === entry) {
            oneShotActions.delete(key);
          }
        }, ttlMs);
      }
      return result;
    })
    .catch((err) => {
      const current = oneShotActions.get(key);
      if (current === entry) {
        if (current.timer) clearTimeout(current.timer);
        oneShotActions.delete(key);
      }
      throw err;
    });

  entry.promise = promise;
  oneShotActions.set(key, entry);
  return promise;
}

export function resetOneShotActions(): void {
  for (const entry of oneShotActions.values()) {
    if (entry.timer) clearTimeout(entry.timer);
  }
  oneShotActions.clear();
}
