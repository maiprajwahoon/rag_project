"use client";

import { RefreshCw } from "lucide-react";

import type { HealthStatus } from "@/hooks/useHealth";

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
  const dotColor =
    status === "online"
      ? "#4A9E74"
      : status === "offline"
        ? "#D97757"
        : "#A8A29A";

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
      title={`API health: ${label}`}
      className="inline-flex min-h-[36px] items-center gap-2 rounded-[8px] px-2 text-[14px] transition-colors hover:bg-[var(--bg-surface)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
      style={{ color: "var(--text-secondary)" }}
    >
      <span
        className="h-2 w-2 shrink-0 rounded-[2px]"
        style={{ backgroundColor: dotColor }}
        aria-hidden="true"
      />
      {!compact && <span>{label}</span>}
      {!compact && (
        <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
      )}
    </button>
  );
}
