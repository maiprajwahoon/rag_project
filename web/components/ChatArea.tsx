"use client";

import { memo, useCallback, useEffect, useRef, useState } from "react";
import { ArrowDown, Menu } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";

import type { ThinkingPhase } from "@/hooks/useChat";
import { APP_NAME, EXAMPLE_QUESTIONS } from "@/lib/constants";
import {
  PRESS_TAP,
  REDUCED_FADE_TRANSITION,
  SPRING_GENTLE,
  SPRING_SNAPPY,
} from "@/lib/motion";
import type {
  Citation,
  Conversation,
  SearchMode,
  ThemePreference,
} from "@/lib/types";

import { ChatComposer } from "./ChatComposer";
import { MessageBubble } from "./MessageBubble";
import { PixelCatLogo } from "./PixelCatLogo";
import { ThemeToggle } from "./ThemeToggle";

interface ChatAreaProps {
  sessionId?: string | null;
  conversation: Conversation | null;
  selectedDocCount: number;
  searchMode: SearchMode;
  onChangeSearchMode: (mode: SearchMode) => void;
  isSending: boolean;
  thinkingPhase: ThinkingPhase;
  isColdStart: boolean;
  animatedMessageId: string | null;
  activeCitationLayoutId: string | null;
  themePreference: ThemePreference;
  onCycleTheme: () => void;
  onOpenMobileSidebar: () => void;
  onUploadFiles: (files: FileList | File[]) => void;
  onSendQuestion: (question: string) => void;
  onStopStreaming?: () => void;
  onRetryLast: () => void;
  onSelectCitation: (
    citation: Citation,
    index: number,
    layoutId: string,
    answerText?: string
  ) => void;
}

function ThinkingOrb({ reduced }: { reduced: boolean | null }) {
  return (
    <div className="relative flex items-center gap-1.5" aria-hidden="true">
      <span className="accent-gradient inline-block h-2.5 w-2.5 rounded-full" />
      <div className="flex items-center gap-1">
        {[0, 1, 2].map((dot) => (
          <motion.span
            key={dot}
            animate={reduced ? undefined : { opacity: [0.35, 1, 0.35] }}
            transition={{
              duration: 1.2,
              repeat: Infinity,
              delay: dot * 0.2,
              ease: "easeInOut",
            }}
            className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]"
          />
        ))}
      </div>
    </div>
  );
}

export const ChatArea = memo(function ChatArea({
  sessionId,
  conversation,
  selectedDocCount,
  searchMode,
  onChangeSearchMode,
  isSending,
  thinkingPhase,
  isColdStart,
  animatedMessageId,
  activeCitationLayoutId,
  themePreference,
  onCycleTheme,
  onOpenMobileSidebar,
  onUploadFiles,
  onSendQuestion,
  onStopStreaming,
  onRetryLast,
  onSelectCitation,
}: ChatAreaProps) {
  const reduced = useReducedMotion();
  const [isNearBottom, setIsNearBottom] = useState(true);
  const scrollContainerRef = useRef<HTMLElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const scrollToBottom = useCallback((behavior: ScrollBehavior = "smooth") => {
    const el = bottomRef.current;
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ behavior, block: "end" });
    }
  }, []);

  const handleScroll = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    setIsNearBottom(distance < 96);
  }, []);

  const handleAfterSend = useCallback(() => {
    setIsNearBottom(true);
  }, []);

  const lastMessage = conversation?.messages[conversation.messages.length - 1];
  const isActivelyStreamingTokens =
    lastMessage?.role === "assistant" && Boolean(lastMessage.isStreaming);

  useEffect(() => {
    if (isNearBottom) {
      scrollToBottom(reduced ? "auto" : "smooth");
    }
  }, [
    conversation?.messages.length,
    lastMessage?.content,
    thinkingPhase,
    isColdStart,
    isNearBottom,
    reduced,
    scrollToBottom,
  ]);

  const workspace = conversation?.workspace ?? "uploads";
  const messages = conversation?.messages ?? [];
  const examples = EXAMPLE_QUESTIONS[workspace];

  const thinkingLabel =
    thinkingPhase === "writing"
      ? "Writing answer..."
      : workspace === "uploads"
        ? searchMode === "exhaustive"
          ? "Deep scanning all pages..."
          : "Searching your documents..."
        : "Searching FastAPI docs...";

  return (
    <div className="relative flex min-w-0 flex-1 flex-col overflow-x-hidden bg-transparent">
      <header className="glass-surface sticky top-0 z-20 flex items-center justify-between gap-3 border-b px-4 py-3 sm:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <motion.button
            type="button"
            whileTap={reduced ? undefined : PRESS_TAP}
            onClick={onOpenMobileSidebar}
            aria-label="Open sidebar"
            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl transition hover:bg-[var(--bg-elevated)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] lg:hidden"
            style={{ color: "var(--text-secondary)" }}
          >
            <Menu className="h-5 w-5" aria-hidden="true" />
          </motion.button>
          <div className="min-w-0">
            <h1
              className="truncate text-sm font-semibold tracking-tight"
              style={{ color: "var(--text-primary)" }}
            >
              {conversation?.title ?? APP_NAME}
            </h1>
            <div
              className="flex items-center gap-2 text-xs"
              style={{ color: "var(--text-secondary)" }}
            >
              <span>
                {workspace === "uploads"
                  ? "My documents"
                  : "FastAPI docs (demo)"}
              </span>
              <AnimatePresence>
                {workspace === "uploads" && selectedDocCount > 0 && (
                  <motion.span
                    initial={{ opacity: 0, scale: reduced ? 1 : 0.9 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: reduced ? 1 : 0.9 }}
                    transition={reduced ? REDUCED_FADE_TRANSITION : SPRING_SNAPPY}
                    className="rounded-full px-2 py-0.5 text-[11px] font-medium text-[var(--accent)]"
                    style={{ backgroundColor: "var(--accent-soft)" }}
                  >
                    {selectedDocCount} selected
                  </motion.span>
                )}
              </AnimatePresence>
            </div>
          </div>
        </div>

        <div className="hidden sm:block">
          <ThemeToggle preference={themePreference} onCycle={onCycleTheme} />
        </div>
      </header>

      <main
        ref={scrollContainerRef}
        onScroll={handleScroll}
        className="relative flex-1 overflow-x-hidden overflow-y-auto px-4 py-6 sm:px-6"
      >
        <div className="mx-auto flex w-full min-w-0 max-w-[720px] flex-col gap-6">
          {messages.length === 0 ? (
            <motion.div
              initial={reduced ? { opacity: 0 } : { opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={reduced ? REDUCED_FADE_TRANSITION : SPRING_GENTLE}
              className="relative my-auto flex flex-col items-center py-12 text-center sm:py-16"
            >
              <div
                aria-hidden="true"
                className="pointer-events-none absolute -top-6 h-56 w-56 rounded-full opacity-40 blur-2xl"
                style={{
                  background:
                    "radial-gradient(circle, var(--accent-soft) 0%, rgba(124, 58, 237, 0.1) 50%, transparent 75%)",
                }}
              />

              <div
                className="relative mb-5 flex h-14 w-14 items-center justify-center rounded-2xl bg-[#0e0f0e] text-[#edefec]"
                style={{ boxShadow: "var(--shadow-sm)" }}
              >
                <PixelCatLogo className="h-8 w-8" />
              </div>

              <h2
                className="font-pixel relative text-xl uppercase tracking-[0.06em] sm:text-2xl"
                style={{ color: "var(--text-primary)" }}
              >
                {APP_NAME}
              </h2>
              <p
                className="relative mt-2 max-w-md text-sm leading-relaxed"
                style={{ color: "var(--text-secondary)" }}
              >
                {workspace === "uploads"
                  ? "Attach PDF, DOCX, TXT, or Markdown files and ask grounded questions with instant source citations."
                  : "Explore the FastAPI documentation demo workspace with cited, verifiable answers."}
              </p>

              <div className="relative mt-8 grid w-full gap-3 sm:grid-cols-3">
                {examples.map((question, idx) => (
                  <motion.button
                    key={question}
                    type="button"
                    disabled={isSending}
                    initial={reduced ? { opacity: 0 } : { opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    whileHover={reduced ? undefined : { y: -2 }}
                    whileTap={reduced ? undefined : PRESS_TAP}
                    transition={
                      reduced
                        ? REDUCED_FADE_TRANSITION
                        : { ...SPRING_SNAPPY, delay: 0.06 * idx }
                    }
                    onClick={() => onSendQuestion(question)}
                    className="min-h-[44px] rounded-2xl border p-4 text-left text-xs font-medium leading-relaxed transition hover:border-[var(--accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] disabled:opacity-50"
                    style={{
                      backgroundColor: "var(--bg-surface-solid)",
                      borderColor: "var(--border-hairline)",
                      color: "var(--text-primary)",
                      boxShadow: "var(--shadow-sm)",
                    }}
                  >
                    {question}
                  </motion.button>
                ))}
              </div>
            </motion.div>
          ) : (
            messages.map((msg) => (
              <MessageBubble
                key={msg.id}
                message={msg}
                sessionId={sessionId}
                animateReveal={msg.id === animatedMessageId}
                activeCitationLayoutId={activeCitationLayoutId}
                onSelectCitation={onSelectCitation}
                onRetry={onRetryLast}
                onOpenUploads={onOpenMobileSidebar}
              />
            ))
          )}

          <AnimatePresence>
            {isSending && !isActivelyStreamingTokens && (
              <motion.div
                key="thinking-indicator"
                initial={reduced ? { opacity: 0 } : { opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0 }}
                transition={reduced ? REDUCED_FADE_TRANSITION : SPRING_SNAPPY}
                className="flex justify-start"
                aria-live="polite"
              >
                <div
                  className="rounded-2xl border px-4 py-3 text-sm"
                  style={{
                    backgroundColor: "var(--bg-surface-solid)",
                    borderColor: "var(--border-hairline)",
                    color: "var(--text-secondary)",
                    boxShadow: "var(--shadow-sm)",
                  }}
                >
                  <div className="flex items-center gap-3">
                    <ThinkingOrb reduced={reduced} />
                    <AnimatePresence mode="wait" initial={false}>
                      <motion.span
                        key={thinkingLabel}
                        initial={{ opacity: 0, y: reduced ? 0 : 4 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: reduced ? 0 : -4 }}
                        transition={REDUCED_FADE_TRANSITION}
                      >
                        {thinkingLabel}
                      </motion.span>
                    </AnimatePresence>
                  </div>
                  {isColdStart && (
                    <p
                      className="mt-1.5 text-xs"
                      style={{ color: "var(--text-tertiary)" }}
                    >
                      Waking the server up, this can take up to a minute...
                    </p>
                  )}
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          <div ref={bottomRef} />
        </div>
      </main>

      <AnimatePresence>
        {!isNearBottom && messages.length > 0 && (
          <motion.div
            initial={reduced ? { opacity: 0 } : { opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reduced ? { opacity: 0 } : { opacity: 0, y: 8 }}
            transition={REDUCED_FADE_TRANSITION}
            className="pointer-events-none absolute bottom-28 left-0 right-0 z-10 flex justify-center"
          >
            <motion.button
              type="button"
              whileTap={reduced ? undefined : PRESS_TAP}
              onClick={() => {
                setIsNearBottom(true);
                scrollToBottom("smooth");
              }}
              className="glass-surface pointer-events-auto inline-flex min-h-[36px] items-center gap-1.5 rounded-full border px-3.5 text-xs font-medium transition hover:brightness-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
              style={{
                color: "var(--text-primary)",
                boxShadow: "var(--shadow-sm)",
              }}
            >
              <ArrowDown className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
              <span>Jump to latest</span>
            </motion.button>
          </motion.div>
        )}
      </AnimatePresence>

      <ChatComposer
        workspace={workspace}
        isSending={isSending}
        searchMode={searchMode}
        onChangeSearchMode={onChangeSearchMode}
        onUploadFiles={onUploadFiles}
        onSendQuestion={onSendQuestion}
        onStopStreaming={onStopStreaming}
        onAfterSend={handleAfterSend}
      />
    </div>
  );
});
