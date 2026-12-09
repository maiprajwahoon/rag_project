"use client";

import { RefreshCw } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";

import type { HealthStatus } from "@/hooks/useHealth";
import { PRESS_TAP } from "@/lib/motion";

interface HealthBadgeProps {
  status: HealthStatus;
  onRefresh: () => void;
  compact?: boolean;
}

export function HealthBadge({
  status,
  onRefresh,
  compact = false,
}: HealthBadgeProps) {
  const reduced = useReducedMotion();
  const dotClass =
    status === "online"
      ? "bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.5)]"
      : status === "offline"
        ? "bg-rose-500 shadow-[0_0_8px_rgba(244,63,94,0.5)]"
        : "bg-amber-400";

  const label =
    status === "online"
      ? "API online"
      : status === "offline"
        ? "API offline"
        : "Checking API...";

  return (
    <motion.button
      type="button"
      onClick={onRefresh}
      whileTap={reduced ? undefined : PRESS_TAP}
      aria-label={`API health status: ${label}. Click to refresh.`}
      title={`API health: ${label}`}
      className="inline-flex min-h-[44px] items-center gap-2 rounded-xl px-2.5 text-xs transition hover:bg-[var(--bg-elevated)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] sm:min-h-[36px]"
      style={{ color: "var(--text-secondary)" }}
    >
      <span className={`h-2 w-2 shrink-0 rounded-full ${dotClass}`} aria-hidden="true" />
      {!compact &&
        (status === "checking" ? (
          <span
            aria-label={label}
            className="skeleton-shimmer inline-block h-3 w-16 rounded-full"
          />
        ) : (
          <span>{label}</span>
        ))}
      {!compact && <RefreshCw className="h-3 w-3 opacity-55" aria-hidden="true" />}
    </motion.button>
  );
}
