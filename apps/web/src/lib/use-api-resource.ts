"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "@/lib/auth-context";

export interface UseApiResourceOptions {
  enabled?: boolean;
  /** Optional visibility-aware polling interval in milliseconds. */
  pollIntervalMs?: number;
}

export interface UseApiResourceResult<T> {
  data: T | null;
  error: unknown;
  isLoading: boolean;
  isRefreshing: boolean;
  lastUpdatedAt: string | null;
  refetch: () => Promise<T | null>;
}

/**
 * Lightweight data-fetching hook backed by `AuthProvider.authedRequest`.
 * Pauses polling while the browser tab is hidden and refreshes when visible again.
 */
export function useApiResource<T>(
  fetcher: (accessToken: string) => Promise<T>,
  deps: readonly unknown[],
  options: UseApiResourceOptions = {},
): UseApiResourceResult<T> {
  const { accessToken, isBootstrapping, authedRequest } = useAuth();
  const enabled = options.enabled ?? true;
  const pollIntervalMs = options.pollIntervalMs;

  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [isLoading, setIsLoading] = useState<boolean>(enabled);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);

  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;
  const requestSeqRef = useRef(0);
  const hasLoadedRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const execute = useCallback(
    async (isBackground: boolean): Promise<T | null> => {
      if (!enabled || isBootstrapping || !accessToken) {
        return null;
      }
      const seq = (requestSeqRef.current += 1);
      if (isBackground || hasLoadedRef.current) {
        setIsRefreshing(true);
      } else {
        setIsLoading(true);
      }

      try {
        const result = await authedRequest((token) => fetcherRef.current(token));
        if (!mountedRef.current || seq !== requestSeqRef.current) {
          return null;
        }
        hasLoadedRef.current = true;
        setData(result);
        setError(null);
        setLastUpdatedAt(new Date().toISOString());
        return result;
      } catch (err) {
        if (!mountedRef.current || seq !== requestSeqRef.current) {
          return null;
        }
        setError(err);
        return null;
      } finally {
        if (mountedRef.current && seq === requestSeqRef.current) {
          setIsLoading(false);
          setIsRefreshing(false);
        }
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [accessToken, authedRequest, enabled, isBootstrapping, ...deps],
  );

  useEffect(() => {
    if (!enabled || isBootstrapping || !accessToken) {
      if (!isBootstrapping && !accessToken) {
        setIsLoading(false);
      }
      return;
    }
    hasLoadedRef.current = false;
    void execute(false);
  }, [accessToken, enabled, execute, isBootstrapping]);

  useEffect(() => {
    if (!enabled || !pollIntervalMs || pollIntervalMs <= 0 || isBootstrapping || !accessToken) {
      return;
    }

    const tick = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        return;
      }
      void execute(true);
    };

    const timer = setInterval(tick, pollIntervalMs);
    const onVisibility = () => {
      if (typeof document !== "undefined" && document.visibilityState === "visible") {
        void execute(true);
      }
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibility);
    }

    return () => {
      clearInterval(timer);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibility);
      }
    };
  }, [accessToken, enabled, execute, isBootstrapping, pollIntervalMs]);

  const refetch = useCallback(() => execute(true), [execute]);

  return { data, error, isLoading, isRefreshing, lastUpdatedAt, refetch };
}
