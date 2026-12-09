"use client";

import { useCallback, useEffect, useState } from "react";

import { THEME_STORAGE_KEY } from "@/lib/constants";
import type { ThemePreference } from "@/lib/types";

function applyThemeClass(preference: ThemePreference): void {
  if (typeof window === "undefined") return;
  const root = document.documentElement;
  const prefersDark =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: dark)").matches;
  const useDark =
    preference === "dark" || (preference === "system" && prefersDark);
  root.classList.toggle("dark", useDark);
}

export function useTheme() {
  const [preference, setPreference] = useState<ThemePreference>("system");

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (!active) return;
      try {
        const saved = window.localStorage.getItem(
          THEME_STORAGE_KEY
        ) as ThemePreference | null;
        if (saved === "light" || saved === "dark" || saved === "system") {
          setPreference(saved);
          applyThemeClass(saved);
          return;
        }
      } catch {
        // Ignore storage errors
      }
      applyThemeClass("system");
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    applyThemeClass(preference);
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const listener = () => {
      if (preference === "system") applyThemeClass("system");
    };
    media.addEventListener("change", listener);
    return () => media.removeEventListener("change", listener);
  }, [preference]);

  const cycleTheme = useCallback(() => {
    setPreference((prev) => {
      const next: ThemePreference =
        prev === "system" ? "light" : prev === "light" ? "dark" : "system";
      try {
        window.localStorage.setItem(THEME_STORAGE_KEY, next);
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  }, []);

  return { preference, cycleTheme };
}
