"use client";

import { useEffect, useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  Check,
  Copy,
  Info,
  RotateCcw,
  Upload,
} from "lucide-react";

import type { Citation, StoredMessage } from "@/lib/types";

import { MarkdownContent } from "./MarkdownContent";

interface MessageBubbleProps {
  message: StoredMessage;
  animateTyping: boolean;
  onTypingProgress?: () => void;
  onSelectCitation: (citation: Citation, index: number) => void;
  onRetry?: () => void;
  onOpenUploads?: () => void;
}

export function MessageBubble({
  message,
  animateTyping,
  onTypingProgress,
  onSelectCitation,
  onRetry,
  onOpenUploads,
}: MessageBubbleProps) {
  const [copiedAnswer, setCopiedAnswer] = useState(false);
  const [visibleChars, setVisibleChars] = useState(
    animateTyping ? 0 : message.content.length
  );

  useEffect(() => {
    if (!animateTyping) {
      return;
    }
    const total = message.content.length;
    if (total === 0) return;

    const step = Math.max(4, Math.ceil(total / 35));
    const timer = setInterval(() => {
      setVisibleChars((prev) => {
        const next = Math.min(total, prev + step);
        onTypingProgress?.();
        if (next >= total) {
          clearInterval(timer);
        }
        return next;
      });
    }, 18);

    return () => clearInterval(timer);
  }, [animateTyping, message.content, onTypingProgress]);

  if (message.role === "user") {
    return (
      <div className="flex justify-end">
        <div className="max-w-[85%] rounded-2xl rounded-br-sm bg-blue-600 px-4 py-2.5 text-sm leading-relaxed text-white shadow-xs sm:max-w-[75%]">
          <p className="whitespace-pre-wrap">{message.content}</p>
        </div>
      </div>
    );
  }

  if (message.error) {
    const err = message.error;
    return (
      <div className="flex justify-start">
        <div
          role="alert"
          className="max-w-[90%] rounded-2xl border border-rose-200 bg-rose-50/90 px-4 py-3 text-sm text-rose-900 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-100 sm:max-w-[80%]"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle
              className="mt-0.5 h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400"
              aria-hidden="true"
            />
            <div className="space-y-2">
              <p>{err.message}</p>
              {err.kind === "network" && (
                <p className="text-xs text-rose-700 dark:text-rose-300">
                  Waking the server up, this can take up to a minute.
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                {err.kind === "no_documents" && onOpenUploads && (
                  <button
                    type="button"
                    onClick={onOpenUploads}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1 text-xs font-medium text-white transition hover:bg-rose-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500"
                  >
                    <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Upload a document</span>
                  </button>
                )}
                {err.retryable && onRetry && (
                  <button
                    type="button"
                    onClick={onRetry}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-rose-300 bg-white px-3 py-1 text-xs font-medium text-rose-800 transition hover:bg-rose-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 dark:border-rose-800 dark:bg-zinc-900 dark:text-rose-200 dark:hover:bg-zinc-800"
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Retry</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const displayContent = animateTyping
    ? message.content.slice(0, visibleChars)
    : message.content;

  const isDoneRevealing = !animateTyping || visibleChars >= message.content.length;

  const handleCopyAnswer = async () => {
    try {
      await navigator.clipboard.writeText(message.content);
      setCopiedAnswer(true);
      setTimeout(() => setCopiedAnswer(false), 1800);
    } catch {
      // Clipboard unavailable
    }
  };

  if (message.refused) {
    return (
      <div className="flex justify-start">
        <div className="max-w-[90%] rounded-2xl border border-amber-200/80 bg-amber-50/70 px-4 py-3 text-sm text-amber-950 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-100 sm:max-w-[80%]">
          <div className="flex items-start gap-2.5">
            <Info
              className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400"
              aria-hidden="true"
            />
            <div className="space-y-1.5">
              <p className="leading-relaxed">{displayContent}</p>
              <p className="text-xs text-amber-800/90 dark:text-amber-200/80">
                Try uploading more relevant documents, clearing document filters,
                or rephrasing your question.
              </p>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const citations = message.citations ?? [];

  return (
    <div className="flex justify-start">
      <div className="max-w-[92%] space-y-2.5 rounded-2xl border border-zinc-200 bg-white px-4 py-3.5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900 sm:max-w-[82%]">
        <MarkdownContent content={displayContent} />

        {isDoneRevealing && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-100 pt-2 dark:border-zinc-800">
            <div className="flex flex-wrap items-center gap-1.5">
              {citations.map((citation, idx) => (
                <button
                  key={`${citation.chunk_id}-${idx}`}
                  type="button"
                  onClick={() => onSelectCitation(citation, idx + 1)}
                  aria-label={`Open citation ${idx + 1}: ${citation.source_path}`}
                  className="inline-flex max-w-xs items-center gap-1.5 rounded-full border border-zinc-200 bg-zinc-50 px-2.5 py-1 text-xs font-medium text-zinc-700 transition hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:border-blue-700 dark:hover:bg-blue-950/60 dark:hover:text-blue-300"
                >
                  <BookOpen className="h-3 w-3 shrink-0 text-blue-600 dark:text-blue-400" aria-hidden="true" />
                  <span className="truncate">
                    [{idx + 1}] {citation.source_path}
                    {citation.heading_path ? ` · ${citation.heading_path}` : ""}
                  </span>
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={handleCopyAnswer}
              aria-label="Copy whole answer"
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
            >
              {copiedAnswer ? (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-500" aria-hidden="true" />
                  <span>Copied</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Copy answer</span>
                </>
              )}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
