"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowUp, Loader2, Menu, Sparkles } from "lucide-react";

import type { ThinkingPhase } from "@/hooks/useChat";
import { APP_NAME, EXAMPLE_QUESTIONS } from "@/lib/constants";
import type {
  Citation,
  Conversation,
  ThemePreference,
} from "@/lib/types";

import { MessageBubble } from "./MessageBubble";
import { ThemeToggle } from "./ThemeToggle";

interface ChatAreaProps {
  conversation: Conversation | null;
  selectedDocCount: number;
  isSending: boolean;
  thinkingPhase: ThinkingPhase;
  isColdStart: boolean;
  animatedMessageId: string | null;
  themePreference: ThemePreference;
  onCycleTheme: () => void;
  onOpenMobileSidebar: () => void;
  onSendQuestion: (question: string) => void;
  onRetryLast: () => void;
  onSelectCitation: (citation: Citation, index: number) => void;
}

export function ChatArea({
  conversation,
  selectedDocCount,
  isSending,
  thinkingPhase,
  isColdStart,
  animatedMessageId,
  themePreference,
  onCycleTheme,
  onOpenMobileSidebar,
  onSendQuestion,
  onRetryLast,
  onSelectCitation,
}: ChatAreaProps) {
  const [input, setInput] = useState("");
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const scrollToBottom = useCallback(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, []);

  useEffect(() => {
    scrollToBottom();
  }, [conversation?.messages.length, thinkingPhase, isColdStart, scrollToBottom]);

  const handleSubmit = () => {
    const trimmed = input.trim();
    if (trimmed.length < 3 || isSending) return;
    setInput("");
    onSendQuestion(trimmed);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      handleSubmit();
    }
  };

  const workspace = conversation?.workspace ?? "uploads";
  const messages = conversation?.messages ?? [];
  const examples = EXAMPLE_QUESTIONS[workspace];

  const thinkingLabel =
    thinkingPhase === "writing"
      ? "Writing answer..."
      : workspace === "uploads"
        ? "Searching your documents..."
        : "Searching FastAPI docs...";

  return (
    <div className="flex min-w-0 flex-1 flex-col bg-white dark:bg-zinc-900">
      <header className="flex items-center justify-between gap-3 border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
        <div className="flex min-w-0 items-center gap-3">
          <button
            type="button"
            onClick={onOpenMobileSidebar}
            aria-label="Open sidebar"
            className="rounded-lg p-1.5 text-zinc-600 hover:bg-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 lg:hidden dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            <Menu className="h-5 w-5" aria-hidden="true" />
          </button>
          <div className="min-w-0">
            <h1 className="truncate text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              {conversation?.title ?? APP_NAME}
            </h1>
            <div className="flex items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400">
              <span>
                {workspace === "uploads"
                  ? "My documents"
                  : "FastAPI docs (demo)"}
              </span>
              {workspace === "uploads" && selectedDocCount > 0 && (
                <span className="rounded-full bg-blue-100 px-2 py-0.5 text-[11px] font-medium text-blue-700 dark:bg-blue-950 dark:text-blue-300">
                  {selectedDocCount} selected
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="hidden sm:block">
          <ThemeToggle preference={themePreference} onCycle={onCycleTheme} />
        </div>
      </header>

      <main className="flex-1 overflow-y-auto px-4 py-6 sm:px-6">
        <div className="mx-auto flex max-w-3xl flex-col gap-5">
          {messages.length === 0 ? (
            <div className="my-auto flex flex-col items-center py-12 text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-blue-50 text-blue-600 dark:bg-blue-950/60 dark:text-blue-400">
                <Sparkles className="h-6 w-6" aria-hidden="true" />
              </div>
              <h2 className="mt-4 text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
                {APP_NAME}
              </h2>
              <p className="mt-2 max-w-md text-sm text-zinc-500 dark:text-zinc-400">
                {workspace === "uploads"
                  ? "Upload PDF, DOCX, TXT, or Markdown files in the sidebar and ask grounded questions with clickable source citations."
                  : "Try the FastAPI documentation demo workspace with cited answers."}
              </p>

              <div className="mt-8 grid w-full gap-2.5 sm:grid-cols-3">
                {examples.map((question) => (
                  <button
                    key={question}
                    type="button"
                    disabled={isSending}
                    onClick={() => onSendQuestion(question)}
                    className="rounded-xl border border-zinc-200 bg-zinc-50/70 p-3.5 text-left text-xs font-medium leading-relaxed text-zinc-700 transition hover:border-blue-300 hover:bg-blue-50/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:opacity-50 dark:border-zinc-800 dark:bg-zinc-950/60 dark:text-zinc-200 dark:hover:border-blue-700 dark:hover:bg-blue-950/30"
                  >
                    {question}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map((msg) => (
              <MessageBubble
                key={msg.id}
                message={msg}
                animateTyping={msg.id === animatedMessageId}
                onTypingProgress={scrollToBottom}
                onSelectCitation={onSelectCitation}
                onRetry={onRetryLast}
                onOpenUploads={onOpenMobileSidebar}
              />
            ))
          )}

          {isSending && (
            <div className="flex justify-start" aria-live="polite">
              <div className="rounded-2xl border border-zinc-200 bg-zinc-50 px-4 py-3 text-sm text-zinc-600 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300">
                <div className="flex items-center gap-2.5">
                  <Loader2
                    className="h-4 w-4 animate-spin text-blue-600 dark:text-blue-400"
                    aria-hidden="true"
                  />
                  <span>{thinkingLabel}</span>
                </div>
                {isColdStart && (
                  <p className="mt-1.5 text-xs text-amber-600 dark:text-amber-400">
                    Waking the server up, this can take up to a minute.
                  </p>
                )}
              </div>
            </div>
          )}

          <div ref={bottomRef} />
        </div>
      </main>

      <footer className="border-t border-zinc-200 bg-white px-4 py-3.5 dark:border-zinc-800 dark:bg-zinc-900">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleSubmit();
          }}
          className="mx-auto flex max-w-3xl items-end gap-2 rounded-2xl border border-zinc-300 bg-zinc-50 p-2 focus-within:border-blue-500 focus-within:ring-2 focus-within:ring-blue-500/20 dark:border-zinc-700 dark:bg-zinc-950"
        >
          <textarea
            rows={1}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={
              workspace === "uploads"
                ? "Ask a question about your documents..."
                : "Ask a question about FastAPI..."
            }
            aria-label="Ask a question"
            className="max-h-36 min-h-[40px] flex-1 resize-none bg-transparent px-2.5 py-2 text-sm text-zinc-900 placeholder:text-zinc-400 focus:outline-none dark:text-zinc-100 dark:placeholder:text-zinc-500"
          />
          <button
            type="submit"
            disabled={isSending || input.trim().length < 3}
            aria-label="Send question"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-blue-600 text-white transition hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <ArrowUp className="h-4 w-4" aria-hidden="true" />
          </button>
        </form>
        <p className="mx-auto mt-1.5 max-w-3xl text-center text-[11px] text-zinc-400 dark:text-zinc-500">
          Enter to send · Shift+Enter for new line
        </p>
      </footer>
    </div>
  );
}
