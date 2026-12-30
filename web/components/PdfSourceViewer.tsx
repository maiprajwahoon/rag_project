"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Document, Page, pdfjs } from "react-pdf";
import {
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  Loader2,
  Maximize2,
  ZoomIn,
  ZoomOut,
} from "lucide-react";

import "react-pdf/dist/Page/AnnotationLayer.css";
import "react-pdf/dist/Page/TextLayer.css";

import { findNormalizedMatch } from "@/lib/highlightMatcher";

pdfjs.GlobalWorkerOptions.workerSrc = `/pdf.worker.min.mjs?v=${pdfjs.version}`;

interface PdfSourceViewerProps {
  pdfBytes: Uint8Array;
  initialPage: number;
  highlightSentences: string[];
  confidentMatch: boolean;
  reducedMotion: boolean;
}

/**
 * Highlight matched sentences across PDF.js text-layer `<span>` nodes
 * while preserving original span transforms and layout. Returns match count.
 */
export function applyDomTextLayerHighlights(
  pageRoot: HTMLElement,
  sentences: string[],
  reducedMotion: boolean
): number {
  const textLayer = pageRoot.querySelector(".react-pdf__Page__textContent");
  if (!textLayer) return 0;

  // Restore any prior highlight wrappers inside spans
  const existingMarks = textLayer.querySelectorAll("mark[data-pdf-highlight='true']");
  existingMarks.forEach((mark) => {
    const parent = mark.parentNode;
    if (!parent) return;
    parent.replaceChild(document.createTextNode(mark.textContent ?? ""), mark);
    parent.normalize();
  });

  if (sentences.length === 0) return 0;

  const spanInfos: Array<{
    span: HTMLSpanElement;
    text: string;
    start: number;
    end: number;
  }> = [];
  let cursor = 0;

  const rawSpans = textLayer.querySelectorAll("span");
  rawSpans.forEach((node) => {
    const span = node as HTMLSpanElement;
    const text = span.textContent ?? "";
    if (!text) return;
    if (spanInfos.length > 0) {
      cursor += 1; // virtual space separator between spans so matches bridge lines/columns
    }
    const start = cursor;
    cursor += text.length;
    spanInfos.push({ span, text, start, end: cursor });
  });

  if (spanInfos.length === 0) return 0;

  const combinedText = spanInfos.map((info) => info.text).join("\n");
  const ranges: Array<{ start: number; end: number }> = [];
  for (const sentence of sentences) {
    const found = findNormalizedMatch(combinedText, sentence);
    if (found) {
      ranges.push({ start: found.start, end: found.end });
    }
  }

  if (ranges.length === 0) return 0;

  let firstMark: HTMLElement | null = null;
  for (const info of spanInfos) {
    const spanHits: Array<[number, number]> = [];
    for (const r of ranges) {
      const ovStart = Math.max(info.start, r.start);
      const ovEnd = Math.min(info.end, r.end);
      if (ovStart < ovEnd) {
        spanHits.push([ovStart - info.start, ovEnd - info.start]);
      }
    }
    if (spanHits.length === 0) continue;

    // Merge overlapping local slices in one span
    spanHits.sort((a, b) => a[0] - b[0]);
    const merged: Array<[number, number]> = [];
    for (const hit of spanHits) {
      const last = merged[merged.length - 1];
      if (last && hit[0] <= last[1]) {
        last[1] = Math.max(last[1], hit[1]);
      } else {
        merged.push([...hit]);
      }
    }

    const frag = document.createDocumentFragment();
    let localPos = 0;
    for (const [s, e] of merged) {
      if (s > localPos) {
        frag.appendChild(document.createTextNode(info.text.slice(localPos, s)));
      }
      const mark = document.createElement("mark");
      mark.setAttribute("data-pdf-highlight", "true");
      mark.style.backgroundColor = "rgba(250, 204, 21, 0.45)";
      mark.style.color = "transparent";
      mark.style.borderRadius = "3px";
      mark.style.padding = "1px 0";
      mark.textContent = info.text.slice(s, e);
      frag.appendChild(mark);
      if (!firstMark) firstMark = mark;
      localPos = e;
    }
    if (localPos < info.text.length) {
      frag.appendChild(document.createTextNode(info.text.slice(localPos)));
    }
    info.span.replaceChildren(frag);
  }

  if (firstMark && typeof (firstMark as HTMLElement).scrollIntoView === "function") {
    (firstMark as HTMLElement).scrollIntoView({
      behavior: reducedMotion ? "auto" : "smooth",
      block: "center",
    });
  }

  return ranges.length;
}

export function PdfSourceViewer({
  pdfBytes,
  initialPage,
  highlightSentences,
  confidentMatch,
  reducedMotion,
}: PdfSourceViewerProps) {
  const scrollWrapRef = useRef<HTMLDivElement | null>(null);
  const activePageRef = useRef<HTMLDivElement | null>(null);

  const [numPages, setNumPages] = useState<number>(0);
  const [pageNumber, setPageNumber] = useState<number>(Math.max(1, initialPage));
  const [zoom, setZoom] = useState<number>(1.0);
  const [fitWidth, setFitWidth] = useState<boolean>(true);
  const [containerWidth, setContainerWidth] = useState<number>(640);
  const [matchedOnPage, setMatchedOnPage] = useState<number | null>(null);
  const [pdfLoadError, setPdfLoadError] = useState<string | null>(null);

  // Copy bytes into a standalone ArrayBuffer so PDF.js worker transfer never detaches caller buffer
  const fileObj = useMemo(() => ({ data: new Uint8Array(pdfBytes) }), [pdfBytes]);

  useEffect(() => {
    const el = scrollWrapRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const updateWidth = () => {
      const nextW = Math.max(240, Math.floor(el.clientWidth - 40));
      setContainerWidth(nextW);
      if (el.clientWidth < 600) {
        setFitWidth(true);
      }
    };
    updateWidth();
    const ro = new ResizeObserver(updateWidth);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const runHighlighting = useCallback(() => {
    const pageEl = activePageRef.current;
    if (!pageEl) return;
    if (!confidentMatch || highlightSentences.length === 0) {
      applyDomTextLayerHighlights(pageEl, [], reducedMotion);
      setMatchedOnPage(0);
      return;
    }
    const count = applyDomTextLayerHighlights(pageEl, highlightSentences, reducedMotion);
    setMatchedOnPage(count);
  }, [confidentMatch, highlightSentences, reducedMotion]);

  // Render ONLY the visible page and its immediate neighbors [p-1, p, p+1]
  const visibleNeighbors = useMemo(() => {
    if (numPages <= 0) return [pageNumber];
    const pages: number[] = [];
    if (pageNumber > 1) pages.push(pageNumber - 1);
    pages.push(pageNumber);
    if (pageNumber < numPages) pages.push(pageNumber + 1);
    return pages;
  }, [pageNumber, numPages]);

  const effectiveWidth = fitWidth
    ? Math.round(containerWidth * zoom)
    : Math.round(680 * zoom);

  const showNoHighlightBanner =
    !confidentMatch || (matchedOnPage !== null && matchedOnPage === 0);

  return (
    <div className="flex h-full min-h-[380px] min-w-0 flex-col gap-3">
      {/* Compact toolbar */}
      <div
        className="ed-card flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-[13px]"
      >
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={pageNumber <= 1}
            onClick={() => {
              setMatchedOnPage(null);
              setPageNumber((p) => Math.max(1, p - 1));
            }}
            aria-label="Previous page"
            className="inline-flex h-8 w-8 items-center justify-center rounded-[10px] border transition-[border-color,opacity,transform] duration-150 ease-out hover:border-[var(--text-secondary)] active:scale-[0.98] disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--text-primary)]"
            style={{ borderColor: "var(--border-hairline)" }}
          >
            <ChevronLeft className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
          </button>
          <span className="font-mono min-w-[82px] text-center font-medium" style={{ color: "var(--text-primary)" }}>
            Page {pageNumber}
            {numPages > 0 ? ` / ${numPages}` : ""}
          </span>
          <button
            type="button"
            disabled={numPages > 0 ? pageNumber >= numPages : true}
            onClick={() => {
              setMatchedOnPage(null);
              setPageNumber((p) => (numPages > 0 ? Math.min(numPages, p + 1) : p + 1));
            }}
            aria-label="Next page"
            className="inline-flex h-8 w-8 items-center justify-center rounded-[10px] border transition-[border-color,opacity,transform] duration-150 ease-out hover:border-[var(--text-secondary)] active:scale-[0.98] disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--text-primary)]"
            style={{ borderColor: "var(--border-hairline)" }}
          >
            <ChevronRight className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(0.6, Number((z - 0.15).toFixed(2))))}
            aria-label="Zoom out"
            className="inline-flex h-8 w-8 items-center justify-center rounded-[10px] border transition-[border-color,opacity,transform] duration-150 ease-out hover:border-[var(--text-secondary)] active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--text-primary)]"
            style={{ borderColor: "var(--border-hairline)" }}
          >
            <ZoomOut className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
          </button>
          <span className="min-w-[44px] text-center text-[13px]" style={{ color: "var(--text-secondary)" }}>
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(2.2, Number((z + 0.15).toFixed(2))))}
            aria-label="Zoom in"
            className="inline-flex h-8 w-8 items-center justify-center rounded-[10px] border transition-[border-color,opacity,transform] duration-150 ease-out hover:border-[var(--text-secondary)] active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--text-primary)]"
            style={{ borderColor: "var(--border-hairline)" }}
          >
            <ZoomIn className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => {
              setFitWidth((f) => !f);
              setZoom(1.0);
            }}
            aria-pressed={fitWidth}
            className="inline-flex h-8 items-center gap-2 rounded-[10px] border px-2 text-[13px] font-medium transition-[border-color,color,opacity,transform] duration-150 ease-out active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--text-primary)]"
            style={{
              borderColor: fitWidth ? "var(--text-primary)" : "var(--border-hairline)",
              color: fitWidth ? "var(--text-primary)" : "var(--text-secondary)",
            }}
          >
            <Maximize2 className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            <span>Fit width</span>
          </button>
        </div>
      </div>

      {showNoHighlightBanner && (
        <div
          role="status"
          data-testid="no-confident-match-notice"
          className="ed-card flex items-center gap-2 p-3 text-[13px]"
          style={{ color: "var(--text-primary)" }}
        >
          <AlertCircle className="h-4 w-4 shrink-0" strokeWidth={1.75} style={{ color: "var(--text-secondary)" }} aria-hidden="true" />
          <span>
            Showing page {pageNumber} without a highlight because no single line stood out.
          </span>
        </div>
      )}

      {pdfLoadError ? (
        <div
          className="ed-card p-4 text-[13px]"
          style={{ color: "var(--text-primary)" }}
        >
          {pdfLoadError}
        </div>
      ) : (
        <div
          ref={scrollWrapRef}
          className="ed-card flex-1 overflow-auto p-4"
        >
          <Document
            file={fileObj}
            suspense={false}
            onLoadSuccess={({ numPages: total }) => {
              setPdfLoadError(null);
              setNumPages(total);
              setPageNumber((prev) => Math.min(Math.max(1, prev), total));
            }}
            onLoadError={(err) =>
              setPdfLoadError(err instanceof Error ? err.message : "Failed to load the PDF file.")
            }
            loading={
              <div className="flex items-center justify-center gap-2 py-12 text-[13px]" style={{ color: "var(--text-secondary)" }}>
                <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.75} />
                <span>Reading your pages...</span>
              </div>
            }
          >
            <div className="flex flex-col items-center gap-4">
              {visibleNeighbors.map((pNum) => {
                const isActive = pNum === pageNumber;
                return (
                  <div
                    key={pNum}
                    ref={isActive ? activePageRef : undefined}
                    className={
                      isActive
                        ? "relative overflow-hidden rounded-[10px] bg-white"
                        : "sr-only"
                    }
                    aria-hidden={!isActive}
                  >
                    <Page
                      pageNumber={pNum}
                      width={effectiveWidth}
                      suspense={false}
                      renderTextLayer={isActive}
                      renderAnnotationLayer={isActive}
                      onRenderTextLayerSuccess={isActive ? runHighlighting : undefined}
                    />
                  </div>
                );
              })}
            </div>
          </Document>
        </div>
      )}
    </div>
  );
}
