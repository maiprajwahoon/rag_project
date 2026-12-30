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
    status === "online" ? "var(--text-primary)" : "var(--text-secondary)";

  const label =
    status === "online"
      ? "Connected"
      : status === "offline"
        ? "Server offline"
        : "Connecting...";

  return (
    <button
      type="button"
      onClick={onRefresh}
      aria-label={`API health status: ${label}. Click to refresh.`}
      title={`API status: ${label}`}
      className="inline-flex min-h-[32px] items-center gap-2 rounded-[10px] px-2 text-[13px] transition-colors hover:bg-[var(--bg-surface)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--text-primary)]"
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
