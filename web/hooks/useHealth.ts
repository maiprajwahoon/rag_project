"use client";

import { useCallback, useEffect, useState } from "react";

import { checkHealth } from "@/lib/api";

export type HealthStatus = "checking" | "online" | "offline";

export function useHealth() {
  const [status, setStatus] = useState<HealthStatus>("checking");

  const refresh = useCallback(async () => {
    try {
      const res = await checkHealth();
      setStatus(res.status === "ok" ? "online" : "offline");
    } catch {
      setStatus("offline");
    }
  }, []);

  useEffect(() => {
    let active = true;
    const run = async () => {
      try {
        const res = await checkHealth();
        if (active) setStatus(res.status === "ok" ? "online" : "offline");
      } catch {
        if (active) setStatus("offline");
      }
    };
    void run();
    const timer = setInterval(() => {
      void run();
    }, 30000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);

  return { status, refresh };
}
