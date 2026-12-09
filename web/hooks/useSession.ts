"use client";

import { useCallback, useEffect, useState } from "react";

import { SESSION_STORAGE_KEY } from "@/lib/constants";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function generateUuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = Math.floor(Math.random() * 16);
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function readOrCreateSessionId(): string {
  try {
    const existing = window.localStorage.getItem(SESSION_STORAGE_KEY);
    if (existing && UUID_PATTERN.test(existing)) {
      return existing;
    }
    const created = generateUuid();
    window.localStorage.setItem(SESSION_STORAGE_KEY, created);
    return created;
  } catch {
    return generateUuid();
  }
}

export function useSession() {
  const [sessionId, setSessionId] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (active) {
        setSessionId(readOrCreateSessionId());
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const resetSession = useCallback((): string => {
    const fresh = generateUuid();
    try {
      window.localStorage.setItem(SESSION_STORAGE_KEY, fresh);
    } catch {
      // Ignore storage failures in restricted contexts
    }
    setSessionId(fresh);
    return fresh;
  }, []);

  return { sessionId, resetSession };
}
