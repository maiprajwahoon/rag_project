"use client";

import { RefreshCw } from "lucide-react";

import type { HealthStatus } from "@/hooks/useHealth";

interface HealthBadgeProps {
  status: HealthStatus;
  onRefresh: () => void;
}

export function HealthBadge({ status, onRefresh }: HealthBadgeProps) {
  const dotClass =
    status === "online"
      ? "bg-emerald-500"
      : status === "offline"
        ? "bg-rose-500"
        : "bg-amber-400 animate-pulse";

  const label =
    status === "online"
      ? "API online"
      : status === "offline"
        ? "API offline"
        : "Checking API...";

  return (
    <button
      type="button"
      onClick={onRefresh}
      aria-label={`API health status: ${label}. Click to refresh.`}
      title="Check API /health"
      className="inline-flex items-center gap-2 rounded-lg px-2 py-1 text-xs text-zinc-600 transition hover:bg-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:text-zinc-400 dark:hover:bg-zinc-800"
    >
      <span className={`h-2 w-2 rounded-full ${dotClass}`} aria-hidden="true" />
      <span>{label}</span>
      <RefreshCw className="h-3 w-3 opacity-60" aria-hidden="true" />
    </button>
  );
}
