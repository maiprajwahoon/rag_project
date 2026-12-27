"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  BookOpen,
  Check,
  Copy,
  ExternalLink,
  FileText,
  Languages,
  Loader2,
  X,
} from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";

import { fetchDocumentSource, simplifyText } from "@/lib/api";
import {
  PRESS_TAP,
  REDUCED_FADE_TRANSITION,
  SPRING_GENTLE,
} from "@/lib/motion";
import type {
  Citation,
  DocumentSourceBlock,
  DocumentSourceResponse,
  SimplifyLanguage,
} from "@/lib/types";

interface CitationDrawerProps {
  citation: Citation | null;
  citationIndex: number | null;
  layoutId?: string;
  sessionId?: string | null;
  onClose: () => void;
}

function renderHighlightedText(text: string, snippet: string, start?: number, end?: number) {
  if (
    typeof start === "number" &&
    typeof end === "number" &&
    start >= 0 &&
    end > start &&
    end <= text.length
  ) {
    return (
      <>
        {text.slice(0, start)}
        <mark className="rounded bg-[var(--accent-soft)] px-0.5 text-[var(--text-primary)] ring-1 ring-[var(--accent)]/40">
          {text.slice(start, end)}
        </mark>
        {text.slice(end)}
      </>
    );
  }
  const needle = snippet.trim();
  if (needle) {
    const idx = text.indexOf(needle);
    if (idx !== -1) {
      return (
        <>
          {text.slice(0, idx)}
          <mark className="rounded bg-[var(--accent-soft)] px-0.5 text-[var(--text-primary)] ring-1 ring-[var(--accent)]/40">
            {text.slice(idx, idx + needle.length)}
          </mark>
          {text.slice(idx + needle.length)}
        </>
      );
    }
  }
  return text;
}

export function CitationDrawer({
  citation,
  citationIndex,
  layoutId,
  sessionId,
  onClose,
}: CitationDrawerProps) {
  const reduced = useReducedMotion();
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const [copied, setCopied] = useState(false);
  const [openForChunkId, setOpenForChunkId] = useState<string | null>(null);
  const [sourceLoading, setSourceLoading] = useState(false);
  const [sourceErrorState, setSourceErrorState] = useState<{
    chunkId: string;
    message: string;
  } | null>(null);
  const [sourceDoc, setSourceDoc] = useState<DocumentSourceResponse | null>(null);
  const [simplifyLoading, setSimplifyLoading] = useState(false);
  const [simplifiedExcerpt, setSimplifiedExcerpt] = useState<{
    chunkId: string;
    language: SimplifyLanguage;
    text: string;
  } | null>(null);

  const sourceOpen = Boolean(citation && openForChunkId === citation.chunk_id);
  const activeSimplified =
    citation && simplifiedExcerpt?.chunkId === citation.chunk_id
      ? simplifiedExcerpt
      : null;
  const sourceError =
    citation && sourceErrorState?.chunkId === citation.chunk_id
      ? sourceErrorState.message
      : null;

  useEffect(() => {
    if (!citation) return;
    closeButtonRef.current?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [citation, onClose]);

  const userDocId = useMemo(() => {
    if (!citation) return null;
    const prefix = citation.chunk_id.split("::")[0] ?? "";
    return /^[0-9a-f]{16,}$/i.test(prefix) ? prefix : null;
  }, [citation]);

  const pageLabel =
    citation && typeof citation.page_number === "number"
      ? `Page ${citation.page_number}`
      : "page unavailable";

  const handleOpenSource = async () => {
    if (!citation) return;
    setOpenForChunkId(citation.chunk_id);
    if (!sessionId || !userDocId) {
      setSourceErrorState({
        chunkId: citation.chunk_id,
        message: "Full page view is available for uploaded documents in this session.",
      });
      return;
    }
    if (sourceDoc && sourceDoc.doc_id === userDocId) {
      setSourceErrorState(null);
      return;
    }
    setSourceLoading(true);
    setSourceErrorState(null);
    try {
      const data = await fetchDocumentSource(sessionId, userDocId);
      setSourceDoc(data);
    } catch (err) {
      setSourceErrorState({
        chunkId: citation.chunk_id,
        message:
          err instanceof Error ? err.message : "Could not load original source view.",
      });
    } finally {
      setSourceLoading(false);
    }
  };

  const targetBlock: DocumentSourceBlock | null = useMemo(() => {
    if (!sourceDoc || !citation) return null;
    const exact = sourceDoc.blocks.find((b) =>
      b.chunks.some((c) => c.chunk_id === citation.chunk_id)
    );
    return exact ?? sourceDoc.blocks[0] ?? null;
  }, [sourceDoc, citation]);

  const targetSpan = useMemo(() => {
    if (!targetBlock || !citation) return null;
    return (
      targetBlock.chunks.find((c) => c.chunk_id === citation.chunk_id) ?? null
    );
  }, [targetBlock, citation]);

  const handleSimplifyExcerpt = async (language: SimplifyLanguage) => {
    if (!citation || !sessionId) return;
    const selected =
      typeof window !== "undefined" ? window.getSelection()?.toString().trim() ?? "" : "";
    const textToSimplify =
      selected.length >= 4
        ? selected
        : targetBlock && sourceOpen
          ? targetBlock.text.slice(0, 4000)
          : citation.text;
    setSimplifyLoading(true);
    try {
      const res = await simplifyText(sessionId, {
        text: textToSimplify.slice(0, 4000),
        language,
      });
      setSimplifiedExcerpt({
        chunkId: citation.chunk_id,
        language: res.language,
        text: res.simplified_text,
      });
    } catch {
      // Non-blocking error; keep excerpt intact
    } finally {
      setSimplifyLoading(false);
    }
  };

  const handleCopy = async () => {
    if (!citation) return;
    try {
      await navigator.clipboard.writeText(citation.text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard unavailable
    }
  };

  return (
    <AnimatePresence>
      {citation && (
        <motion.div
          key="citation-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={REDUCED_FADE_TRANSITION}
          className="fixed inset-0 z-50 flex justify-end bg-black/35 backdrop-blur-xs"
          onClick={onClose}
          role="presentation"
        >
          <motion.aside
            role="dialog"
            aria-modal="true"
            aria-label={`Citation ${citationIndex ?? ""} details`}
            layoutId={reduced ? undefined : layoutId}
            initial={
              reduced || layoutId
                ? { opacity: 0 }
                : { x: 36, opacity: 0 }
            }
            animate={
              reduced || layoutId
                ? { opacity: 1 }
                : { x: 0, opacity: 1 }
            }
            exit={
              reduced || layoutId
                ? { opacity: 0 }
                : { x: 36, opacity: 0 }
            }
            transition={reduced ? REDUCED_FADE_TRANSITION : SPRING_GENTLE}
            className={`glass-surface flex h-full w-full flex-col border-l transition-[max-width] duration-200 ${
              sourceOpen ? "max-w-2xl" : "max-w-md"
            }`}
            style={{ boxShadow: "var(--shadow-lg)" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div
              className="flex items-start justify-between gap-3 border-b px-5 py-4"
              style={{ borderColor: "var(--border-hairline)" }}
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2 text-xs font-semibold uppercase tracking-wide text-[var(--accent)]">
                  <BookOpen className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>Source [{citationIndex ?? 1}]</span>
                  <span
                    className="rounded-full border px-2 py-0.5 text-[10px] font-medium normal-case"
                    style={{
                      borderColor: "var(--border-hairline)",
                      backgroundColor: "var(--bg-elevated)",
                      color:
                        typeof citation.page_number === "number"
                          ? "var(--text-primary)"
                          : "var(--text-tertiary)",
                    }}
                  >
                    {pageLabel}
                  </span>
                </div>
                <h2
                  className="mt-1.5 flex items-center gap-1.5 truncate text-sm font-semibold"
                  style={{ color: "var(--text-primary)" }}
                >
                  <FileText
                    className="h-4 w-4 shrink-0"
                    style={{ color: "var(--text-tertiary)" }}
                    aria-hidden="true"
                  />
                  <span className="truncate">{citation.source_path}</span>
                </h2>
                {citation.heading_path && (
                  <p
                    className="mt-0.5 text-xs"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {citation.heading_path}
                  </p>
                )}
              </div>
              <motion.button
                ref={closeButtonRef}
                type="button"
                whileTap={reduced ? undefined : PRESS_TAP}
                onClick={onClose}
                aria-label="Close citation drawer"
                className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl transition hover:bg-[var(--bg-elevated)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] sm:min-h-[36px] sm:min-w-[36px]"
                style={{ color: "var(--text-secondary)" }}
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </motion.button>
            </div>

            <div className="flex-1 overflow-y-auto px-5 py-5">
              {sourceOpen ? (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => setOpenForChunkId(null)}
                      className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition hover:bg-[var(--bg-elevated)]"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Back to excerpt</span>
                    </button>
                    <span
                      className="text-xs font-medium"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {targetBlock
                        ? typeof targetBlock.page_number === "number"
                          ? `Page ${targetBlock.page_number} (highlighted passage)`
                          : `${targetBlock.heading_path || "Section"} · page unavailable`
                        : pageLabel}
                    </span>
                  </div>

                  {sourceLoading ? (
                    <div
                      className="flex items-center gap-2 rounded-2xl border p-4 text-xs"
                      style={{
                        borderColor: "var(--border-hairline)",
                        color: "var(--text-secondary)",
                      }}
                    >
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                      <span>Loading original source context...</span>
                    </div>
                  ) : sourceError ? (
                    <div
                      className="space-y-3 rounded-2xl border p-4 text-xs"
                      style={{
                        borderColor: "var(--border-hairline)",
                        backgroundColor: "var(--bg-elevated)",
                        color: "var(--text-secondary)",
                      }}
                    >
                      <p>{sourceError}</p>
                      <div className="whitespace-pre-wrap font-mono text-xs leading-relaxed text-[var(--text-primary)]">
                        {renderHighlightedText(citation.text, citation.text)}
                      </div>
                    </div>
                  ) : targetBlock ? (
                    <div
                      data-testid="source-passage-view"
                      className="whitespace-pre-wrap rounded-2xl border p-4 font-mono text-xs leading-relaxed"
                      style={{
                        backgroundColor: "var(--bg-elevated)",
                        borderColor: "var(--border-hairline)",
                        color: "var(--text-primary)",
                      }}
                    >
                      {renderHighlightedText(
                        targetBlock.text,
                        citation.text,
                        targetSpan?.local_start,
                        targetSpan?.local_end
                      )}
                    </div>
                  ) : null}
                </div>
              ) : (
                <>
                  <div className="mb-2.5 flex items-center justify-between gap-2">
                    <span
                      className="text-xs font-medium"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      Cited excerpt
                    </span>
                    <div className="flex items-center gap-1.5">
                      <motion.button
                        type="button"
                        whileTap={reduced ? undefined : PRESS_TAP}
                        onClick={() => void handleOpenSource()}
                        aria-label="Open source passage"
                        className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition hover:border-[var(--accent)] hover:bg-[var(--bg-elevated)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                        style={{
                          borderColor: "var(--border-hairline)",
                          color: "var(--text-primary)",
                        }}
                      >
                        <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Open source</span>
                      </motion.button>
                      <motion.button
                        type="button"
                        whileTap={reduced ? undefined : PRESS_TAP}
                        onClick={handleCopy}
                        aria-label="Copy cited text"
                        className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition hover:bg-[var(--bg-elevated)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {copied ? (
                          <>
                            <Check
                              className="h-3.5 w-3.5 text-emerald-500"
                              aria-hidden="true"
                            />
                            <span>Copied</span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Copy</span>
                          </>
                        )}
                      </motion.button>
                    </div>
                  </div>
                  <div
                    className="whitespace-pre-wrap rounded-2xl border p-4 font-mono text-xs leading-relaxed"
                    style={{
                      backgroundColor: "var(--bg-elevated)",
                      borderColor: "var(--border-hairline)",
                      color: "var(--text-primary)",
                    }}
                  >
                    <mark className="rounded bg-[var(--accent-soft)]/50 px-0.5 text-[var(--text-primary)]">
                      {citation.text}
                    </mark>
                  </div>
                  <p
                    className="mt-3 text-[11px]"
                    style={{ color: "var(--text-tertiary)" }}
                  >
                    Chunk ID: <code className="font-mono">{citation.chunk_id}</code>
                    {typeof citation.char_start === "number" &&
                      typeof citation.char_end === "number" && (
                        <span>
                          {" "}
                          · Pos {citation.char_start}–{citation.char_end}
                        </span>
                      )}
                    {typeof citation.score === "number" && (
                      <span> · Claim support: {Math.round(citation.score * 100)}%</span>
                    )}
                  </p>
                </>
              )}

              {sessionId && (
                <div
                  className="mt-4 space-y-2 border-t pt-3"
                  style={{ borderColor: "var(--border-hairline)" }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span
                      className="flex items-center gap-1.5 text-xs font-medium"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      <Languages
                        className="h-3.5 w-3.5 text-[var(--accent)]"
                        aria-hidden="true"
                      />
                      <span>Simplify passage</span>
                    </span>
                    <div className="flex items-center gap-1 text-[11px]">
                      {(
                        [
                          { id: "english", label: "English" },
                          { id: "hindi", label: "Hindi" },
                          { id: "marathi", label: "Marathi" },
                        ] as const
                      ).map((lang) => (
                        <button
                          key={lang.id}
                          type="button"
                          disabled={simplifyLoading}
                          onClick={() => void handleSimplifyExcerpt(lang.id)}
                          className="rounded-lg border px-2 py-1 font-medium transition hover:border-[var(--accent)] disabled:opacity-50"
                          style={{
                            borderColor: "var(--border-hairline)",
                            backgroundColor:
                              activeSimplified?.language === lang.id
                                ? "var(--accent-soft)"
                                : "var(--bg-elevated)",
                            color: "var(--text-primary)",
                          }}
                        >
                          {lang.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  {activeSimplified && (
                    <div
                      className="whitespace-pre-wrap rounded-2xl border p-3 text-xs leading-relaxed"
                      style={{
                        borderColor: "var(--border-hairline)",
                        backgroundColor: "var(--bg-elevated)",
                        color: "var(--text-primary)",
                      }}
                    >
                      {activeSimplified.text}
                    </div>
                  )}
                </div>
              )}
            </div>
          </motion.aside>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
