"use client";

import dynamic from "next/dynamic";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  Check,
  Copy,
  Info,
  Languages,
  Loader2,
  RotateCcw,
  ShieldCheck,
  Upload,
  X,
} from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";

import { simplifyText } from "@/lib/api";
import {
  getMessageMotionProps,
  PRESS_TAP,
  REDUCED_FADE_TRANSITION,
  SPRING_SNAPPY,
} from "@/lib/motion";
import type { Citation, SimplifyLanguage, StoredMessage } from "@/lib/types";

const MarkdownContent = dynamic(
  () => import("./MarkdownContent").then((mod) => mod.MarkdownContent),
  {
    loading: () => (
      <div className="space-y-2 py-1" aria-label="Rendering formatted answer">
        <div className="skeleton-shimmer h-4 w-11/12 rounded-md" />
        <div className="skeleton-shimmer h-4 w-3/4 rounded-md" />
      </div>
    ),
  }
);

interface WordToken {
  text: string;
  delay: number | null;
}

interface Segment {
  kind: "prose" | "code";
  text: string;
  tokens: WordToken[];
  codeDelay: number;
}

function formatInlineCitations(
  text: string,
  citations: Citation[],
  isStreaming: boolean
): string {
  const indexById = new Map<string, number>();
  citations.forEach((cit, idx) => {
    indexById.set(cit.chunk_id, idx + 1);
  });

  // Replace complete [chunk_id] or [id1, id2] markers with clean numbered markers [1] / [1, 2].
  let formatted = text.replace(/\[([^\[\]]+)\]/g, (full, inner: string) => {
    const parts = inner.split(",").map((s) => s.trim()).filter(Boolean);
    if (parts.length === 0) return full;

    const mappedNums: number[] = [];
    let looksLikeChunkId = false;
    for (const part of parts) {
      const idx = indexById.get(part);
      if (idx !== undefined) {
        mappedNums.push(idx);
        looksLikeChunkId = true;
      } else if (/^[0-9a-f]{12,}::\d+$/i.test(part) || /^[a-z0-9_.-]+::\d+$/i.test(part)) {
        looksLikeChunkId = true;
      }
    }

    if (mappedNums.length > 0) {
      const unique = Array.from(new Set(mappedNums));
      return `[${unique.join(", ")}]`;
    }
    if (looksLikeChunkId) {
      return "";
    }
    return full;
  });

  // While tokens stream in, hide an incomplete trailing "[67ab74..." hex chunk ID until it closes.
  if (isStreaming) {
    formatted = formatted.replace(/\[[0-9a-f:,\s-]{8,}$/i, "");
  }

  return formatted.replace(/[ \t]{2,}/g, " ");
}

function buildSegments(content: string): { segments: Segment[]; totalWords: number } {
  const parts = content.split(/(```[\s\S]*?```)/g).filter((part) => part.length > 0);
  let wordIndex = 0;
  const segments: Segment[] = [];

  for (const part of parts) {
    if (part.startsWith("```")) {
      segments.push({
        kind: "code",
        text: part,
        tokens: [],
        codeDelay: Math.min(wordIndex * 0.016, 0.6),
      });
      continue;
    }

    const rawTokens = part.split(/(\s+)/);
    const tokens: WordToken[] = [];
    for (const token of rawTokens) {
      if (token.length === 0) continue;
      if (/^\s+$/.test(token)) {
        tokens.push({ text: token, delay: null });
      } else {
        tokens.push({
          text: token,
          delay: Math.min(wordIndex * 0.016, 0.72),
        });
        wordIndex += 1;
      }
    }
    segments.push({
      kind: "prose",
      text: part,
      tokens,
      codeDelay: 0,
    });
  }

  return { segments, totalWords: wordIndex };
}

function WordFadeProse({ tokens }: { tokens: WordToken[] }) {
  return (
    <span className="whitespace-pre-wrap text-[15px] leading-7">
      {tokens.map((token, idx) =>
        token.delay === null ? (
          <span key={idx}>{token.text}</span>
        ) : (
          <motion.span
            key={idx}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.12, delay: token.delay }}
          >
            {token.text}
          </motion.span>
        )
      )}
    </span>
  );
}

interface MessageBubbleProps {
  message: StoredMessage;
  animateReveal: boolean;
  sessionId?: string | null;
  activeCitationLayoutId?: string | null;
  onSelectCitation: (
    citation: Citation,
    index: number,
    layoutId: string,
    answerText?: string
  ) => void;
  onRetry?: () => void;
  onOpenUploads?: () => void;
}

export function MessageBubble({
  message,
  animateReveal,
  sessionId,
  activeCitationLayoutId,
  onSelectCitation,
  onRetry,
  onOpenUploads,
}: MessageBubbleProps) {
  const reduced = useReducedMotion();
  const [copiedAnswer, setCopiedAnswer] = useState(false);
  const [skipReveal, setSkipReveal] = useState(false);
  const [showClaims, setShowClaims] = useState(false);
  const [simplifyLoading, setSimplifyLoading] = useState(false);
  const [simplifyError, setSimplifyError] = useState<string | null>(null);
  const [simplified, setSimplified] = useState<{
    language: SimplifyLanguage;
    text: string;
  } | null>(null);
  const [revealComplete, setRevealComplete] = useState(
    !animateReveal || Boolean(reduced) || Boolean(message.isStreaming)
  );
  const [throttledContent, setThrottledContent] = useState(message.content);
  const rafRef = useRef<number | null>(null);
  const latestContentRef = useRef(message.content);

  useEffect(() => {
    latestContentRef.current = message.content;
    if (!message.isStreaming) {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      return;
    }
    if (rafRef.current !== null) {
      return;
    }
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = null;
      setThrottledContent(latestContentRef.current);
    });
    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [message.content, message.isStreaming]);

  const rawDisplayed = message.isStreaming ? throttledContent : message.content;
  const renderedContent = useMemo(
    () =>
      formatInlineCitations(
        rawDisplayed,
        message.citations ?? [],
        Boolean(message.isStreaming)
      ),
    [rawDisplayed, message.citations, message.isStreaming]
  );

  const { segments, totalWords } = useMemo(
    () => buildSegments(renderedContent),
    [renderedContent]
  );

  useEffect(() => {
    if (!animateReveal || message.isStreaming || reduced || skipReveal) {
      return;
    }
    const finishMs = Math.min(totalWords * 16, 720) + 150;
    const timer = setTimeout(() => {
      setRevealComplete(true);
    }, finishMs);
    return () => clearTimeout(timer);
  }, [animateReveal, message.isStreaming, reduced, skipReveal, totalWords]);

  const showFullMarkdown =
    Boolean(message.isStreaming) ||
    !animateReveal ||
    Boolean(reduced) ||
    skipReveal ||
    revealComplete;

  if (message.role === "user") {
    return (
      <motion.div
        layout={reduced ? false : "position"}
        {...getMessageMotionProps(reduced, 0)}
        className="flex justify-end"
      >
        <div
          className="accent-gradient max-w-[85%] rounded-3xl rounded-br-lg px-4 py-3 text-[15px] leading-relaxed text-white sm:max-w-[75%]"
          style={{ boxShadow: "var(--shadow-sm)" }}
        >
          <p className="whitespace-pre-wrap">{message.content}</p>
        </div>
      </motion.div>
    );
  }

  if (message.error) {
    const err = message.error;
    return (
      <motion.div
        layout={reduced ? false : "position"}
        {...getMessageMotionProps(reduced, 0.06)}
        className="flex justify-start"
      >
        <div
          role="alert"
          className="max-w-[90%] rounded-2xl border border-rose-500/25 bg-rose-500/10 px-4 py-3.5 text-sm text-rose-800 dark:text-rose-200 sm:max-w-[80%]"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle
              className="mt-0.5 h-4 w-4 shrink-0 text-rose-500"
              aria-hidden="true"
            />
            <div className="space-y-2.5">
              <p>{err.message}</p>
              {err.kind === "network" && (
                <p className="text-xs opacity-80">
                  Waking the server up, this can take up to a minute.
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                {err.kind === "no_documents" && onOpenUploads && (
                  <motion.button
                    type="button"
                    whileTap={reduced ? undefined : PRESS_TAP}
                    onClick={onOpenUploads}
                    className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl bg-rose-600 px-3 text-xs font-medium text-white transition hover:bg-rose-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500"
                  >
                    <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Upload a document</span>
                  </motion.button>
                )}
                {err.retryable && onRetry && (
                  <motion.button
                    type="button"
                    whileTap={reduced ? undefined : PRESS_TAP}
                    onClick={onRetry}
                    className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border px-3 text-xs font-medium transition hover:brightness-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500"
                    style={{
                      backgroundColor: "var(--bg-surface-solid)",
                      borderColor: "rgba(244, 63, 94, 0.35)",
                    }}
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Retry</span>
                  </motion.button>
                )}
              </div>
            </div>
          </div>
        </div>
      </motion.div>
    );
  }

  const handleCopyAnswer = async () => {
    try {
      const cleanText = formatInlineCitations(
        message.content,
        message.citations ?? [],
        false
      );
      await navigator.clipboard.writeText(cleanText);
      setCopiedAnswer(true);
      setTimeout(() => setCopiedAnswer(false), 1800);
    } catch {
      // Clipboard unavailable
    }
  };

  const handleSimplify = async (language: SimplifyLanguage) => {
    if (!sessionId) return;
    const selectedText =
      typeof window !== "undefined" ? window.getSelection()?.toString().trim() ?? "" : "";
    const targetText =
      selectedText.length >= 4
        ? selectedText
        : formatInlineCitations(message.content, message.citations ?? [], false);
    if (!targetText.trim()) return;
    setSimplifyLoading(true);
    setSimplifyError(null);
    try {
      const res = await simplifyText(sessionId, {
        text: targetText.slice(0, 4000),
        language,
      });
      setSimplified({ language: res.language, text: res.simplified_text });
    } catch (err) {
      setSimplifyError(
        err instanceof Error ? err.message : "Could not simplify text."
      );
    } finally {
      setSimplifyLoading(false);
    }
  };

  if (message.refused) {
    return (
      <motion.div
        layout={reduced ? false : "position"}
        {...getMessageMotionProps(reduced, 0.06)}
        className="flex justify-start"
      >
        <div
          className="max-w-[90%] rounded-2xl border border-amber-500/25 bg-amber-500/10 px-4 py-3.5 text-sm text-amber-950 dark:text-amber-100 sm:max-w-[80%]"
          style={{ boxShadow: "var(--shadow-sm)" }}
        >
          <div className="flex items-start gap-2.5">
            <Info
              className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400"
              aria-hidden="true"
            />
            <div className="space-y-1.5">
              <p className="leading-relaxed">{message.content}</p>
              <p className="text-xs opacity-80">
                Try uploading more relevant documents, clearing document filters,
                or rephrasing your question.
              </p>
            </div>
          </div>
        </div>
      </motion.div>
    );
  }

  const citations = message.citations ?? [];
  const unsupportedClaims = (message.claims ?? []).filter((c) => !c.supported);
  const hasUnsupported = unsupportedClaims.length > 0;
  const lowGroundedness =
    typeof message.groundednessScore === "number" &&
    (hasUnsupported || message.groundednessScore < 0.7);

  return (
    <motion.div
      layout={reduced ? false : "position"}
      {...getMessageMotionProps(reduced, 0.06)}
      className="flex justify-start"
    >
      <div
        onClick={() => {
          if (!showFullMarkdown) {
            setSkipReveal(true);
            setRevealComplete(true);
          }
        }}
        title={!showFullMarkdown ? "Click to show full answer immediately" : undefined}
        className="w-full max-w-[94%] space-y-3 rounded-3xl border px-5 py-4 sm:max-w-[85%]"
        style={{
          backgroundColor: "var(--bg-surface-solid)",
          borderColor: "var(--border-hairline)",
          boxShadow: "var(--shadow-sm)",
        }}
      >
        {message.isStreaming && !renderedContent ? (
          <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
            {message.streamStatus ?? "Searching your documents..."}
          </p>
        ) : showFullMarkdown ? (
          <MarkdownContent content={renderedContent} />
        ) : (
          <div className="space-y-3" style={{ color: "var(--text-primary)" }}>
            {segments.map((seg, segIdx) => {
              if (seg.kind === "code") {
                return (
                  <motion.div
                    key={segIdx}
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    transition={{
                      duration: 0.2,
                      delay: seg.codeDelay,
                    }}
                  >
                    <MarkdownContent content={seg.text} />
                  </motion.div>
                );
              }
              return <WordFadeProse key={segIdx} tokens={seg.tokens} />;
            })}
          </div>
        )}

        <AnimatePresence>
          {showFullMarkdown && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={REDUCED_FADE_TRANSITION}
              className="flex flex-wrap items-center justify-between gap-2 border-t pt-2.5"
              style={{ borderColor: "var(--border-hairline)" }}
            >
              <div className="flex flex-wrap items-center gap-2">
                {citations.map((citation, idx) => {
                  const chipLayoutId = `citation-${message.id}-${idx}`;
                  const isOpenInDrawer = activeCitationLayoutId === chipLayoutId;
                  return (
                    <motion.button
                      key={`${citation.chunk_id}-${idx}`}
                      type="button"
                      layoutId={reduced ? undefined : chipLayoutId}
                      initial={
                        reduced ? { opacity: 0 } : { opacity: 0, y: 6 }
                      }
                      animate={{ opacity: isOpenInDrawer ? 0.35 : 1, y: 0 }}
                      whileHover={reduced ? undefined : { y: -2 }}
                      whileTap={reduced ? undefined : PRESS_TAP}
                      transition={
                        reduced
                          ? REDUCED_FADE_TRANSITION
                          : { ...SPRING_SNAPPY, delay: idx * 0.05 }
                      }
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectCitation(citation, idx + 1, chipLayoutId, message.content);
                      }}
                      aria-label={`Open citation ${idx + 1}: ${citation.source_path}`}
                      className="inline-flex min-h-[34px] max-w-xs items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition hover:border-[var(--accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                      style={{
                        backgroundColor: "var(--bg-elevated)",
                        borderColor: "var(--border-hairline)",
                        color: "var(--text-primary)",
                        boxShadow: "var(--shadow-sm)",
                      }}
                    >
                      <BookOpen
                        className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]"
                        aria-hidden="true"
                      />
                      <span className="truncate">
                        [{idx + 1}] {citation.source_path}
                        {" · "}
                        {typeof citation.page_number === "number"
                          ? `Page ${citation.page_number}`
                          : "page unavailable"}
                        {citation.heading_path
                          ? ` · ${citation.heading_path}`
                          : ""}
                      </span>
                    </motion.button>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {message.isVerifying && typeof message.groundednessScore !== "number" && (
                  <span
                    role="status"
                    aria-live="polite"
                    className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium text-[var(--accent)]"
                    style={{
                      backgroundColor: "var(--accent-soft)",
                      borderColor: "var(--border-hairline)",
                    }}
                  >
                    <ShieldCheck className="h-3 w-3 animate-pulse" aria-hidden="true" />
                    <span>Verifying claims...</span>
                  </span>
                )}
                {message.aborted && typeof message.groundednessScore !== "number" && (
                  <span
                    role="status"
                    className="inline-flex items-center gap-1 rounded-full border border-amber-500/35 bg-amber-500/10 px-2.5 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300"
                  >
                    <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                    <span>Stopped · unverified</span>
                  </span>
                )}
                {typeof message.groundednessScore === "number" && (
                  <motion.button
                    type="button"
                    initial={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.92 }}
                    animate={{ opacity: 1, scale: 1 }}
                    transition={reduced ? REDUCED_FADE_TRANSITION : SPRING_SNAPPY}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (message.claims && message.claims.length > 0) {
                        setShowClaims((prev) => !prev);
                      }
                    }}
                    className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                      lowGroundedness
                        ? "border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300"
                        : "text-emerald-600 dark:text-emerald-400"
                    }`}
                    style={
                      lowGroundedness
                        ? undefined
                        : {
                            backgroundColor: "var(--bg-elevated)",
                            borderColor: "var(--border-hairline)",
                          }
                    }
                    title="Share of answer claims lexically verified in cited chunks"
                  >
                    {lowGroundedness ? (
                      <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                    ) : (
                      <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                    )}
                    <span>
                      {Math.round(message.groundednessScore * 100)}% grounded
                      {hasUnsupported
                        ? ` · ${unsupportedClaims.length} unsupported`
                        : ""}
                    </span>
                  </motion.button>
                )}
                {message.searchMode === "exhaustive" && (
                  <span
                    className="rounded-full px-2 py-0.5 text-[11px] font-medium text-[var(--accent)]"
                    style={{ backgroundColor: "var(--accent-soft)" }}
                  >
                    Deep scan
                  </span>
                )}
                {message.searchMode === "general" && !message.refused && (
                  <span
                    className="rounded-full border px-2.5 py-0.5 text-[11px] font-medium"
                    style={{
                      backgroundColor: "var(--bg-elevated)",
                      borderColor: "var(--border-hairline)",
                      color: "var(--text-secondary)",
                    }}
                    title="Answered using general knowledge rather than uploaded documents"
                  >
                    General knowledge · not from your documents
                  </span>
                )}
                {sessionId && !message.isStreaming && message.content.trim() && (
                  <div
                    role="group"
                    aria-label="Simplify answer or selected text"
                    className="inline-flex items-center gap-0.5 rounded-xl border px-1.5 py-0.5 text-[11px]"
                    style={{
                      backgroundColor: "var(--bg-elevated)",
                      borderColor: "var(--border-hairline)",
                    }}
                  >
                    <Languages
                      className="mr-0.5 h-3 w-3 text-[var(--accent)]"
                      aria-hidden="true"
                    />
                    {(
                      [
                        { id: "english", label: "Plain EN" },
                        { id: "hindi", label: "हिन्दी" },
                        { id: "marathi", label: "मराठी" },
                      ] as const
                    ).map((lang) => (
                      <button
                        key={lang.id}
                        type="button"
                        disabled={simplifyLoading}
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleSimplify(lang.id);
                        }}
                        className="rounded-lg px-1.5 py-0.5 font-medium transition hover:bg-[var(--bg-surface-solid)] disabled:opacity-50"
                        style={{
                          color:
                            simplified?.language === lang.id
                              ? "var(--accent)"
                              : "var(--text-secondary)",
                        }}
                      >
                        {lang.label}
                      </button>
                    ))}
                    {simplifyLoading && (
                      <Loader2
                        className="ml-0.5 h-3 w-3 animate-spin text-[var(--accent)]"
                        aria-hidden="true"
                      />
                    )}
                  </div>
                )}
                <motion.button
                  type="button"
                  whileTap={reduced ? undefined : PRESS_TAP}
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleCopyAnswer();
                  }}
                  aria-label="Copy whole answer"
                  className="inline-flex min-h-[34px] items-center gap-1.5 rounded-xl px-2.5 text-xs font-medium transition hover:bg-[var(--bg-elevated)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <AnimatePresence mode="wait" initial={false}>
                    {copiedAnswer ? (
                      <motion.span
                        key="done"
                        initial={
                          reduced ? { opacity: 0 } : { scale: 0.75, opacity: 0 }
                        }
                        animate={{ scale: 1, opacity: 1 }}
                        exit={{ opacity: 0 }}
                        transition={reduced ? REDUCED_FADE_TRANSITION : SPRING_SNAPPY}
                        className="inline-flex items-center gap-1 text-emerald-500"
                      >
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Copied</span>
                      </motion.span>
                    ) : (
                      <motion.span
                        key="copy"
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        transition={REDUCED_FADE_TRANSITION}
                        className="inline-flex items-center gap-1"
                      >
                        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Copy answer</span>
                      </motion.span>
                    )}
                  </AnimatePresence>
                </motion.button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {(simplified || simplifyError) && (
          <div
            data-testid="simplified-output"
            onClick={(e) => e.stopPropagation()}
            className="rounded-2xl border px-3.5 py-3 text-xs"
            style={{
              backgroundColor: "var(--bg-elevated)",
              borderColor: "var(--border-hairline)",
              color: "var(--text-primary)",
            }}
          >
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 font-semibold text-[var(--accent)]">
                <Languages className="h-3.5 w-3.5" aria-hidden="true" />
                <span>
                  {simplifyError
                    ? "Simplification error"
                    : `Simplified (${simplified?.language ?? "english"})`}
                </span>
              </span>
              <button
                type="button"
                aria-label="Dismiss simplified text"
                onClick={() => {
                  setSimplified(null);
                  setSimplifyError(null);
                }}
                className="rounded p-0.5 hover:bg-[var(--bg-surface-solid)]"
                style={{ color: "var(--text-tertiary)" }}
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
            {simplifyError ? (
              <p className="text-rose-500">{simplifyError}</p>
            ) : simplified ? (
              <MarkdownContent content={simplified.text} />
            ) : null}
          </div>
        )}

        <AnimatePresence>
          {(showClaims || hasUnsupported) &&
            message.claims &&
            message.claims.length > 0 && (
            <motion.ul
              aria-label="Claim verification details"
              initial={reduced ? { opacity: 0 } : { opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: "auto" }}
              exit={reduced ? { opacity: 0 } : { opacity: 0, height: 0 }}
              transition={REDUCED_FADE_TRANSITION}
              className="space-y-1.5 overflow-hidden border-t pt-2.5 text-xs"
              style={{ borderColor: "var(--border-hairline)" }}
            >
              {(showClaims ? message.claims : unsupportedClaims).map((claim, cIdx) => (
                <li
                  key={cIdx}
                  className={`flex items-start justify-between gap-2 rounded-lg border px-2.5 py-1.5 ${
                    claim.supported
                      ? "border-transparent"
                      : "border-amber-500/30 bg-amber-500/10"
                  }`}
                  style={
                    claim.supported
                      ? { backgroundColor: "var(--bg-elevated)" }
                      : undefined
                  }
                >
                  <span
                    style={{
                      color: claim.supported
                        ? "var(--text-secondary)"
                        : "var(--text-primary)",
                    }}
                  >
                    {claim.sentence}
                  </span>
                  <span
                    className={`shrink-0 font-semibold ${
                      claim.supported
                        ? "text-emerald-500"
                        : "text-amber-600 dark:text-amber-400"
                    }`}
                  >
                    {claim.supported ? "Verified" : "Unsupported"} (
                    {Math.round(claim.score * 100)}%)
                  </span>
                </li>
              ))}
            </motion.ul>
          )}
        </AnimatePresence>
      </div>
    </motion.div>
  );
}
