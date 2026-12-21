"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type {
  DeviceItem,
  HealthResponse,
  ReadyResponse,
} from "@atlas/shared-types";
import { useAuth } from "@/lib/auth-context";
import { isValidReadyResponse } from "@/lib/ready-guard";
import { hasPermission } from "@/lib/validation";

export type PlatformHealthState =
  | "checking"
  | "operational"
  | "degraded"
  | "offline";

export interface ShellStatusContextValue {
  health: HealthResponse | null;
  ready: ReadyResponse | null;
  healthState: PlatformHealthState;
  healthError: string | null;
  isCheckingHealth: boolean;
  lastHealthCheckAt: string | null;
  devices: DeviceItem[];
  onlineDevicesCount: number;
  pendingApprovalsCount: number | null;
  refreshHealth: () => Promise<void>;
  refreshShellCounts: () => Promise<void>;
  syncPendingApprovalsCount: (count: number) => void;
}

const DEFAULT_SHELL_STATUS: ShellStatusContextValue = {
  health: null,
  ready: null,
  healthState: "checking",
  healthError: null,
  isCheckingHealth: false,
  lastHealthCheckAt: null,
  devices: [],
  onlineDevicesCount: 0,
  pendingApprovalsCount: null,
  refreshHealth: async () => {},
  refreshShellCounts: async () => {},
  syncPendingApprovalsCount: () => {},
};

const SHELL_POLL_INTERVAL_MS = 30_000;

const ShellStatusContext =
  createContext<ShellStatusContextValue>(DEFAULT_SHELL_STATUS);

function computeHealthState(
  health: HealthResponse | null,
  ready: ReadyResponse | null,
  healthError: string | null,
  hasChecked: boolean,
): PlatformHealthState {
  if (!hasChecked) return "checking";
  if (healthError || !health || health.status !== "ok") return "offline";
  if (!ready || ready.status !== "ready") return "degraded";
  return "operational";
}

export function ShellStatusProvider({ children }: { children: ReactNode }) {
  const auth = useAuth();
  const api = auth?.api;
  const user = auth?.user;
  const profile = auth?.profile;
  const accessToken = auth?.accessToken;
  const isBootstrapping = auth?.isBootstrapping ?? false;
  const authedRequest = auth?.authedRequest;

  const permissions = profile?.permissions;
  const canReadDevices = hasPermission(permissions, "devices:manage:own");
  const canReadTasks = hasPermission(permissions, "tasks:read:own");
  const canReadApprovals = hasPermission(permissions, "approvals:read:own");

  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [ready, setReady] = useState<ReadyResponse | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);
  const [isCheckingHealth, setIsCheckingHealth] = useState(false);
  const [hasChecked, setHasChecked] = useState(false);
  const [lastHealthCheckAt, setLastHealthCheckAt] = useState<string | null>(
    null,
  );
  const [devices, setDevices] = useState<DeviceItem[]>([]);
  const [pendingApprovalsCount, setPendingApprovalsCount] = useState<
    number | null
  >(null);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refreshHealth = useCallback(async () => {
    if (
      typeof api?.health !== "function" ||
      typeof api?.ready !== "function"
    ) {
      return;
    }

    setIsCheckingHealth(true);
    try {
      const h = await api.health();
      if (!mountedRef.current) return;
      setHealth(h);

      try {
        const r = await api.ready();
        if (!mountedRef.current) return;
        if (isValidReadyResponse(r)) {
          setReady(r);
          setHealthError(null);
        } else {
          setReady(null);
          setHealthError(null);
        }
      } catch {
        if (!mountedRef.current) return;
        setReady(null);
        setHealthError(null);
      }

      if (
        user?.id &&
        accessToken &&
        !isBootstrapping &&
        canReadDevices &&
        typeof api?.listDevices === "function"
      ) {
        try {
          const list =
            typeof authedRequest === "function"
              ? await authedRequest((token) => api.listDevices(token))
              : await api.listDevices(accessToken);
          if (mountedRef.current && Array.isArray(list)) {
            setDevices(list.filter((d) => d.status !== "revoked"));
          }
        } catch {
          // Non-fatal; keep previous device snapshot.
        }
      } else if (!user?.id) {
        setDevices([]);
      }
    } catch (err) {
      if (!mountedRef.current) return;
      setHealth(null);
      setReady(null);
      setHealthError(
        err instanceof Error ? err.message : "Backend unreachable",
      );
    } finally {
      if (mountedRef.current) {
        setHasChecked(true);
        setIsCheckingHealth(false);
        setLastHealthCheckAt(new Date().toISOString());
      }
    }
  }, [
    accessToken,
    api,
    authedRequest,
    canReadDevices,
    isBootstrapping,
    user?.id,
  ]);

  const refreshShellCounts = useCallback(async () => {
    if (
      isBootstrapping ||
      !user?.id ||
      !accessToken ||
      !canReadTasks ||
      !canReadApprovals ||
      typeof api?.getDashboardSummary !== "function"
    ) {
      if (!user?.id && !isBootstrapping) {
        setPendingApprovalsCount(null);
      }
      return;
    }

    try {
      const summary =
        typeof authedRequest === "function"
          ? await authedRequest((token) => api.getDashboardSummary(token))
          : await api.getDashboardSummary(accessToken);
      if (mountedRef.current) {
        setPendingApprovalsCount(summary.approvals?.pending_total ?? 0);
      }
    } catch {
      // Non-fatal shell badge refresh.
    }
  }, [
    accessToken,
    api,
    authedRequest,
    canReadApprovals,
    canReadTasks,
    isBootstrapping,
    user?.id,
  ]);

  const syncPendingApprovalsCount = useCallback((count: number) => {
    if (Number.isFinite(count) && count >= 0) {
      setPendingApprovalsCount(Math.floor(count));
    }
  }, []);

  // Initial health check once mounted (safe when anonymous).
  useEffect(() => {
    void refreshHealth();
  }, [refreshHealth]);

  // Initial authenticated approval badge count + reset on sign-out.
  useEffect(() => {
    if (isBootstrapping) return;
    if (!user?.id || !accessToken) {
      setPendingApprovalsCount(null);
      setDevices([]);
      return;
    }
    void refreshShellCounts();
  }, [accessToken, isBootstrapping, refreshShellCounts, user?.id]);

  // Visibility-aware periodic polling (pauses when tab is hidden).
  useEffect(() => {
    if (typeof document === "undefined") return;

    const timer = setInterval(() => {
      if (document.visibilityState === "visible") {
        void refreshHealth();
        if (user?.id && accessToken && !isBootstrapping) {
          void refreshShellCounts();
        }
      }
    }, SHELL_POLL_INTERVAL_MS);

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        void refreshHealth();
        if (user?.id && accessToken && !isBootstrapping) {
          void refreshShellCounts();
        }
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [accessToken, isBootstrapping, refreshHealth, refreshShellCounts, user?.id]);

  const onlineDevicesCount = useMemo(
    () => devices.filter((d) => d.status === "online").length,
    [devices],
  );

  const healthState = useMemo(
    () => computeHealthState(health, ready, healthError, hasChecked),
    [hasChecked, health, healthError, ready],
  );

  const value = useMemo<ShellStatusContextValue>(
    () => ({
      health,
      ready,
      healthState,
      healthError,
      isCheckingHealth,
      lastHealthCheckAt,
      devices,
      onlineDevicesCount,
      pendingApprovalsCount,
      refreshHealth,
      refreshShellCounts,
      syncPendingApprovalsCount,
    }),
    [
      devices,
      health,
      healthError,
      healthState,
      isCheckingHealth,
      lastHealthCheckAt,
      onlineDevicesCount,
      pendingApprovalsCount,
      ready,
      refreshHealth,
      refreshShellCounts,
      syncPendingApprovalsCount,
    ],
  );

  return (
    <ShellStatusContext.Provider value={value}>
      {children}
    </ShellStatusContext.Provider>
  );
}

/**
 * Returns live platform health and pending-approval shell telemetry.
 * Falls back safely when rendered outside ShellStatusProvider (isolated unit tests).
 */
export function useShellStatus(): ShellStatusContextValue {
  return useContext(ShellStatusContext);
}
