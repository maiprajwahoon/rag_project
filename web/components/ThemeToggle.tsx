"use client";

import { Monitor, Moon, Sun } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";

import { PRESS_TAP, REDUCED_FADE_TRANSITION, SPRING_SNAPPY } from "@/lib/motion";
import type { ThemePreference } from "@/lib/types";

interface ThemeToggleProps {
  preference: ThemePreference;
  onCycle: () => void;
  compact?: boolean;
}

const LABELS: Record<ThemePreference, string> = {
  system: "System theme",
  light: "Light theme",
  dark: "Dark theme",
};

export function ThemeToggle({
  preference,
  onCycle,
  compact = false,
}: ThemeToggleProps) {
  const reduced = useReducedMotion();
  const Icon =
    preference === "light" ? Sun : preference === "dark" ? Moon : Monitor;

  return (
    <motion.button
      type="button"
      onClick={onCycle}
      whileTap={reduced ? undefined : PRESS_TAP}
      aria-label={`Switch theme (current: ${LABELS[preference]})`}
      title={`Theme: ${LABELS[preference]}`}
      className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1.5 rounded-xl border px-2.5 text-xs font-medium transition hover:brightness-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] sm:min-h-[36px] sm:min-w-[36px]"
      style={{
        backgroundColor: "var(--bg-surface-solid)",
        borderColor: "var(--border-hairline)",
        color: "var(--text-secondary)",
        boxShadow: "var(--shadow-sm)",
      }}
    >
      <AnimatePresence mode="wait" initial={false}>
        <motion.span
          key={preference}
          initial={reduced ? { opacity: 0 } : { opacity: 0, rotate: -90, scale: 0.75 }}
          animate={reduced ? { opacity: 1 } : { opacity: 1, rotate: 0, scale: 1 }}
          exit={reduced ? { opacity: 0 } : { opacity: 0, rotate: 90, scale: 0.75 }}
          transition={reduced ? REDUCED_FADE_TRANSITION : SPRING_SNAPPY}
          className="inline-flex items-center justify-center"
        >
          <Icon className="h-3.5 w-3.5" aria-hidden="true" />
        </motion.span>
      </AnimatePresence>
      {!compact && <span className="capitalize">{preference}</span>}
    </motion.button>
  );
}
