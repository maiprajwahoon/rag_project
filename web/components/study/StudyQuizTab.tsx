"use client";

import { useState } from "react";
import { BookOpen, CheckCircle2, ShieldCheck, Sparkles, XCircle } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";

import { PRESS_TAP, REDUCED_FADE_TRANSITION, SPRING_GENTLE, SPRING_SNAPPY } from "@/lib/motion";
import type { Citation, QuizDifficulty, StudyQuizResponse } from "@/lib/types";

interface StudyQuizTabProps {
  hasDocuments: boolean;
  loading: boolean;
  error: string | null;
  quiz: StudyQuizResponse | null;
  selections: Record<number, number>;
  onGenerate: (n: number, difficulty: QuizDifficulty) => Promise<void>;
  onSelectOption: (questionIdx: number, optionIdx: number) => void;
  onSelectCitation: (citation: Citation, index: number, layoutId: string) => void;
}

const DIFFICULTIES: QuizDifficulty[] = ["easy", "medium", "hard"];
const COUNTS = [3, 5, 10];

export function StudyQuizTab({
  hasDocuments,
  loading,
  error,
  quiz,
  selections,
  onGenerate,
  onSelectOption,
  onSelectCitation,
}: StudyQuizTabProps) {
  const reduced = useReducedMotion();
  const [count, setCount] = useState(5);
  const [difficulty, setDifficulty] = useState<QuizDifficulty>("medium");

  const total = quiz?.questions.length ?? 0;
  const answeredCount = quiz
    ? quiz.questions.filter((_, idx) => idx in selections).length
    : 0;
  const correctCount = quiz
    ? quiz.questions.filter((q, idx) => selections[idx] === q.correct_index).length
    : 0;

  const radius = 26;
  const circumference = 2 * Math.PI * radius;
  const scoreRatio = total > 0 ? correctCount / total : 0;
  const dashOffset = circumference * (1 - scoreRatio);

  return (
    <div className="space-y-5">
      <div
        className="no-print flex flex-wrap items-center justify-between gap-3 rounded-2xl border p-4 sm:p-5"
        style={{
          backgroundColor: "var(--bg-surface-solid)",
          borderColor: "var(--border-hairline)",
          boxShadow: "var(--shadow-sm)",
        }}
      >
        <div className="flex flex-wrap items-center gap-3">
          <div>
            <h2 className="text-sm font-semibold">Practice quiz</h2>
            <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
              Every answer key is verified against your cited notes before display.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label="Number of questions"
            className="inline-flex rounded-xl border p-1"
            style={{
              backgroundColor: "var(--bg-elevated)",
              borderColor: "var(--border-hairline)",
            }}
          >
            {COUNTS.map((n) => (
              <button
                key={n}
                type="button"
                onClick={() => setCount(n)}
                className="min-h-[32px] rounded-lg px-2.5 text-xs font-medium transition"
                style={
                  count === n
                    ? {
                        backgroundColor: "var(--bg-surface-solid)",
                        color: "var(--text-primary)",
                        boxShadow: "var(--shadow-sm)",
                      }
                    : { color: "var(--text-secondary)" }
                }
              >
                {n} Qs
              </button>
            ))}
          </div>

          <div
            role="group"
            aria-label="Quiz difficulty"
            className="inline-flex rounded-xl border p-1"
            style={{
              backgroundColor: "var(--bg-elevated)",
              borderColor: "var(--border-hairline)",
            }}
          >
            {DIFFICULTIES.map((diff) => (
              <button
                key={diff}
                type="button"
                onClick={() => setDifficulty(diff)}
                className="min-h-[32px] rounded-lg px-2.5 text-xs font-medium capitalize transition"
                style={
                  difficulty === diff
                    ? {
                        backgroundColor: "var(--bg-surface-solid)",
                        color: "var(--text-primary)",
                        boxShadow: "var(--shadow-sm)",
                      }
                    : { color: "var(--text-secondary)" }
                }
              >
                {diff}
              </button>
            ))}
          </div>

          <motion.button
            type="button"
            whileTap={reduced ? undefined : PRESS_TAP}
            disabled={!hasDocuments || loading}
            onClick={() => void onGenerate(count, difficulty)}
            className="accent-gradient inline-flex min-h-[38px] items-center gap-1.5 rounded-xl px-4 text-xs font-medium text-white disabled:opacity-50"
          >
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{loading ? "Generating..." : "Generate quiz"}</span>
          </motion.button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-2xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-500"
        >
          {error}
        </div>
      )}

      {loading && (
        <div
          className="space-y-3 rounded-2xl border p-5"
          style={{
            backgroundColor: "var(--bg-surface-solid)",
            borderColor: "var(--border-hairline)",
          }}
        >
          <div className="skeleton-shimmer h-5 w-1/2 rounded-lg" />
          <div className="skeleton-shimmer h-10 w-full rounded-xl" />
          <div className="skeleton-shimmer h-10 w-full rounded-xl" />
        </div>
      )}

      {!loading && quiz && (
        <motion.div
          initial={reduced ? { opacity: 0 } : { opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={reduced ? REDUCED_FADE_TRANSITION : SPRING_GENTLE}
          className="space-y-4"
        >
          <div
            className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border p-4"
            style={{
              backgroundColor: "var(--bg-surface-solid)",
              borderColor: "var(--border-hairline)",
            }}
          >
            <div className="flex items-center gap-4">
              <div className="relative flex h-16 w-16 items-center justify-center">
                <svg className="h-16 w-16 -rotate-90" viewBox="0 0 64 64" aria-hidden="true">
                  <circle
                    cx="32"
                    cy="32"
                    r={radius}
                    fill="none"
                    stroke="var(--border-hairline)"
                    strokeWidth="5"
                  />
                  <motion.circle
                    cx="32"
                    cy="32"
                    r={radius}
                    fill="none"
                    stroke="var(--accent)"
                    strokeWidth="5"
                    strokeLinecap="round"
                    strokeDasharray={circumference}
                    initial={{ strokeDashoffset: circumference }}
                    animate={{ strokeDashoffset: dashOffset }}
                    transition={reduced ? REDUCED_FADE_TRANSITION : SPRING_GENTLE}
                  />
                </svg>
                <span className="absolute text-xs font-semibold">
                  {correctCount}/{total}
                </span>
              </div>
              <div>
                <p className="text-sm font-semibold">
                  {answeredCount === total && total > 0
                    ? `Quiz complete: ${correctCount} of ${total} correct`
                    : `${answeredCount} of ${total} answered`}
                </p>
                <p className="text-xs capitalize" style={{ color: "var(--text-secondary)" }}>
                  Difficulty: {quiz.difficulty}
                </p>
              </div>
            </div>

            {quiz.dropped > 0 && (
              <span
                className="inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs"
                style={{
                  borderColor: "var(--border-hairline)",
                  backgroundColor: "var(--bg-elevated)",
                  color: "var(--text-secondary)",
                }}
              >
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-500" aria-hidden="true" />
                {quiz.dropped} unverified {quiz.dropped === 1 ? "item" : "items"} filtered out
              </span>
            )}
          </div>

          {quiz.questions.length === 0 ? (
            <div
              className="rounded-2xl border p-6 text-center text-sm"
              style={{
                backgroundColor: "var(--bg-surface-solid)",
                borderColor: "var(--border-hairline)",
                color: "var(--text-secondary)",
              }}
            >
              No quiz questions passed verification against your current notes. Try
              uploading more detailed material.
            </div>
          ) : (
            quiz.questions.map((q, qIdx) => {
              const selected = selections[qIdx];
              const isAnswered = selected !== undefined;
              return (
                <div
                  key={qIdx}
                  className="rounded-2xl border p-4 sm:p-5"
                  style={{
                    backgroundColor: "var(--bg-surface-solid)",
                    borderColor: "var(--border-hairline)",
                  }}
                >
                  <p className="text-sm font-semibold">
                    {qIdx + 1}. {q.question}
                  </p>
                  <div className="mt-3 grid gap-2 sm:grid-cols-2">
                    {q.options.map((opt, optIdx) => {
                      const isCorrect = optIdx === q.correct_index;
                      const isChosen = selected === optIdx;
                      let border = "var(--border-hairline)";
                      let bg = "var(--bg-elevated)";
                      if (isAnswered) {
                        if (isCorrect) {
                          border = "rgba(16, 185, 129, 0.55)";
                          bg = "rgba(16, 185, 129, 0.12)";
                        } else if (isChosen) {
                          border = "rgba(244, 63, 94, 0.55)";
                          bg = "rgba(244, 63, 94, 0.12)";
                        }
                      }
                      return (
                        <motion.button
                          key={optIdx}
                          type="button"
                          whileTap={reduced || isAnswered ? undefined : PRESS_TAP}
                          animate={{ scale: 1 }}
                          transition={reduced ? REDUCED_FADE_TRANSITION : SPRING_SNAPPY}
                          disabled={isAnswered}
                          onClick={() => onSelectOption(qIdx, optIdx)}
                          className="flex min-h-[42px] items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-xs transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                          style={{ borderColor: border, backgroundColor: bg }}
                        >
                          <span>{opt}</span>
                          {isAnswered && isCorrect && (
                            <CheckCircle2
                              className="h-4 w-4 shrink-0 text-emerald-500"
                              aria-hidden="true"
                            />
                          )}
                          {isAnswered && isChosen && !isCorrect && (
                            <XCircle
                              className="h-4 w-4 shrink-0 text-rose-500"
                              aria-hidden="true"
                            />
                          )}
                        </motion.button>
                      );
                    })}
                  </div>

                  {isAnswered && (
                    <motion.div
                      initial={reduced ? { opacity: 0 } : { opacity: 0, y: 4 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={reduced ? REDUCED_FADE_TRANSITION : SPRING_GENTLE}
                      className="mt-3 space-y-2 rounded-xl border p-3 text-xs"
                      style={{
                        borderColor: "var(--border-hairline)",
                        backgroundColor: "var(--bg-elevated)",
                      }}
                    >
                      <p className="leading-relaxed">{q.explanation}</p>
                      <div className="flex flex-wrap gap-1.5">
                        {q.citations.map((cit, cIdx) => {
                          const layoutId = `quiz-${qIdx}-${cIdx}-${cit.chunk_id}`;
                          return (
                            <button
                              key={cit.chunk_id}
                              type="button"
                              onClick={() => onSelectCitation(cit, cIdx, layoutId)}
                              className="inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium hover:bg-[var(--bg-surface-solid)]"
                              style={{ borderColor: "var(--border-hairline)" }}
                            >
                              <BookOpen
                                className="h-3 w-3 text-[var(--accent)]"
                                aria-hidden="true"
                              />
                              <span>
                                [{cIdx + 1}] {cit.source_path}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </motion.div>
                  )}
                </div>
              );
            })
          )}
        </motion.div>
      )}
    </div>
  );
}
