"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowLeft,
  BookOpen,
  Check,
  Copy,
  ExternalLink,
  FileText,
  Loader2,
  X,
} from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";

import {
  ApiError,
  fetchDocumentFileBytes,
  fetchDocumentSource,
} from "@/lib/api";
import {
  findNormalizedMatch,
  pickHighlightSentences,
} from "@/lib/highlightMatcher";
import { getCleanHeadingPath } from "@/lib/citationLabel";
import {
  PRESS_TAP,
  REDUCED_FADE_TRANSITION,
  SPRING_GENTLE,
} from "@/lib/motion";
import type {
  Citation,
  DocumentSourceBlock,
  DocumentSourceResponse,
} from "@/lib/types";

const PdfSourceViewer = dynamic(
  () => import("./PdfSourceViewer").then((mod) => mod.PdfSourceViewer),
  {
    ssr: false,
    loading: () => (
      <div
        className="flex items-center justify-center gap-2 rounded-2xl border py-12 text-xs"
        style={{
          borderColor: "var(--border-hairline)",
          color: "var(--text-secondary)",
        }}
      >
        <Loader2 className="h-4 w-4 animate-spin text-[var(--accent)]" aria-hidden="true" />
        <span>Loading PDF viewer...</span>
      </div>
    ),
  }
);

interface CitationDrawerProps {
  citation: Citation | null;
  citationIndex: number | null;
  answerText?: string | null;
  layoutId?: string;
  sessionId?: string | null;
  /** When true, immediately opens the full PDF/source viewer on mount/citation change. */
  autoOpenSource?: boolean;
  onClose: () => void;
}

function renderHighlightedTextBlock(
  text: string,
  sentences: string[],
  reducedMotion: boolean,
  firstMarkRef?: React.Ref<HTMLElement>
) {
  if (sentences.length === 0) {
    return text;
  }

  const hits: Array<{ start: number; end: number }> = [];
  for (const s of sentences) {
    const found = findNormalizedMatch(text, s);
    if (found) {
      hits.push({ start: found.start, end: found.end });
    }
  }
  if (hits.length === 0) {
    return text;
  }

  hits.sort((a, b) => a.start - b.start);
  const merged: Array<{ start: number; end: number }> = [];
  for (const h of hits) {
    const last = merged[merged.length - 1];
    if (last && h.start <= last.end) {
      last.end = Math.max(last.end, h.end);
    } else {
      merged.push({ ...h });
    }
  }

  const nodes: React.ReactNode[] = [];
  let cursor = 0;
  merged.forEach((h, idx) => {
    if (h.start > cursor) {
      nodes.push(text.slice(cursor, h.start));
    }
    nodes.push(
      <mark
        key={`hl-${idx}`}
        ref={idx === 0 ? firstMarkRef : undefined}
        data-text-highlight="true"
        className="rounded px-0.5 text-[var(--text-primary)]"
        style={{
          backgroundColor: "rgba(250, 204, 21, 0.42)",
          transition: reducedMotion ? undefined : "background-color 150ms ease",
        }}
      >
        {text.slice(h.start, h.end)}
      </mark>
    );
    cursor = h.end;
  });
  if (cursor < text.length) {
    nodes.push(text.slice(cursor));
  }
  return nodes;
}

export function CitationDrawer({
  citation,
  citationIndex,
  answerText,
  layoutId,
  sessionId,
  autoOpenSource = false,
  onClose,
}: CitationDrawerProps) {
  const reduced = Boolean(useReducedMotion());
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const firstTextMarkRef = useRef<HTMLElement | null>(null);
  const [copied, setCopied] = useState(false);
  const [openForChunkId, setOpenForChunkId] = useState<string | null>(null);
  const [sourceLoading, setSourceLoading] = useState(false);
  const [sourceErrorState, setSourceErrorState] = useState<{
    chunkId: string;
    message: string;
  } | null>(null);
  const [sourceDoc, setSourceDoc] = useState<DocumentSourceResponse | null>(null);
  const [pdfFileState, setPdfFileState] = useState<{
    docId: string;
    bytes: Uint8Array | null;
    missingNotice: string | null;
  } | null>(null);

  const sourceOpen = Boolean(citation && openForChunkId === citation.chunk_id);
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

  const highlightPick = useMemo(() => {
    if (!citation) return { sentences: [], confident: false };
    return pickHighlightSentences(
      citation.text,
      answerText,
      citation.chunk_id,
      citationIndex
    );
  }, [citation, answerText, citationIndex]);

  const isPagedSourceName = Boolean(
    citation && /\.(pdf|docx)$/i.test(citation.source_path)
  );

  const pageLabel =
    citation && typeof citation.page_number === "number"
      ? `Page ${citation.page_number}`
      : "page unavailable";

  const cleanHeadingPath = citation
    ? getCleanHeadingPath(citation.heading_path, citation.page_number)
    : null;

  const handleOpenSource = useCallback(async () => {
    if (!citation) return;
    setOpenForChunkId(citation.chunk_id);
    if (!sessionId || !userDocId) {
      setSourceErrorState({
        chunkId: citation.chunk_id,
        message: "Full document view is available for uploaded documents in this session.",
      });
      return;
    }

    const alreadyLoadedDoc = sourceDoc && sourceDoc.doc_id === userDocId;
    const alreadyLoadedPdf = pdfFileState && pdfFileState.docId === userDocId;
    if (alreadyLoadedDoc && (alreadyLoadedPdf || !isPagedSourceName)) {
      setSourceErrorState(null);
      return;
    }

    setSourceLoading(true);
    setSourceErrorState(null);
    try {
      const srcData = alreadyLoadedDoc
        ? sourceDoc
        : await fetchDocumentSource(sessionId, userDocId);
      setSourceDoc(srcData);

      const shouldFetchPdf = srcData.has_pdf || isPagedSourceName;
      if (shouldFetchPdf && !alreadyLoadedPdf) {
        try {
          const bytes = await fetchDocumentFileBytes(sessionId, userDocId);
          setPdfFileState({ docId: userDocId, bytes, missingNotice: null });
        } catch (pdfErr) {
          const isMissing =
            pdfErr instanceof ApiError && pdfErr.status === 404;
          setPdfFileState({
            docId: userDocId,
            bytes: null,
            missingNotice: isMissing
              ? "Original PDF file is unavailable for this upload (re-upload this document to view the rendered PDF). Showing indexed text view."
              : "Could not load original PDF file; showing indexed text view.",
          });
        }
      }
    } catch (err) {
      setSourceErrorState({
        chunkId: citation.chunk_id,
        message:
          err instanceof Error ? err.message : "Could not load original source view.",
      });
    } finally {
      setSourceLoading(false);
    }
  }, [citation, isPagedSourceName, pdfFileState, sessionId, sourceDoc, userDocId]);

  const autoOpenedKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!citation) {
      autoOpenedKeyRef.current = null;
      return;
    }
    if (!autoOpenSource) return;
    const openKey = `${citation.chunk_id}:${sessionId ?? ""}`;
    if (autoOpenedKeyRef.current === openKey) return;
    autoOpenedKeyRef.current = openKey;
    const timer = window.setTimeout(() => {
      void handleOpenSource();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [autoOpenSource, citation, handleOpenSource, sessionId]);

  const targetBlock: DocumentSourceBlock | null = useMemo(() => {
    if (!sourceDoc || !citation) return null;
    const exact = sourceDoc.blocks.find((b) =>
      b.chunks.some((c) => c.chunk_id === citation.chunk_id)
    );
    return exact ?? sourceDoc.blocks[0] ?? null;
  }, [sourceDoc, citation]);

  const activePdfState =
    userDocId && pdfFileState?.docId === userDocId ? pdfFileState : null;

  useEffect(() => {
    if (!sourceOpen || activePdfState?.bytes || !targetBlock) return;
    const el = firstTextMarkRef.current;
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({
        behavior: reduced ? "auto" : "smooth",
        block: "center",
      });
    }
  }, [sourceOpen, activePdfState?.bytes, targetBlock, reduced]);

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
          className="fixed inset-0 z-50 flex justify-end bg-black/40"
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
            className={`flex h-full w-full min-w-0 flex-col overflow-x-hidden border-l transition-[max-width] duration-200 ${
              sourceOpen ? "max-w-4xl" : "max-w-lg"
            }`}
            style={{
              backgroundColor: "var(--bg-surface-solid)",
              borderColor: "var(--border-hairline)",
              boxShadow: "var(--shadow-lg)",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div
              className="flex items-start justify-between gap-3 border-b px-5 py-4"
              style={{ borderColor: "var(--border-hairline)" }}
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2 text-[14px] font-medium text-[var(--accent)]">
                  <BookOpen className="h-4 w-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                  <span>Source [{citationIndex ?? 1}]</span>
                  <span
                    className="rounded-[8px] border px-2 py-0.5 text-[14px] font-normal"
                    style={{
                      borderColor: "var(--border-hairline)",
                      backgroundColor: "var(--bg-canvas)",
                      color:
                        typeof citation.page_number === "number"
                          ? "var(--text-primary)"
                          : "var(--text-secondary)",
                    }}
                  >
                    {pageLabel}
                  </span>
                </div>
                <h2
                  className="font-heading mt-2 flex items-center gap-2 truncate text-[16px] font-medium"
                  style={{ color: "var(--text-primary)" }}
                >
                  <FileText
                    className="h-4 w-4 shrink-0"
                    strokeWidth={1.75}
                    style={{ color: "var(--text-secondary)" }}
                    aria-hidden="true"
                  />
                  <span className="truncate">{citation.source_path}</span>
                </h2>
                {cleanHeadingPath && (
                  <p
                    className="mt-0.5 text-xs"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {cleanHeadingPath}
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

            <div className="flex flex-1 flex-col overflow-y-auto px-5 py-4">
              {sourceOpen ? (
                <div className="flex flex-1 flex-col gap-3">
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
                      {activePdfState?.bytes
                        ? `${citation.source_path} · ${pageLabel}`
                        : targetBlock
                          ? typeof targetBlock.page_number === "number"
                            ? `Page ${targetBlock.page_number}`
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
                      <span>Loading document viewer...</span>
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
                        {renderHighlightedTextBlock(
                          citation.text,
                          highlightPick.sentences,
                          reduced
                        )}
                      </div>
                    </div>
                  ) : activePdfState?.bytes ? (
                    <PdfSourceViewer
                      key={`${userDocId}-${citation.chunk_id}`}
                      pdfBytes={activePdfState.bytes}
                      initialPage={citation.page_number ?? 1}
                      highlightSentences={highlightPick.sentences}
                      confidentMatch={highlightPick.confident}
                      reducedMotion={reduced}
                    />
                  ) : targetBlock ? (
                    <div className="space-y-3">
                      {activePdfState?.missingNotice && (
                        <div
                          role="status"
                          data-testid="missing-pdf-notice"
                          className="flex items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200"
                        >
                          <AlertCircle
                            className="h-3.5 w-3.5 shrink-0 text-amber-500"
                            aria-hidden="true"
                          />
                          <span>{activePdfState.missingNotice}</span>
                        </div>
                      )}
                      {!highlightPick.confident && (
                        <div
                          role="status"
                          data-testid="no-confident-match-notice"
                          className="flex items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200"
                        >
                          <AlertCircle
                            className="h-3.5 w-3.5 shrink-0 text-amber-500"
                            aria-hidden="true"
                          />
                          <span>
                            No confident sentence highlight match; showing text without a highlight.
                          </span>
                        </div>
                      )}
                      <div
                        data-testid="source-passage-view"
                        className="whitespace-pre-wrap rounded-2xl border p-4 font-mono text-xs leading-relaxed"
                        style={{
                          backgroundColor: "var(--bg-elevated)",
                          borderColor: "var(--border-hairline)",
                          color: "var(--text-primary)",
                        }}
                      >
                        {renderHighlightedTextBlock(
                          targetBlock.text,
                          highlightPick.confident ? highlightPick.sentences : [],
                          reduced,
                          firstTextMarkRef
                        )}
                      </div>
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
                    {renderHighlightedTextBlock(
                      citation.text,
                      highlightPick.confident ? highlightPick.sentences : [],
                      reduced
                    )}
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

            </div>
          </motion.aside>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
