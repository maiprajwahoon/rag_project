"use client";

import {
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { ArrowUp, Loader2, Mic, MicOff, Paperclip, Square } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";

import { ACCEPTED_MIME_STRING } from "@/lib/constants";
import { PRESS_TAP, REDUCED_FADE_TRANSITION, SPRING_SNAPPY } from "@/lib/motion";
import type { SearchMode, Workspace } from "@/lib/types";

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

interface ChatComposerProps {
  workspace: Workspace;
  isSending: boolean;
  searchMode: SearchMode;
  onChangeSearchMode: (mode: SearchMode) => void;
  onUploadFiles: (files: FileList | File[]) => void;
  onSendQuestion: (question: string) => void;
  onStopStreaming?: () => void;
  onAfterSend?: () => void;
}

export const ChatComposer = memo(function ChatComposer({
  workspace,
  isSending,
  searchMode,
  onChangeSearchMode,
  onUploadFiles,
  onSendQuestion,
  onStopStreaming,
  onAfterSend,
}: ChatComposerProps) {
  const reduced = useReducedMotion();
  const [input, setInput] = useState("");
  const [isListening, setIsListening] = useState(false);
  const speechSupported = useSyncExternalStore(
    subscribeNoop,
    getSpeechSupportedClient,
    getSpeechSupportedServer
  );
  const [micError, setMicError] = useState<string | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const attachInputRef = useRef<HTMLInputElement | null>(null);
  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const inputBeforeSpeechRef = useRef("");

  useEffect(() => {
    return () => {
      recognitionRef.current?.stop();
    };
  }, []);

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
    onAfterSend?.();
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

  const isReadyToSend = !isSending && input.trim().length >= 1;

  return (
    <footer className="safe-pb px-4 pt-2 sm:px-6">
      <div className="mx-auto max-w-[720px]">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleSubmit();
          }}
          className="glass-surface flex items-end gap-2 rounded-3xl border p-2 transition focus-within:border-[var(--accent)] focus-within:ring-2 focus-within:ring-[var(--accent-soft)]"
          style={{ boxShadow: "var(--shadow-sm)" }}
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
            className={`inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-2xl transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] sm:min-h-[40px] sm:min-w-[40px] ${
              isSending && onStopStreaming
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
  );
});
