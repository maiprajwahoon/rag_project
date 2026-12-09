"use client";

import { Monitor, Moon, Sun } from "lucide-react";

import type { ThemePreference } from "@/lib/types";

interface ThemeToggleProps {
  preference: ThemePreference;
  onCycle: () => void;
}

const LABELS: Record<ThemePreference, string> = {
  system: "System theme",
  light: "Light theme",
  dark: "Dark theme",
};

export function ThemeToggle({ preference, onCycle }: ThemeToggleProps) {
  const Icon =
    preference === "light" ? Sun : preference === "dark" ? Moon : Monitor;

  return (
    <button
      type="button"
      onClick={onCycle}
      aria-label={`Switch theme (current: ${LABELS[preference]})`}
      title={`Theme: ${LABELS[preference]}`}
      className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-xs font-medium text-zinc-700 transition hover:bg-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700"
    >
      <Icon className="h-3.5 w-3.5" aria-hidden="true" />
      <span className="capitalize">{preference}</span>
    </button>
  );
}
