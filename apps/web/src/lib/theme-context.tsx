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
import type { ThemePreference } from "@atlas/shared-types";
import { useAuth } from "@/lib/auth-context";

export type ResolvedTheme = "dark" | "light";

export interface ThemeContextValue {
  preference: ThemePreference;
  resolvedTheme: ResolvedTheme;
  isSaving: boolean;
  applyTheme: (next: ThemePreference) => void;
  setThemePreference: (next: ThemePreference) => Promise<void>;
}

const DEFAULT_THEME_VALUE: ThemeContextValue = {
  preference: "dark",
  resolvedTheme: "dark",
  isSaving: false,
  applyTheme: () => {},
  setThemePreference: async () => {},
};

const ThemeContext = createContext<ThemeContextValue>(DEFAULT_THEME_VALUE);

function resolveSystemTheme(): ResolvedTheme {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return "dark";
  }
  return window.matchMedia("(prefers-color-scheme: light)").matches
    ? "light"
    : "dark";
}

function resolveTheme(preference: ThemePreference): ResolvedTheme {
  if (preference === "system") {
    return resolveSystemTheme();
  }
  return preference === "light" ? "light" : "dark";
}

function syncDocumentTheme(resolved: ResolvedTheme): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.dataset.theme = resolved;
  root.style.colorScheme = resolved;
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const auth = useAuth();
  const api = auth?.api;
  const user = auth?.user;
  const accessToken = auth?.accessToken;
  const isBootstrapping = auth?.isBootstrapping ?? false;
  const authedRequest = auth?.authedRequest;

  // Theme preference lives strictly in React state + backend UserPreferences.
  // Never write to localStorage or sessionStorage (E2E zero-storage invariant).
  const [preference, setPreference] = useState<ThemePreference>("dark");
  const [resolvedTheme, setResolvedTheme] = useState<ResolvedTheme>("dark");
  const [isSaving, setIsSaving] = useState(false);

  const preferenceRef = useRef<ThemePreference>(preference);
  preferenceRef.current = preference;
  const loadedForUserRef = useRef<string | null>(null);

  const applyTheme = useCallback((next: ThemePreference) => {
    setPreference(next);
    const nextResolved = resolveTheme(next);
    setResolvedTheme(nextResolved);
    syncDocumentTheme(nextResolved);
  }, []);

  // Keep <html data-theme> synced and react to OS theme changes when set to "system".
  useEffect(() => {
    const nextResolved = resolveTheme(preference);
    setResolvedTheme(nextResolved);
    syncDocumentTheme(nextResolved);

    if (
      preference !== "system" ||
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    ) {
      return;
    }

    const media = window.matchMedia("(prefers-color-scheme: light)");
    const handleChange = () => {
      const updated = media.matches ? "light" : "dark";
      setResolvedTheme(updated);
      syncDocumentTheme(updated);
    };

    if (typeof media.addEventListener === "function") {
      media.addEventListener("change", handleChange);
      return () => media.removeEventListener("change", handleChange);
    }
    media.addListener(handleChange);
    return () => media.removeListener(handleChange);
  }, [preference]);

  // Hydrate user's persisted theme preference once per authenticated session.
  useEffect(() => {
    if (isBootstrapping) return;

    if (!user?.id || !accessToken) {
      if (loadedForUserRef.current !== null) {
        loadedForUserRef.current = null;
        applyTheme("dark");
      }
      return;
    }

    if (loadedForUserRef.current === user.id) return;
    if (typeof api?.getPreferences !== "function") return;

    let cancelled = false;
    loadedForUserRef.current = user.id;

    const loader =
      typeof authedRequest === "function"
        ? authedRequest((token) => api.getPreferences(token))
        : api.getPreferences(accessToken);

    void loader
      .then((prefs) => {
        if (cancelled || !prefs?.theme) return;
        applyTheme(prefs.theme);
      })
      .catch(() => {
        // Keep current Obsidian dark default on non-fatal preference read error.
        if (!cancelled) {
          loadedForUserRef.current = null;
        }
      });

    return () => {
      cancelled = true;
    };
  }, [accessToken, api, applyTheme, authedRequest, isBootstrapping, user?.id]);

  const setThemePreference = useCallback(
    async (next: ThemePreference) => {
      const previous = preferenceRef.current;
      applyTheme(next);

      if (
        !user?.id ||
        !accessToken ||
        typeof api?.updatePreferences !== "function"
      ) {
        return;
      }

      setIsSaving(true);
      try {
        const updater =
          typeof authedRequest === "function"
            ? authedRequest((token) =>
                api.updatePreferences(token, { theme: next }),
              )
            : api.updatePreferences(accessToken, { theme: next });
        const saved = await updater;
        if (saved?.theme) {
          applyTheme(saved.theme);
        }
      } catch (err) {
        applyTheme(previous);
        throw err;
      } finally {
        setIsSaving(false);
      }
    },
    [accessToken, api, applyTheme, authedRequest, user?.id],
  );

  const value = useMemo<ThemeContextValue>(
    () => ({
      preference,
      resolvedTheme,
      isSaving,
      applyTheme,
      setThemePreference,
    }),
    [applyTheme, isSaving, preference, resolvedTheme, setThemePreference],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

/**
 * Returns theme controls. Falls back safely when rendered outside ThemeProvider
 * (e.g., isolated component tests).
 */
export function useTheme(): ThemeContextValue {
  return useContext(ThemeContext);
}
