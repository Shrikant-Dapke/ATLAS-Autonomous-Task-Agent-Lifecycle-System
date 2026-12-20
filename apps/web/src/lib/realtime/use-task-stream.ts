"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { TaskEventItem } from "@atlas/shared-types";
import { useAuth } from "@/lib/auth-context";
import type { StreamConnectionState } from "@/components/ui/ConnectionIndicator";
import { TaskStreamClient } from "./task-stream";

export interface UseTaskStreamOptions {
  taskId: string;
  enabled: boolean;
  initialSequence?: number;
  onEvent: (event: TaskEventItem) => void;
  onTaskActivity?: () => void;
  onTerminal?: () => void;
  debounceMs?: number;
}

export interface UseTaskStreamResult {
  connectionState: StreamConnectionState;
  connectionDetail: string | null;
  authError: string | null;
  reconnect: () => void;
}

export function useTaskStream({
  taskId,
  enabled,
  initialSequence = 0,
  onEvent,
  onTaskActivity,
  onTerminal,
  debounceMs = 300,
}: UseTaskStreamOptions): UseTaskStreamResult {
  const {
    api,
    accessToken,
    isBootstrapping,
    authedRequest,
    refreshAccessToken,
  } = useAuth();

  const [connectionState, setConnectionState] =
    useState<StreamConnectionState>("idle");
  const [connectionDetail, setConnectionDetail] = useState<string | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);

  const clientRef = useRef<TaskStreamClient | null>(null);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onEventRef = useRef(onEvent);
  const onTaskActivityRef = useRef(onTaskActivity);
  const onTerminalRef = useRef(onTerminal);
  const initialSeqRef = useRef(initialSequence);

  onEventRef.current = onEvent;
  onTaskActivityRef.current = onTaskActivity;
  onTerminalRef.current = onTerminal;
  initialSeqRef.current = initialSequence;

  useEffect(() => {
    if (clientRef.current && initialSequence > 0) {
      clientRef.current.updateCursor(initialSequence);
    }
  }, [initialSequence]);

  const hasToken = Boolean(accessToken);

  useEffect(() => {
    if (!enabled || isBootstrapping || !hasToken || !taskId) {
      if (clientRef.current) {
        clientRef.current.stop();
        clientRef.current = null;
      }
      if (debounceTimerRef.current !== null) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      setConnectionState("idle");
      setConnectionDetail(null);
      return;
    }

    setAuthError(null);

    const scheduleActivity = () => {
      if (!onTaskActivityRef.current) return;
      if (debounceTimerRef.current !== null) {
        clearTimeout(debounceTimerRef.current);
      }
      debounceTimerRef.current = setTimeout(() => {
        debounceTimerRef.current = null;
        onTaskActivityRef.current?.();
      }, debounceMs);
    };

    const client = new TaskStreamClient({
      taskId,
      initialSequence: initialSeqRef.current,
      requestTicket: (id) =>
        authedRequest((token) =>
          api.issueRealtimeTicket(token, { task_id: id }),
        ),
      fetchMissedEvents: async (id, afterSequence) => {
        const res = await authedRequest((token) =>
          api.listTaskEvents(token, id, {
            after_sequence: afterSequence,
            limit: 200,
          }),
        );
        return res.items;
      },
      onEvent: (event) => {
        onEventRef.current(event);
        scheduleActivity();
      },
      onStateChange: (state, detail) => {
        setConnectionState(state);
        setConnectionDetail(detail ?? null);
      },
      onTerminalClose: () => {
        scheduleActivity();
        onTerminalRef.current?.();
      },
      onAuthRevoked: (reason) => {
        setAuthError(reason);
      },
      refreshAuth: async () => {
        try {
          await refreshAccessToken();
          return true;
        } catch {
          return false;
        }
      },
    });

    clientRef.current = client;
    client.start();

    return () => {
      if (debounceTimerRef.current !== null) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      client.stop();
      if (clientRef.current === client) {
        clientRef.current = null;
      }
    };
  }, [
    api,
    authedRequest,
    debounceMs,
    enabled,
    hasToken,
    isBootstrapping,
    refreshAccessToken,
    taskId,
  ]);

  const reconnect = useCallback(() => {
    setAuthError(null);
    clientRef.current?.start();
  }, []);

  return {
    connectionState,
    connectionDetail,
    authError,
    reconnect,
  };
}
