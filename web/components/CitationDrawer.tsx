"use client";

import { useEffect, useRef, useState } from "react";
import { BookOpen, Check, Copy, FileText, X } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";

import {
  PRESS_TAP,
  REDUCED_FADE_TRANSITION,
  SPRING_GENTLE,
} from "@/lib/motion";
import type { Citation } from "@/lib/types";

interface CitationDrawerProps {
  citation: Citation | null;
  citationIndex: number | null;
  layoutId?: string;
  onClose: () => void;
}

export function CitationDrawer({
  citation,
  citationIndex,
  layoutId,
  onClose,
}: CitationDrawerProps) {
  const reduced = useReducedMotion();
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const [copied, setCopied] = useState(false);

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
            className="glass-surface flex h-full w-full max-w-md flex-col border-l"
            style={{ boxShadow: "var(--shadow-lg)" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div
              className="flex items-start justify-between gap-3 border-b px-5 py-4"
              style={{ borderColor: "var(--border-hairline)" }}
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-[var(--accent)]">
                  <BookOpen className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>Source [{citationIndex ?? 1}]</span>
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
              <div className="mb-2.5 flex items-center justify-between">
                <span
                  className="text-xs font-medium"
                  style={{ color: "var(--text-secondary)" }}
                >
                  Cited excerpt
                </span>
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
              <div
                className="whitespace-pre-wrap rounded-2xl border p-4 font-mono text-xs leading-relaxed"
                style={{
                  backgroundColor: "var(--bg-elevated)",
                  borderColor: "var(--border-hairline)",
                  color: "var(--text-primary)",
                }}
              >
                {citation.text}
              </div>
              <p
                className="mt-3 text-[11px]"
                style={{ color: "var(--text-tertiary)" }}
              >
                Chunk ID: <code className="font-mono">{citation.chunk_id}</code>
                {typeof citation.score === "number" && (
                  <span> · Claim support: {Math.round(citation.score * 100)}%</span>
                )}
              </p>
            </div>
          </motion.aside>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
