"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { ApiError, sendChat } from "@/lib/api";
import { COLD_START_NOTICE_MS, MAX_HISTORY_MESSAGES } from "@/lib/constants";
import type {
  ChatUiError,
  Conversation,
  HistoryMessage,
  SearchMode,
  StoredMessage,
  Workspace,
} from "@/lib/types";

export type ThinkingPhase = "searching" | "writing" | null;

function makeMessageId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

interface UseChatOptions {
  sessionId: string | null;
  activeConversation: Conversation | null;
  selectedDocIds: string[];
  appendMessage: (conversationId: string, message: StoredMessage) => void;
}

export function useChat({
  sessionId,
  activeConversation,
  selectedDocIds,
  appendMessage,
}: UseChatOptions) {
  const [searchMode, setSearchMode] = useState<SearchMode>("auto");
  const [isSending, setIsSending] = useState(false);
  const [thinkingPhase, setThinkingPhase] = useState<ThinkingPhase>(null);
  const [isColdStart, setIsColdStart] = useState(false);
  const [animatedMessageId, setAnimatedMessageId] = useState<string | null>(null);
  const [lastRetryQuestion, setLastRetryQuestion] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const phaseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const coldStartTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimers = useCallback(() => {
    if (phaseTimerRef.current) {
      clearTimeout(phaseTimerRef.current);
      phaseTimerRef.current = null;
    }
    if (coldStartTimerRef.current) {
      clearTimeout(coldStartTimerRef.current);
      coldStartTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      clearTimers();
      abortRef.current?.abort();
    };
  }, [clearTimers]);

  const sendQuestion = useCallback(
    async (
      rawQuestion: string,
      options?: { skipUserAppend?: boolean; workspaceOverride?: Workspace }
    ) => {
      if (!sessionId || !activeConversation || isSending) return;
      const question = rawQuestion.trim();
      if (question.length < 3) return;

      const convId = activeConversation.id;
      const workspace: Workspace =
        options?.workspaceOverride ?? activeConversation.workspace;

      const recentHistory: HistoryMessage[] = activeConversation.messages
        .filter((m) => !m.error && m.content.trim().length > 0)
        .slice(-MAX_HISTORY_MESSAGES)
        .map((m) => ({ role: m.role, content: m.content }));

      if (!options?.skipUserAppend) {
        appendMessage(convId, {
          id: makeMessageId(),
          role: "user",
          content: question,
          createdAt: new Date().toISOString(),
        });
      }

      setIsSending(true);
      setThinkingPhase("searching");
      setIsColdStart(false);
      setLastRetryQuestion(question);

      clearTimers();
      phaseTimerRef.current = setTimeout(() => {
        setThinkingPhase("writing");
      }, 1200);
      coldStartTimerRef.current = setTimeout(() => {
        setIsColdStart(true);
      }, COLD_START_NOTICE_MS);

      const controller = new AbortController();
      abortRef.current = controller;

      try {
        const response = await sendChat(
          sessionId,
          {
            question,
            workspace,
            doc_ids:
              workspace === "uploads" && selectedDocIds.length > 0
                ? selectedDocIds
                : undefined,
            history: recentHistory,
            mode: workspace === "uploads" ? searchMode : "standard",
          },
          { signal: controller.signal }
        );

        const assistantId = makeMessageId();
        setAnimatedMessageId(assistantId);
        appendMessage(convId, {
          id: assistantId,
          role: "assistant",
          content: response.answer,
          citations: response.citations,
          refused: response.refused,
          refusalReason: response.refusal_reason,
          retrievalScores: response.retrieval_scores,
          groundednessScore: response.groundedness_score,
          searchMode: response.search_mode,
          createdAt: new Date().toISOString(),
        });
        setLastRetryQuestion(null);
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
          return;
        }
        const uiError: ChatUiError =
          err instanceof ApiError
            ? err.toChatUiError()
            : {
                kind: "network",
                message: "Unable to reach the server. Please retry.",
                retryable: true,
              };

        if (uiError.kind === "network") {
          setIsColdStart(true);
        }

        appendMessage(convId, {
          id: makeMessageId(),
          role: "assistant",
          content: "",
          error: uiError,
          createdAt: new Date().toISOString(),
        });
      } finally {
        clearTimers();
        abortRef.current = null;
        setIsSending(false);
        setThinkingPhase(null);
      }
    },
    [
      sessionId,
      activeConversation,
      isSending,
      selectedDocIds,
      searchMode,
      appendMessage,
      clearTimers,
    ]
  );

  const retryLast = useCallback(() => {
    if (!lastRetryQuestion || isSending) return;
    void sendQuestion(lastRetryQuestion, { skipUserAppend: true });
  }, [lastRetryQuestion, isSending, sendQuestion]);

  return {
    searchMode,
    setSearchMode,
    isSending,
    thinkingPhase,
    isColdStart,
    animatedMessageId,
    sendQuestion,
    retryLast,
  };
}
