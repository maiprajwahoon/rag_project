"use client";

import { useMemo, useRef, useState, type FormEvent } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileUp,
  HelpCircle,
  MessageSquarePlus,
  Sparkles,
} from "lucide-react";
import { motion, useReducedMotion } from "motion/react";

import { PRESS_TAP, REDUCED_FADE_TRANSITION, SPRING_GENTLE } from "@/lib/motion";
import {
  downloadMarkdownFile,
  formatBankAnswersMarkdown,
} from "@/lib/studyExport";
import type {
  Citation,
  CoverageStatus,
  StudyAnswerResponse,
  StudyBankResponse,
  StudyMarks,
} from "@/lib/types";

import { StudyAnswerCard } from "./StudyAnswerCard";
import { StudyMarksControl } from "./StudyMarksControl";

interface StudyBankTabProps {
  hasDocuments: boolean;
  loading: boolean;
  error: string | null;
  report: StudyBankResponse | null;
  answers: StudyAnswerResponse[];
  batchProgress: { completed: number; total: number } | null;
  onAnalyze: (input: { text?: string; file?: File | null }) => Promise<void>;
  onGenerateBatch: (questions: string[], marks: StudyMarks) => Promise<void>;
  onAskAnyway: (question: string) => void;
  onSelectCitation: (citation: Citation, index: number, layoutId: string) => void;
}

const STATUS_STYLE: Record<
  CoverageStatus,
  { label: string; bg: string; color: string }
> = {
  covered: {
    label: "Covered",
    bg: "rgba(16, 185, 129, 0.14)",
    color: "#10b981",
  },
  partial: {
    label: "Partial",
    bg: "rgba(245, 158, 11, 0.14)",
    color: "#f59e0b",
  },
  not_covered: {
    label: "Not covered",
    bg: "rgba(244, 63, 94, 0.14)",
    color: "#f43f5e",
  },
};

export function StudyBankTab({
  hasDocuments,
  loading,
  error,
  report,
  answers,
  batchProgress,
  onAnalyze,
  onGenerateBatch,
  onAskAnyway,
  onSelectCitation,
}: StudyBankTabProps) {
  const reduced = useReducedMotion();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [text, setText] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [marks, setMarks] = useState<StudyMarks>(5);
  const [chosenQuestions, setChosenQuestions] = useState<string[]>([]);

  const handleAnalyze = async (e: FormEvent) => {
    e.preventDefault();
    if (!hasDocuments || loading) return;
    if (!text.trim() && !file) return;
    setChosenQuestions([]);
    await onAnalyze({ text, file });
  };

  const gapItems = useMemo(() => {
    if (!report) return [];
    return report.items.filter(
      (item) => item.status === "not_covered" || item.status === "partial"
    );
  }, [report]);

  const toggleQuestion = (question: string) => {
    setChosenQuestions((prev) =>
      prev.includes(question)
        ? prev.filter((q) => q !== question)
        : [...prev, question]
    );
  };

  const selectAllCovered = () => {
    if (!report) return;
    setChosenQuestions(
      report.items
        .filter((i) => i.status !== "not_covered")
        .map((i) => i.question)
    );
  };

  const progressPct = batchProgress
    ? Math.round((batchProgress.completed / Math.max(1, batchProgress.total)) * 100)
    : 0;

  return (
    <div className="space-y-5">
      <form
        onSubmit={(e) => void handleAnalyze(e)}
        className="no-print space-y-3.5 rounded-2xl border p-4 sm:p-5"
        style={{
          backgroundColor: "var(--bg-surface-solid)",
          borderColor: "var(--border-hairline)",
          boxShadow: "var(--shadow-sm)",
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold">Question bank analyzer</h2>
            <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
              Paste up to 40 numbered or line-separated questions, or upload a file.
            </p>
          </div>
          <input
            ref={fileInputRef}
            type="file"
            accept=".pdf,.docx,.txt,.md"
            className="hidden"
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border px-3 text-xs font-medium transition hover:bg-[var(--bg-elevated)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
            style={{ borderColor: "var(--border-hairline)" }}
          >
            <FileUp className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
            <span>{file ? file.name : "Upload bank file"}</span>
          </button>
        </div>

        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={4}
          disabled={!hasDocuments || loading}
          placeholder={
            "1. Define idempotency in HTTP.\n2. Compare TCP and UDP congestion control.\n3. Explain consistent hashing."
          }
          aria-label="Question bank text"
          className="w-full rounded-xl border p-3 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--accent)] disabled:opacity-60"
          style={{
            borderColor: "var(--border-hairline)",
            backgroundColor: "var(--bg-elevated)",
            color: "var(--text-primary)",
          }}
        />

        <div className="flex items-center justify-between gap-3">
          {file ? (
            <button
              type="button"
              onClick={() => setFile(null)}
              className="text-xs underline"
              style={{ color: "var(--text-tertiary)" }}
            >
              Clear attached file
            </button>
          ) : (
            <span className="text-xs" style={{ color: "var(--text-tertiary)" }}>
              Supports .txt, .md, .pdf, .docx
            </span>
          )}
          <motion.button
            type="submit"
            whileTap={reduced ? undefined : PRESS_TAP}
            disabled={!hasDocuments || loading || (!text.trim() && !file)}
            className="accent-gradient inline-flex min-h-[40px] items-center gap-2 rounded-xl px-4 text-xs font-medium text-white transition hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{loading ? "Checking coverage..." : "Check coverage"}</span>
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
          className="no-print space-y-2.5 rounded-2xl border p-5"
          style={{
            backgroundColor: "var(--bg-surface-solid)",
            borderColor: "var(--border-hairline)",
          }}
        >
          <div className="skeleton-shimmer h-5 w-1/4 rounded-lg" />
          <div className="skeleton-shimmer h-10 w-full rounded-xl" />
          <div className="skeleton-shimmer h-10 w-full rounded-xl" />
        </div>
      )}

      {report && (
        <motion.div
          initial={reduced ? { opacity: 0 } : { opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={reduced ? REDUCED_FADE_TRANSITION : SPRING_GENTLE}
          className="space-y-5"
        >
          {gapItems.length > 0 && (
            <section
              aria-label="What my notes do not cover"
              className="no-print rounded-2xl border p-4 sm:p-5"
              style={{
                borderColor: "rgba(245, 158, 11, 0.28)",
                backgroundColor: "rgba(245, 158, 11, 0.06)",
              }}
            >
              <div className="flex items-center gap-2">
                <AlertTriangle
                  className="h-4 w-4 text-amber-500"
                  aria-hidden="true"
                />
                <h3 className="text-sm font-semibold">
                  What my notes don&apos;t cover ({gapItems.length})
                </h3>
              </div>
              <p
                className="mt-1 text-xs"
                style={{ color: "var(--text-secondary)" }}
              >
                These questions have weak or partial support in your uploaded
                files. Upload matching slides or ask anyway in normal chat.
              </p>
              <ul className="mt-3 space-y-2">
                {gapItems.map((item) => (
                  <li
                    key={item.index}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs"
                    style={{
                      backgroundColor: "var(--bg-surface-solid)",
                      borderColor: "var(--border-hairline)",
                    }}
                  >
                    <div className="min-w-0 flex-1">
                      <span
                        className="mr-2 inline-block rounded-md px-1.5 py-0.5 text-[10px] font-semibold"
                        style={{
                          backgroundColor: STATUS_STYLE[item.status].bg,
                          color: STATUS_STYLE[item.status].color,
                        }}
                      >
                        {STATUS_STYLE[item.status].label}
                      </span>
                      <span className="font-medium">{item.question}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => onAskAnyway(item.question)}
                      className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border px-2.5 text-[11px] font-medium transition hover:bg-[var(--bg-elevated)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                      style={{ borderColor: "var(--border-hairline)" }}
                    >
                      <MessageSquarePlus className="h-3 w-3" aria-hidden="true" />
                      <span>Ask anyway</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section
            className="no-print rounded-2xl border p-4 sm:p-5"
            style={{
              backgroundColor: "var(--bg-surface-solid)",
              borderColor: "var(--border-hairline)",
              boxShadow: "var(--shadow-sm)",
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="font-semibold">
                  {report.total_parsed} questions
                </span>
                {report.truncated && (
                  <span className="text-amber-500">(capped at 40)</span>
                )}
                <span className="inline-flex items-center gap-1 text-emerald-500">
                  <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                  {report.summary.covered ?? 0} covered
                </span>
                <span className="inline-flex items-center gap-1 text-amber-500">
                  <HelpCircle className="h-3.5 w-3.5" aria-hidden="true" />
                  {report.summary.partial ?? 0} partial
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={selectAllCovered}
                  className="rounded-lg px-2 py-1 text-xs font-medium text-[var(--accent)] hover:underline"
                >
                  Select covered
                </button>
                <StudyMarksControl
                  value={marks}
                  onChange={setMarks}
                  layoutId="bank-marks-pill"
                />
                <motion.button
                  type="button"
                  whileTap={reduced ? undefined : PRESS_TAP}
                  disabled={chosenQuestions.length === 0 || batchProgress !== null}
                  onClick={() => void onGenerateBatch(chosenQuestions, marks)}
                  className="accent-gradient inline-flex min-h-[36px] items-center rounded-xl px-3.5 text-xs font-medium text-white disabled:opacity-50"
                >
                  Generate ({chosenQuestions.length})
                </motion.button>
              </div>
            </div>

            {batchProgress && (
              <div className="mt-3 space-y-1.5">
                <div className="flex justify-between text-xs" style={{ color: "var(--text-secondary)" }}>
                  <span>Generating answers in batches of 5...</span>
                  <span>
                    {batchProgress.completed} / {batchProgress.total}
                  </span>
                </div>
                <div
                  className="h-2 w-full overflow-hidden rounded-full"
                  style={{ backgroundColor: "var(--bg-elevated)" }}
                >
                  <motion.div
                    className="accent-gradient h-full rounded-full"
                    initial={{ width: 0 }}
                    animate={{ width: `${progressPct}%` }}
                    transition={reduced ? REDUCED_FADE_TRANSITION : SPRING_GENTLE}
                  />
                </div>
              </div>
            )}

            <ul className="mt-3.5 divide-y" style={{ borderColor: "var(--border-hairline)" }}>
              {report.items.map((item) => {
                const checked = chosenQuestions.includes(item.question);
                const badge = STATUS_STYLE[item.status];
                return (
                  <li key={item.index} className="flex items-start gap-3 py-2.5 text-xs">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleQuestion(item.question)}
                      aria-label={`Select question ${item.index + 1}`}
                      className="mt-0.5 h-4 w-4 rounded accent-[var(--accent)]"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="font-medium text-[var(--text-primary)]">
                        {item.index + 1}. {item.question}
                      </p>
                      <p className="mt-0.5" style={{ color: "var(--text-tertiary)" }}>
                        {item.reason}
                      </p>
                    </div>
                    <span
                      className="shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium"
                      style={{ backgroundColor: badge.bg, color: badge.color }}
                    >
                      {badge.label}
                    </span>
                  </li>
                );
              })}
            </ul>
          </section>
        </motion.div>
      )}

      {answers.length > 0 && (
        <div className="space-y-4">
          <div className="no-print flex items-center justify-between">
            <h3 className="text-sm font-semibold">
              Generated answers ({answers.length})
            </h3>
            <button
              type="button"
              onClick={() =>
                downloadMarkdownFile(
                  "study-bank-answers.md",
                  formatBankAnswersMarkdown(answers)
                )
              }
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-xl border px-3 text-xs font-medium hover:bg-[var(--bg-elevated)]"
              style={{ borderColor: "var(--border-hairline)" }}
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Download all (.md)</span>
            </button>
          </div>
          {answers.map((ans, idx) => (
            <StudyAnswerCard
              key={`${idx}-${ans.question}`}
              answer={ans}
              idPrefix={`bank-ans-${idx}`}
              onSelectCitation={onSelectCitation}
              onAskAnyway={onAskAnyway}
            />
          ))}
        </div>
      )}
    </div>
  );
}
