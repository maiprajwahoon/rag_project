"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { ApiError, mapHttpError, sendChat, streamChat } from "@/lib/api";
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
  updateMessage: (
    conversationId: string,
    messageId: string,
    updater: (prev: StoredMessage) => StoredMessage
  ) => void;
}

function formatHistoryContent(message: StoredMessage): string {
  if (message.role !== "assistant" || !message.citations?.length) {
    return message.content;
  }
  const indexById = new Map<string, number>();
  message.citations.forEach((cit, idx) => {
    indexById.set(cit.chunk_id, idx + 1);
  });
  const normalized = message.content.replace(/\[([^\[\]]+)\]/g, (full, inner: string) => {
    const nums = inner
      .split(",")
      .map((part) => indexById.get(part.trim()))
      .filter((num): num is number => num !== undefined);
    return nums.length > 0 ? `[${Array.from(new Set(nums)).join(", ")}]` : full;
  });
  const sourceLines = message.citations.slice(0, 5).map((cit, idx) => {
    const snippet = cit.text.replace(/\s+/g, " ").trim().slice(0, 140);
    return `[${idx + 1}] ${cit.source_path} (${cit.heading_path}): "${snippet}"`;
  });
  return `${normalized}\n[Cited sources: ${sourceLines.join(" | ")}]`;
}

export function useChat({
  sessionId,
  activeConversation,
  selectedDocIds,
  appendMessage,
  updateMessage,
}: UseChatOptions) {
  const [searchMode, setSearchMode] = useState<SearchMode>("auto");
  const [isSending, setIsSending] = useState(false);
  const [thinkingPhase, setThinkingPhase] = useState<ThinkingPhase>(null);
  const [isColdStart, setIsColdStart] = useState(false);
  const [animatedMessageId, setAnimatedMessageId] = useState<string | null>(null);
  const [lastRetryQuestion, setLastRetryQuestion] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const activeStreamMsgRef = useRef<{ convId: string; msgId: string } | null>(null);
  const phaseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const coldStartTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tokenBufRef = useRef<string>("");
  const tokenRafRef = useRef<number | null>(null);

  const flushBufferedTokens = useCallback(
    (convId: string, msgId: string) => {
      if (tokenRafRef.current !== null && typeof window !== "undefined") {
        window.cancelAnimationFrame(tokenRafRef.current);
        tokenRafRef.current = null;
      }
      const chunk = tokenBufRef.current;
      if (!chunk) return;
      tokenBufRef.current = "";
      updateMessage(convId, msgId, (m) => ({
        ...m,
        content: m.content + chunk,
        streamStatus: undefined,
      }));
    },
    [updateMessage]
  );

  const clearTimers = useCallback(() => {
    if (phaseTimerRef.current) {
      clearTimeout(phaseTimerRef.current);
      phaseTimerRef.current = null;
    }
    if (coldStartTimerRef.current) {
      clearTimeout(coldStartTimerRef.current);
      coldStartTimerRef.current = null;
    }
    if (tokenRafRef.current !== null && typeof window !== "undefined") {
      window.cancelAnimationFrame(tokenRafRef.current);
      tokenRafRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      clearTimers();
      abortRef.current?.abort();
    };
  }, [clearTimers]);

  const stopStreaming = useCallback(() => {
    abortRef.current?.abort();
    const active = activeStreamMsgRef.current;
    if (active) {
      flushBufferedTokens(active.convId, active.msgId);
      updateMessage(active.convId, active.msgId, (m) => ({
        ...m,
        isStreaming: false,
        isVerifying: false,
        aborted: true,
        streamStatus: undefined,
      }));
    }
  }, [flushBufferedTokens, updateMessage]);

  const sendQuestion = useCallback(
    async (
      rawQuestion: string,
      options?: { skipUserAppend?: boolean; workspaceOverride?: Workspace }
    ) => {
      if (!sessionId || !activeConversation || isSending) return;
      const question = rawQuestion.trim();
      if (question.length < 1) return;

      const convId = activeConversation.id;
      const workspace: Workspace =
        options?.workspaceOverride ?? activeConversation.workspace;

      const recentHistory: HistoryMessage[] = activeConversation.messages
        .filter((m) => !m.error && m.content.trim().length > 0)
        .slice(-MAX_HISTORY_MESSAGES)
        .map((m) => ({ role: m.role, content: formatHistoryContent(m) }));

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

      const payload = {
        question,
        workspace,
        doc_ids:
          workspace === "uploads" && selectedDocIds.length > 0
            ? selectedDocIds
            : undefined,
        history: recentHistory,
        mode: workspace === "uploads" ? searchMode : ("standard" as const),
        allow_general: workspace === "uploads",
      };

      // Exhaustive Deep scan uses multi-batch map-reduce; standard/auto streams over SSE.
      const useExhaustive = workspace === "uploads" && searchMode === "exhaustive";
      if (useExhaustive) {
        try {
          const response = await sendChat(sessionId, payload, {
            signal: controller.signal,
          });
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
          if (uiError.kind === "network") setIsColdStart(true);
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
        return;
      }

      const assistantId = makeMessageId();
      activeStreamMsgRef.current = { convId, msgId: assistantId };
      // No artificial typing animation for streamed answers
      setAnimatedMessageId(null);
      appendMessage(convId, {
        id: assistantId,
        role: "assistant",
        content: "",
        isStreaming: true,
        streamStatus: "Searching your documents...",
        createdAt: new Date().toISOString(),
      });

      try {
        await streamChat(sessionId, payload, {
          signal: controller.signal,
          onEvent: (ev) => {
            if (ev.type === "status") {
              if (ev.stage === "generating") setThinkingPhase("writing");
              updateMessage(convId, assistantId, (m) => ({
                ...m,
                isVerifying: ev.stage === "verifying" ? true : m.isVerifying,
                streamStatus: ev.message,
              }));
            } else if (ev.type === "token") {
              if (coldStartTimerRef.current) {
                clearTimeout(coldStartTimerRef.current);
                coldStartTimerRef.current = null;
              }
              setIsColdStart(false);
              setThinkingPhase(null);
              tokenBufRef.current += ev.text;
              if (tokenRafRef.current === null && typeof window !== "undefined") {
                tokenRafRef.current = window.requestAnimationFrame(() => {
                  tokenRafRef.current = null;
                  flushBufferedTokens(convId, assistantId);
                });
              } else if (typeof window === "undefined") {
                flushBufferedTokens(convId, assistantId);
              }
            } else if (ev.type === "citations") {
              flushBufferedTokens(convId, assistantId);
              updateMessage(convId, assistantId, (m) => ({
                ...m,
                citations: ev.citations,
                isVerifying: ev.citations.length > 0,
              }));
            } else if (ev.type === "replace") {
              tokenBufRef.current = "";
              if (tokenRafRef.current !== null && typeof window !== "undefined") {
                window.cancelAnimationFrame(tokenRafRef.current);
                tokenRafRef.current = null;
              }
              updateMessage(convId, assistantId, (m) => ({
                ...m,
                content: ev.answer,
                refused: ev.refused,
                refusalReason: ev.refusal_reason,
                citations: ev.citations,
                isVerifying: !ev.refused && ev.citations.length > 0,
                streamStatus: undefined,
              }));
            } else if (ev.type === "verify") {
              flushBufferedTokens(convId, assistantId);
              updateMessage(convId, assistantId, (m) => ({
                ...m,
                isVerifying: false,
                groundednessScore: ev.groundedness_score,
                claims: ev.claims,
              }));
            } else if (ev.type === "done") {
              flushBufferedTokens(convId, assistantId);
              updateMessage(convId, assistantId, (m) => ({
                ...m,
                isStreaming: false,
                isVerifying: false,
                streamStatus: undefined,
                refused: ev.refused,
                refusalReason: ev.refusal_reason,
                retrievalScores: ev.retrieval_scores,
                searchMode: ev.search_mode,
              }));
              setLastRetryQuestion(null);
            } else if (ev.type === "error") {
              flushBufferedTokens(convId, assistantId);
              const apiErr = mapHttpError(ev.status, ev.detail);
              updateMessage(convId, assistantId, (m) => ({
                ...m,
                isStreaming: false,
                isVerifying: false,
                streamStatus: undefined,
                error: apiErr.toChatUiError(),
              }));
            }
          },
        });
        updateMessage(convId, assistantId, (m) =>
          m.isStreaming || m.isVerifying
            ? { ...m, isStreaming: false, isVerifying: false, streamStatus: undefined }
            : m
        );
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
          updateMessage(convId, assistantId, (m) => ({
            ...m,
            isStreaming: false,
            isVerifying: false,
            aborted: true,
            streamStatus: undefined,
          }));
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
        updateMessage(convId, assistantId, (m) => ({
          ...m,
          isStreaming: false,
          streamStatus: undefined,
          error: uiError,
        }));
      } finally {
        clearTimers();
        abortRef.current = null;
        activeStreamMsgRef.current = null;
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
      updateMessage,
      clearTimers,
      flushBufferedTokens,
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
    stopStreaming,
    retryLast,
  };
}
