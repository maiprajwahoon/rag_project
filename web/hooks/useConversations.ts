"use client";

import { useCallback, useEffect, useState } from "react";

import { CONVERSATIONS_STORAGE_KEY } from "@/lib/constants";
import type { Conversation, StoredMessage, Workspace } from "@/lib/types";

function makeId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function createEmptyConversation(workspace: Workspace = "uploads"): Conversation {
  const now = new Date().toISOString();
  return {
    id: makeId(),
    title: "New chat",
    workspace,
    messages: [],
    createdAt: now,
    updatedAt: now,
  };
}

function loadConversations(): Conversation[] {
  try {
    const raw = window.localStorage.getItem(CONVERSATIONS_STORAGE_KEY);
    if (!raw) return [createEmptyConversation("uploads")];
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed) && parsed.length > 0) {
      return (parsed as Conversation[]).map((c) => ({
        ...c,
        workspace: "uploads" as const,
      }));
    }
  } catch {
    // Fall back to fresh conversation
  }
  return [createEmptyConversation("uploads")];
}

function persistConversations(conversations: Conversation[]): void {
  try {
    window.localStorage.setItem(
      CONVERSATIONS_STORAGE_KEY,
      JSON.stringify(conversations)
    );
  } catch {
    // Ignore storage quota / private mode issues
  }
}

function summarizeTitle(question: string): string {
  const clean = question.replace(/\s+/g, " ").trim();
  if (clean.length <= 44) return clean || "New chat";
  return `${clean.slice(0, 41)}...`;
}

export function useConversations() {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (!active) return;
      const loaded = loadConversations();
      setConversations(loaded);
      setActiveId(loaded[0]?.id ?? null);
      setHydrated(true);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    const timer = setTimeout(() => {
      persistConversations(conversations);
    }, 300);
    return () => clearTimeout(timer);
  }, [conversations, hydrated]);

  const activeConversation =
    conversations.find((c) => c.id === activeId) ?? conversations[0] ?? null;

  const createConversation = useCallback(
    (workspace?: Workspace) => {
      const targetWorkspace = workspace ?? activeConversation?.workspace ?? "uploads";
      const next = createEmptyConversation(targetWorkspace);
      setConversations((prev) => [next, ...prev]);
      setActiveId(next.id);
      return next;
    },
    [activeConversation?.workspace]
  );

  const selectConversation = useCallback((id: string) => {
    setActiveId(id);
  }, []);

  const renameConversation = useCallback((id: string, title: string) => {
    const trimmed = title.trim();
    if (!trimmed) return;
    setConversations((prev) =>
      prev.map((c) =>
        c.id === id
          ? { ...c, title: trimmed, updatedAt: new Date().toISOString() }
          : c
      )
    );
  }, []);

  const deleteConversation = useCallback(
    (id: string) => {
      setConversations((prev) => {
        const remaining = prev.filter((c) => c.id !== id);
        if (remaining.length === 0) {
          const fallback = createEmptyConversation(
            activeConversation?.workspace ?? "uploads"
          );
          setActiveId(fallback.id);
          return [fallback];
        }
        if (activeId === id) {
          setActiveId(remaining[0].id);
        }
        return remaining;
      });
    },
    [activeId, activeConversation?.workspace]
  );

  const setConversationWorkspace = useCallback(
    (id: string, workspace: Workspace) => {
      setConversations((prev) =>
        prev.map((c) =>
          c.id === id
            ? { ...c, workspace, updatedAt: new Date().toISOString() }
            : c
        )
      );
    },
    []
  );

  const appendMessage = useCallback(
    (conversationId: string, message: StoredMessage) => {
      setConversations((prev) =>
        prev.map((c) => {
          if (c.id !== conversationId) return c;
          const isFirstUserMessage =
            message.role === "user" &&
            !c.messages.some((m) => m.role === "user") &&
            c.title === "New chat";
          return {
            ...c,
            title: isFirstUserMessage ? summarizeTitle(message.content) : c.title,
            messages: [...c.messages, message],
            updatedAt: new Date().toISOString(),
          };
        })
      );
    },
    []
  );

  const updateMessage = useCallback(
    (
      conversationId: string,
      messageId: string,
      updater: (prev: StoredMessage) => StoredMessage
    ) => {
      setConversations((prev) =>
        prev.map((c) => {
          if (c.id !== conversationId) return c;
          return {
            ...c,
            messages: c.messages.map((m) => (m.id === messageId ? updater(m) : m)),
            updatedAt: new Date().toISOString(),
          };
        })
      );
    },
    []
  );

  const clearAllConversations = useCallback(() => {
    const fresh = createEmptyConversation("uploads");
    setConversations([fresh]);
    setActiveId(fresh.id);
  }, []);

  return {
    conversations,
    activeConversation,
    hydrated,
    createConversation,
    selectConversation,
    renameConversation,
    deleteConversation,
    setConversationWorkspace,
    appendMessage,
    updateMessage,
    clearAllConversations,
  };
}
