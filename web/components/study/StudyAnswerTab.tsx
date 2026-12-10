"use client";

import { useState, type FormEvent } from "react";
import { ArrowUp, GraduationCap, Sparkles } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";

import { PRESS_TAP, REDUCED_FADE_TRANSITION, SPRING_GENTLE } from "@/lib/motion";
import type { Citation, StudyAnswerResponse, StudyMarks } from "@/lib/types";

import { StudyAnswerCard } from "./StudyAnswerCard";
import { StudyMarksControl } from "./StudyMarksControl";

interface StudyAnswerTabProps {
  hasDocuments: boolean;
  loading: boolean;
  error: string | null;
  result: StudyAnswerResponse | null;
  onAsk: (question: string, marks: StudyMarks) => Promise<void>;
  onSelectCitation: (citation: Citation, index: number, layoutId: string) => void;
  onAskAnyway: (question: string) => void;
}

export function StudyAnswerTab({
  hasDocuments,
  loading,
  error,
  result,
  onAsk,
  onSelectCitation,
  onAskAnyway,
}: StudyAnswerTabProps) {
  const reduced = useReducedMotion();
  const [question, setQuestion] = useState("");
  const [marks, setMarks] = useState<StudyMarks>(5);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!hasDocuments || loading || question.trim().length < 3) return;
    void onAsk(question, marks);
  };

  return (
    <div className="space-y-5">
      <form
        onSubmit={handleSubmit}
        className="no-print rounded-2xl border p-4 sm:p-5"
        style={{
          backgroundColor: "var(--bg-surface-solid)",
          borderColor: "var(--border-hairline)",
          boxShadow: "var(--shadow-sm)",
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold">Exam answer generator</h2>
            <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
              Sized strictly to your target marks using only your uploaded notes.
            </p>
          </div>
          <StudyMarksControl value={marks} onChange={setMarks} />
        </div>

        <div className="mt-3.5 flex flex-col gap-2.5 sm:flex-row">
          <input
            type="text"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder={
              hasDocuments
                ? "Enter an exam question (e.g., Explain CAP theorem and consistency tradeoffs)"
                : "Upload your notes in the sidebar first..."
            }
            disabled={!hasDocuments || loading}
            aria-label="Exam question"
            className="min-h-[44px] flex-1 rounded-xl border px-3.5 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--accent)] disabled:opacity-60"
            style={{
              borderColor: "var(--border-hairline)",
              backgroundColor: "var(--bg-elevated)",
              color: "var(--text-primary)",
            }}
          />
          <motion.button
            type="submit"
            whileTap={reduced ? undefined : PRESS_TAP}
            disabled={!hasDocuments || loading || question.trim().length < 3}
            className="accent-gradient inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl px-4 text-sm font-medium text-white transition hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
          >
            <ArrowUp className="h-4 w-4" aria-hidden="true" />
            <span>{loading ? "Writing..." : "Generate"}</span>
          </motion.button>
        </div>
      </form>

      {error && (
        <div
          role="alert"
          className="no-print rounded-2xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-500"
        >
          {error}
        </div>
      )}

      {loading && (
        <div
          className="no-print space-y-3 rounded-2xl border p-6"
          style={{
            backgroundColor: "var(--bg-surface-solid)",
            borderColor: "var(--border-hairline)",
          }}
        >
          <div className="skeleton-shimmer h-5 w-1/3 rounded-lg" />
          <div className="skeleton-shimmer h-4 w-full rounded-lg" />
          <div className="skeleton-shimmer h-4 w-5/6 rounded-lg" />
          <div className="skeleton-shimmer h-4 w-2/3 rounded-lg" />
        </div>
      )}

      {!loading && result && (
        <StudyAnswerCard
          answer={result}
          idPrefix="study-single"
          onSelectCitation={onSelectCitation}
          onAskAnyway={onAskAnyway}
        />
      )}

      {!loading && !result && !error && (
        <motion.div
          initial={reduced ? { opacity: 0 } : { opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={reduced ? REDUCED_FADE_TRANSITION : SPRING_GENTLE}
          className="no-print flex flex-col items-center rounded-2xl border border-dashed px-6 py-10 text-center"
          style={{ borderColor: "var(--border-hairline)" }}
        >
          <div className="accent-gradient flex h-11 w-11 items-center justify-center rounded-2xl text-white shadow-sm">
            <GraduationCap className="h-5 w-5" aria-hidden="true" />
          </div>
          <h3 className="mt-3 text-sm font-semibold">
            Structured answers matched to exam weight
          </h3>
          <p
            className="mt-1 max-w-md text-xs leading-relaxed"
            style={{ color: "var(--text-secondary)" }}
          >
            Choose 3, 5, or 10 marks above. Every point carries a verifiable
            citation back to your notes, and missing topics are flagged cleanly
            instead of invented.
          </p>
          <div
            className="mt-3 inline-flex items-center gap-1.5 text-[11px]"
            style={{ color: "var(--text-tertiary)" }}
          >
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Zero outside-knowledge hallucinations</span>
          </div>
        </motion.div>
      )}
    </div>
  );
}
