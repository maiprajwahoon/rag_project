"use client";

import { BookOpen, GraduationCap, Layers, ListChecks, Menu, Sparkles } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";

import { useStudy } from "@/hooks/useStudy";
import { PRESS_TAP, REDUCED_FADE_TRANSITION, SPRING_SNAPPY } from "@/lib/motion";
import type { Citation, StudyTab, ThemePreference } from "@/lib/types";

import { ThemeToggle } from "../ThemeToggle";
import { StudyAnswerTab } from "./StudyAnswerTab";
import { StudyBankTab } from "./StudyBankTab";
import { StudyFlashcardsTab } from "./StudyFlashcardsTab";
import { StudyQuizTab } from "./StudyQuizTab";

const TABS: { id: StudyTab; label: string; icon: typeof GraduationCap }[] = [
  { id: "answer", label: "Answer", icon: GraduationCap },
  { id: "bank", label: "Question bank", icon: ListChecks },
  { id: "quiz", label: "Quiz", icon: Sparkles },
  { id: "flashcards", label: "Flashcards", icon: Layers },
];

interface StudyWorkspaceProps {
  sessionId: string | null;
  hasDocuments: boolean;
  selectedDocIds: string[];
  themePreference: ThemePreference;
  onCycleTheme: () => void;
  onOpenMobileSidebar: () => void;
  onSelectCitation: (citation: Citation, index: number, layoutId: string) => void;
  onAskAnyway: (question: string) => void;
}

export function StudyWorkspace({
  sessionId,
  hasDocuments,
  selectedDocIds,
  themePreference,
  onCycleTheme,
  onOpenMobileSidebar,
  onSelectCitation,
  onAskAnyway,
}: StudyWorkspaceProps) {
  const reduced = useReducedMotion();
  const study = useStudy(sessionId, selectedDocIds);

  return (
    <main className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
      <header
        className="glass-surface no-print sticky top-0 z-20 flex h-14 shrink-0 items-center justify-between border-b px-4 sm:px-6"
        style={{ borderColor: "var(--border-hairline)" }}
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <button
            type="button"
            onClick={onOpenMobileSidebar}
            aria-label="Open sidebar"
            className="inline-flex h-10 w-10 items-center justify-center rounded-xl transition hover:bg-[var(--bg-elevated)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] lg:hidden"
          >
            <Menu className="h-5 w-5" aria-hidden="true" />
          </button>
          <div className="min-w-0">
            <h1 className="truncate text-sm font-semibold tracking-tight">
              Study Assistant
            </h1>
            <p className="text-[11px]" style={{ color: "var(--text-tertiary)" }}>
              Grounded strictly in your uploaded notes
              {selectedDocIds.length > 0 && ` · ${selectedDocIds.length} doc filter`}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <ThemeToggle preference={themePreference} onCycle={onCycleTheme} />
        </div>
      </header>

      <div className="flex-1 overflow-y-auto px-4 py-6 sm:px-8">
        <div className="mx-auto max-w-3xl space-y-6">
          <div
            role="tablist"
            aria-label="Study tools"
            className="no-print flex flex-wrap gap-1 rounded-2xl border p-1.5"
            style={{
              backgroundColor: "var(--bg-elevated)",
              borderColor: "var(--border-hairline)",
            }}
          >
            {TABS.map(({ id, label, icon: Icon }) => {
              const active = study.activeTab === id;
              return (
                <motion.button
                  key={id}
                  role="tab"
                  type="button"
                  aria-selected={active}
                  whileTap={reduced ? undefined : PRESS_TAP}
                  onClick={() => study.setActiveTab(id)}
                  className="relative inline-flex min-h-[38px] flex-1 items-center justify-center gap-1.5 rounded-xl px-3 text-xs font-medium whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                  style={{
                    color: active ? "var(--text-primary)" : "var(--text-secondary)",
                  }}
                >
                  {active && (
                    <motion.span
                      layoutId="study-tab-pill"
                      transition={reduced ? REDUCED_FADE_TRANSITION : SPRING_SNAPPY}
                      className="absolute inset-0 rounded-xl"
                      style={{
                        backgroundColor: "var(--bg-surface-solid)",
                        boxShadow: "var(--shadow-sm)",
                      }}
                    />
                  )}
                  <Icon className="relative z-10 h-3.5 w-3.5" aria-hidden="true" />
                  <span className="relative z-10">{label}</span>
                </motion.button>
              );
            })}
          </div>

          {!hasDocuments && (
            <div
              className="no-print flex items-center gap-3 rounded-2xl border p-4 text-xs"
              style={{
                backgroundColor: "var(--bg-surface-solid)",
                borderColor: "var(--border-hairline)",
                color: "var(--text-secondary)",
              }}
            >
              <BookOpen className="h-4 w-4 shrink-0 text-[var(--accent)]" aria-hidden="true" />
              <span>
                Upload lecture notes, slides, or PDFs in the sidebar to enable
                exam answers, question-bank analysis, quizzes, and flashcards.
              </span>
            </div>
          )}

          {study.activeTab === "answer" && (
            <StudyAnswerTab
              hasDocuments={hasDocuments}
              loading={study.answerLoading}
              error={study.answerError}
              result={study.answerResult}
              onAsk={study.askStudyQuestion}
              onSelectCitation={onSelectCitation}
              onAskAnyway={onAskAnyway}
            />
          )}

          {study.activeTab === "bank" && (
            <StudyBankTab
              hasDocuments={hasDocuments}
              loading={study.bankLoading}
              error={study.bankError}
              report={study.bankReport}
              answers={study.bankAnswers}
              batchProgress={study.bankBatchProgress}
              onAnalyze={study.analyzeBank}
              onGenerateBatch={study.generateSelectedBankAnswers}
              onAskAnyway={onAskAnyway}
              onSelectCitation={onSelectCitation}
            />
          )}

          {study.activeTab === "quiz" && (
            <StudyQuizTab
              hasDocuments={hasDocuments}
              loading={study.quizLoading}
              error={study.quizError}
              quiz={study.quizResult}
              selections={study.quizSelections}
              onGenerate={study.generateQuiz}
              onSelectOption={study.selectQuizOption}
              onSelectCitation={onSelectCitation}
            />
          )}

          {study.activeTab === "flashcards" && (
            <StudyFlashcardsTab
              hasDocuments={hasDocuments}
              loading={study.flashcardsLoading}
              error={study.flashcardsError}
              deck={study.flashcardsResult}
              schedule={study.schedule}
              onGenerate={study.generateFlashcards}
              onRate={study.rateFlashcard}
              onSelectCitation={onSelectCitation}
            />
          )}
        </div>
      </div>
    </main>
  );
}
