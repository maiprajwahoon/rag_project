"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ArrowDown, ArrowUp, Loader2, Menu, Mic, MicOff, Paperclip, Square } from "lucide-react";
import {
  AnimatePresence,
  motion,
  useReducedMotion,
} from "motion/react";

import type { ThinkingPhase } from "@/hooks/useChat";
import {
  ACCEPTED_MIME_STRING,
  APP_NAME,
  EXAMPLE_QUESTIONS,
} from "@/lib/constants";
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

import { MessageBubble } from "./MessageBubble";
import { PixelCatLogo } from "./PixelCatLogo";
import { ThemeToggle } from "./ThemeToggle";

interface SpeechRecognitionEventLike {
  results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal?: boolean }>;
}

interface SpeechRecognitionInstance {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionInstance;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

const subscribeNoop = () => () => {};
const getSpeechSupportedClient = () => Boolean(getSpeechRecognitionCtor());
const getSpeechSupportedServer = () => false;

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
      <motion.span
        animate={
          reduced
            ? undefined
            : { scale: [1, 1.18, 1], opacity: [0.8, 1, 0.8] }
        }
        transition={{ duration: 1.8, repeat: Infinity, ease: "easeInOut" }}
        className="accent-gradient inline-block h-3 w-3 rounded-full shadow-[0_0_12px_var(--accent-soft)]"
      />
      <div className="flex items-center gap-1">
        {[0, 1, 2].map((dot) => (
          <motion.span
            key={dot}
            animate={
              reduced
                ? undefined
                : { opacity: [0.3, 1, 0.3], y: [0, -2, 0] }
            }
            transition={{
              duration: 1.1,
              repeat: Infinity,
              delay: dot * 0.18,
              ease: "easeInOut",
            }}
            className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]"
          />
        ))}
      </div>
    </div>
  );
}

export function ChatArea({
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
  const [input, setInput] = useState("");
  const [isNearBottom, setIsNearBottom] = useState(true);
  const [isListening, setIsListening] = useState(false);
  const speechSupported = useSyncExternalStore(
    subscribeNoop,
    getSpeechSupportedClient,
    getSpeechSupportedServer
  );
  const [micError, setMicError] = useState<string | null>(null);
  const scrollContainerRef = useRef<HTMLElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const attachInputRef = useRef<HTMLInputElement | null>(null);
  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const inputBeforeSpeechRef = useRef("");

  useEffect(() => {
    return () => {
      recognitionRef.current?.stop();
    };
  }, []);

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

  const adjustTextareaHeight = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, []);

  const handleSubmit = () => {
    const trimmed = input.trim();
    if (trimmed.length < 1 || isSending) return;
    setInput("");
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
    }
    setIsNearBottom(true);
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
  const trimmedLength = input.trim().length;
  const isReadyToSend = !isSending && trimmedLength >= 1;

  const thinkingLabel =
    thinkingPhase === "writing"
      ? "Writing answer..."
      : workspace === "uploads"
        ? searchMode === "exhaustive"
          ? "Deep scanning all pages..."
          : "Searching your documents..."
        : "Searching FastAPI docs...";

  const toggleMic = () => {
    if (isListening && recognitionRef.current) {
      recognitionRef.current.stop();
      setIsListening(false);
      return;
    }
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      setMicError("Voice dictation is not supported in this browser.");
      return;
    }
    setMicError(null);
    inputBeforeSpeechRef.current = input.trim();
    try {
      const recognition = new Ctor();
      recognition.continuous = false;
      recognition.interimResults = true;
      recognition.lang = "en-US";
      recognition.onresult = (event: SpeechRecognitionEventLike) => {
        const parts: string[] = [];
        for (let i = 0; i < event.results.length; i++) {
          const item = event.results[i];
          if (item && item[0]?.transcript) {
            parts.push(item[0].transcript);
          }
        }
        const spoken = parts.join(" ").trim();
        const base = inputBeforeSpeechRef.current;
        setInput(base ? `${base} ${spoken}` : spoken);
        adjustTextareaHeight();
      };
      recognition.onerror = () => {
        setIsListening(false);
        setMicError("Microphone capture stopped. You can type or retry.");
      };
      recognition.onend = () => {
        setIsListening(false);
      };
      recognitionRef.current = recognition;
      setIsListening(true);
      recognition.start();
    } catch {
      setIsListening(false);
      setMicError("Unable to start microphone input.");
    }
  };

  return (
    <div className="relative flex min-w-0 flex-1 flex-col bg-transparent">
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

      <motion.main
        ref={scrollContainerRef}
        layoutScroll
        onScroll={handleScroll}
        className="relative flex-1 overflow-y-auto px-4 py-6 sm:px-6"
      >
        <div className="mx-auto flex max-w-[720px] flex-col gap-6">
          {messages.length === 0 ? (
            <motion.div
              initial={reduced ? { opacity: 0 } : { opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={reduced ? REDUCED_FADE_TRANSITION : SPRING_GENTLE}
              className="relative my-auto flex flex-col items-center py-12 text-center sm:py-16"
            >
              <div
                aria-hidden="true"
                className="pointer-events-none absolute top-4 h-44 w-72 rounded-full opacity-40 blur-3xl"
                style={{
                  background:
                    "radial-gradient(circle, var(--accent) 0%, var(--accent-secondary) 60%, transparent 100%)",
                }}
              />

              <div
                className="relative flex h-14 w-14 items-center justify-center rounded-2xl border"
                style={{
                  backgroundColor: "var(--bg-video-paper)",
                  borderColor: "var(--border-hairline)",
                  color: "var(--text-primary)",
                  boxShadow: "var(--shadow-md)",
                }}
              >
                <PixelCatLogo className="h-7 w-7" />
              </div>

              <h2
                className="font-pixel relative mt-5 text-3xl uppercase tracking-[0.04em]"
                style={{ color: "var(--text-primary)" }}
              >
                {APP_NAME}
              </h2>
              <p
                className="relative mt-2.5 max-w-md font-mono text-xs leading-relaxed sm:text-sm"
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
            <AnimatePresence initial={false}>
              {messages.map((msg) => (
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
              ))}
            </AnimatePresence>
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
                  <AnimatePresence>
                    {isColdStart && (
                      <motion.p
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        transition={REDUCED_FADE_TRANSITION}
                        className="mt-2 text-xs text-amber-600 dark:text-amber-400"
                      >
                        Waking the server up, this can take up to a minute.
                      </motion.p>
                    )}
                  </AnimatePresence>
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          <div ref={bottomRef} />
        </div>
      </motion.main>

      <AnimatePresence>
        {!isNearBottom && messages.length > 0 && (
          <motion.div
            initial={reduced ? { opacity: 0 } : { opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reduced ? { opacity: 0 } : { opacity: 0, y: 10 }}
            transition={reduced ? REDUCED_FADE_TRANSITION : SPRING_SNAPPY}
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
                boxShadow: "var(--shadow-md)",
              }}
            >
              <ArrowDown className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
              <span>Jump to latest</span>
            </motion.button>
          </motion.div>
        )}
      </AnimatePresence>

      <footer className="safe-pb px-4 pt-2 sm:px-6">
        <div className="mx-auto max-w-[720px]">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleSubmit();
            }}
            className="glass-surface flex items-end gap-2 rounded-3xl border p-2 transition focus-within:border-[var(--accent)] focus-within:ring-2 focus-within:ring-[var(--accent-soft)]"
            style={{ boxShadow: "var(--shadow-md)" }}
          >
            <input
              ref={attachInputRef}
              type="file"
              multiple
              accept={ACCEPTED_MIME_STRING}
              aria-label="Attach document"
              className="sr-only"
              onChange={(e) => {
                if (e.target.files && e.target.files.length > 0) {
                  onUploadFiles(e.target.files);
                  e.target.value = "";
                }
              }}
            />

            <motion.button
              type="button"
              whileTap={reduced ? undefined : PRESS_TAP}
              onClick={() => attachInputRef.current?.click()}
              aria-label="Attach document"
              title="Attach PDF, DOCX, TXT, or MD"
              className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-2xl transition hover:bg-[var(--bg-elevated)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] sm:min-h-[40px] sm:min-w-[40px]"
              style={{ color: "var(--text-secondary)" }}
            >
              <Paperclip className="h-4 w-4" aria-hidden="true" />
            </motion.button>

            <motion.button
              type="button"
              disabled={!speechSupported || isSending}
              whileTap={reduced || !speechSupported ? undefined : PRESS_TAP}
              onClick={toggleMic}
              aria-label={isListening ? "Stop voice input" : "Start voice input"}
              aria-pressed={isListening}
              title={
                speechSupported
                  ? isListening
                    ? "Listening... click to stop"
                    : "Dictate question (editable before sending)"
                  : "Voice input unavailable in this browser"
              }
              className={`inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-2xl transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] sm:min-h-[40px] sm:min-w-[40px] ${
                isListening
                  ? "bg-rose-500/15 text-rose-500 ring-1 ring-rose-500/40"
                  : speechSupported
                    ? "hover:bg-[var(--bg-elevated)]"
                    : "cursor-not-allowed opacity-40"
              }`}
              style={!isListening ? { color: "var(--text-secondary)" } : undefined}
            >
              {isListening ? (
                <MicOff className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Mic className="h-4 w-4" aria-hidden="true" />
              )}
            </motion.button>

            <textarea
              ref={textareaRef}
              rows={1}
              value={input}
              onChange={(e) => {
                setInput(e.target.value);
                adjustTextareaHeight();
              }}
              onKeyDown={handleKeyDown}
              placeholder={
                workspace === "uploads"
                  ? "Ask a question about your documents..."
                  : "Ask a question about FastAPI..."
              }
              aria-label="Ask a question"
              className="max-h-40 min-h-[40px] flex-1 resize-none bg-transparent py-2 text-[15px] leading-6 placeholder:text-[var(--text-tertiary)] focus:outline-none"
              style={{ color: "var(--text-primary)" }}
            />

            <motion.button
              type={isSending && onStopStreaming ? "button" : "submit"}
              disabled={isSending ? !onStopStreaming : !isReadyToSend}
              onClick={isSending && onStopStreaming ? onStopStreaming : undefined}
              whileTap={
                reduced || (!isReadyToSend && !(isSending && onStopStreaming))
                  ? undefined
                  : PRESS_TAP
              }
              aria-label={isSending && onStopStreaming ? "Stop generating" : "Send question"}
              title={isSending && onStopStreaming ? "Stop generating" : "Send question"}
              className={`inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-2xl transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] sm:min-h-[40px] sm:min-w-[40px] ${isSending && onStopStreaming
                ? "bg-rose-500 text-white hover:bg-rose-600"
                : isReadyToSend || isSending
                  ? "accent-gradient text-white hover:brightness-105"
                  : "cursor-not-allowed opacity-45"
                }`}
              style={
                !isReadyToSend && !isSending
                  ? {
                    backgroundColor: "var(--bg-elevated)",
                    color: "var(--text-tertiary)",
                  }
                  : { boxShadow: "var(--shadow-sm)" }
              }
            >
              <AnimatePresence mode="wait" initial={false}>
                {isSending && onStopStreaming ? (
                  <motion.span
                    key="stop"
                    initial={{ opacity: 0, scale: reduced ? 1 : 0.7 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: reduced ? 1 : 0.7 }}
                    transition={reduced ? REDUCED_FADE_TRANSITION : SPRING_SNAPPY}
                    className="inline-flex"
                  >
                    <Square className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                  </motion.span>
                ) : isSending ? (
                  <motion.span
                    key="loading"
                    initial={{ opacity: 0, scale: reduced ? 1 : 0.7 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: reduced ? 1 : 0.7 }}
                    transition={reduced ? REDUCED_FADE_TRANSITION : SPRING_SNAPPY}
                    className="inline-flex"
                  >
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  </motion.span>
                ) : (
                  <motion.span
                    key="send"
                    initial={{ opacity: 0, scale: reduced ? 1 : 0.75 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: reduced ? 1 : 0.75 }}
                    transition={reduced ? REDUCED_FADE_TRANSITION : SPRING_SNAPPY}
                    className="inline-flex"
                  >
                    <ArrowUp className="h-4 w-4" aria-hidden="true" />
                  </motion.span>
                )}
              </AnimatePresence>
            </motion.button>
          </form>
          <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 px-1">
            {workspace === "uploads" ? (
              <div
                role="group"
                aria-label="Search depth"
                className="inline-flex items-center gap-1 rounded-full border p-0.5 text-[11px]"
                style={{
                  backgroundColor: "var(--bg-elevated)",
                  borderColor: "var(--border-hairline)",
                }}
              >
                {(
                  [
                    { id: "auto", label: "Auto" },
                    { id: "standard", label: "Fast" },
                    { id: "exhaustive", label: "Deep scan" },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => onChangeSearchMode(opt.id)}
                    aria-pressed={searchMode === opt.id}
                    className="rounded-full px-2.5 py-0.5 font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                    style={
                      searchMode === opt.id
                        ? {
                          backgroundColor: "var(--bg-surface-solid)",
                          color: "var(--text-primary)",
                          boxShadow: "var(--shadow-sm)",
                        }
                        : { color: "var(--text-tertiary)" }
                    }
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            ) : (
              <span />
            )}

            <p
              className="text-[11px]"
              style={{ color: micError ? "rgb(244 63 94)" : "var(--text-tertiary)" }}
            >
              {micError
                ? micError
                : isListening
                  ? "Listening... speak now, then edit or press Enter"
                  : "Enter to send · Shift+Enter for new line"}
            </p>
          </div>
        </div>
      </footer>
    </div>
  );
}
