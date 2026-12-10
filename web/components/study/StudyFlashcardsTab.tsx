"use client";

import { useEffect, useMemo, useState } from "react";
import {
  BookOpen,
  ChevronLeft,
  ChevronRight,
  RotateCw,
  Sparkles,
} from "lucide-react";
import { motion, useReducedMotion } from "motion/react";

import { PRESS_TAP, REDUCED_FADE_TRANSITION, SPRING_SNAPPY } from "@/lib/motion";
import { isCardDue, previewRatingDays } from "@/lib/spacedRepetition";
import type {
  Citation,
  FlashcardRating,
  FlashcardReviewState,
  StudyFlashcardsResponse,
} from "@/lib/types";

interface StudyFlashcardsTabProps {
  hasDocuments: boolean;
  loading: boolean;
  error: string | null;
  deck: StudyFlashcardsResponse | null;
  schedule: Record<string, FlashcardReviewState>;
  onGenerate: (n: number) => Promise<void>;
  onRate: (cardId: string, rating: FlashcardRating) => void;
  onSelectCitation: (citation: Citation, index: number, layoutId: string) => void;
}

const DECK_SIZES = [5, 10, 20];

export function StudyFlashcardsTab({
  hasDocuments,
  loading,
  error,
  deck,
  schedule,
  onGenerate,
  onRate,
  onSelectCitation,
}: StudyFlashcardsTabProps) {
  const reduced = useReducedMotion();
  const [size, setSize] = useState(10);
  const [onlyDue, setOnlyDue] = useState(false);
  const [cardIndex, setCardIndex] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [nowDate, setNowDate] = useState<Date>(() => new Date(0));

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (active) setNowDate(new Date());
    });
    return () => {
      active = false;
    };
  }, []);

  const visibleCards = useMemo(() => {
    const cards = deck?.cards ?? [];
    if (!onlyDue) return cards;
    return cards.filter((c) => isCardDue(schedule[c.id], nowDate));
  }, [deck, onlyDue, schedule, nowDate]);

  const safeIndex =
    visibleCards.length > 0 ? Math.min(cardIndex, visibleCards.length - 1) : 0;
  const activeCard = visibleCards[safeIndex] ?? null;
  const activeState = activeCard ? schedule[activeCard.id] : undefined;

  const handleGenerate = async () => {
    setCardIndex(0);
    setFlipped(false);
    setNowDate(new Date());
    await onGenerate(size);
  };

  const handleRate = (rating: FlashcardRating) => {
    if (!activeCard) return;
    setNowDate(new Date());
    onRate(activeCard.id, rating);
    setFlipped(false);
    if (visibleCards.length > 1) {
      setCardIndex((prev) => (prev + 1) % visibleCards.length);
    }
  };

  const goPrev = () => {
    if (visibleCards.length === 0) return;
    setFlipped(false);
    setCardIndex((prev) => (prev - 1 + visibleCards.length) % visibleCards.length);
  };

  const goNext = () => {
    if (visibleCards.length === 0) return;
    setFlipped(false);
    setCardIndex((prev) => (prev + 1) % visibleCards.length);
  };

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
        <div>
          <h2 className="text-sm font-semibold">Spaced-repetition flashcards</h2>
          <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
            1, 3, 7, and 14-day review intervals saved locally in your browser.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label="Flashcard deck size"
            className="inline-flex rounded-xl border p-1"
            style={{
              backgroundColor: "var(--bg-elevated)",
              borderColor: "var(--border-hairline)",
            }}
          >
            {DECK_SIZES.map((n) => (
              <button
                key={n}
                type="button"
                onClick={() => setSize(n)}
                className="min-h-[32px] rounded-lg px-2.5 text-xs font-medium transition"
                style={
                  size === n
                    ? {
                        backgroundColor: "var(--bg-surface-solid)",
                        color: "var(--text-primary)",
                        boxShadow: "var(--shadow-sm)",
                      }
                    : { color: "var(--text-secondary)" }
                }
              >
                {n} cards
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => {
              setNowDate(new Date());
              setOnlyDue((prev) => !prev);
              setCardIndex(0);
              setFlipped(false);
            }}
            aria-pressed={onlyDue}
            className="min-h-[36px] rounded-xl border px-3 text-xs font-medium transition"
            style={{
              borderColor: onlyDue ? "var(--accent)" : "var(--border-hairline)",
              backgroundColor: onlyDue ? "var(--accent-soft)" : "transparent",
              color: onlyDue ? "var(--accent)" : "var(--text-secondary)",
            }}
          >
            Due only
          </button>

          <motion.button
            type="button"
            whileTap={reduced ? undefined : PRESS_TAP}
            disabled={!hasDocuments || loading}
            onClick={() => void handleGenerate()}
            className="accent-gradient inline-flex min-h-[38px] items-center gap-1.5 rounded-xl px-4 text-xs font-medium text-white disabled:opacity-50"
          >
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{loading ? "Building deck..." : "Generate cards"}</span>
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
          className="space-y-3 rounded-2xl border p-6"
          style={{
            backgroundColor: "var(--bg-surface-solid)",
            borderColor: "var(--border-hairline)",
          }}
        >
          <div className="skeleton-shimmer h-6 w-2/3 rounded-lg" />
          <div className="skeleton-shimmer h-36 w-full rounded-2xl" />
        </div>
      )}

      {!loading && deck && visibleCards.length === 0 && (
        <div
          className="rounded-2xl border p-6 text-center text-sm"
          style={{
            backgroundColor: "var(--bg-surface-solid)",
            borderColor: "var(--border-hairline)",
            color: "var(--text-secondary)",
          }}
        >
          {onlyDue
            ? "All generated cards are caught up for now. Switch off Due only to review them again."
            : "No citation-verified flashcards could be created from the selected notes."}
        </div>
      )}

      {!loading && activeCard && (
        <div className="space-y-4">
          <div className="flex items-center justify-between text-xs" style={{ color: "var(--text-secondary)" }}>
            <span>
              Card {safeIndex + 1} of {visibleCards.length}
              {activeState && (
                <> · Next interval: {activeState.intervalDays}d</>
              )}
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={goPrev}
                aria-label="Previous flashcard"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border hover:bg-[var(--bg-elevated)]"
                style={{ borderColor: "var(--border-hairline)" }}
              >
                <ChevronLeft className="h-4 w-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={goNext}
                aria-label="Next flashcard"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border hover:bg-[var(--bg-elevated)]"
                style={{ borderColor: "var(--border-hairline)" }}
              >
                <ChevronRight className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>

          <div style={{ perspective: 1200 }}>
            <motion.div
              role="button"
              tabIndex={0}
              aria-label={flipped ? "Show flashcard question" : "Reveal flashcard answer"}
              onClick={() => setFlipped((f) => !f)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  setFlipped((f) => !f);
                }
              }}
              animate={reduced ? { opacity: 1 } : { rotateY: flipped ? 180 : 0 }}
              transition={reduced ? REDUCED_FADE_TRANSITION : SPRING_SNAPPY}
              style={{
                transformStyle: reduced ? undefined : "preserve-3d",
              }}
              className="relative min-h-[240px] w-full cursor-pointer rounded-3xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
            >
              {(!flipped || !reduced) && (
                <div
                  className="flex min-h-[240px] w-full flex-col justify-between rounded-3xl border p-6 sm:p-8"
                  style={{
                    backfaceVisibility: "hidden",
                    backgroundColor: "var(--bg-surface-solid)",
                    borderColor: "var(--border-hairline)",
                    boxShadow: "var(--shadow-md)",
                  }}
                >
                  <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider" style={{ color: "var(--text-tertiary)" }}>
                    <span>Prompt</span>
                    <span className="inline-flex items-center gap-1">
                      <RotateCw className="h-3 w-3" aria-hidden="true" />
                      Tap to flip
                    </span>
                  </div>
                  <p className="my-auto text-center text-base font-semibold leading-snug sm:text-lg">
                    {activeCard.question}
                  </p>
                  <span className="text-center text-xs" style={{ color: "var(--text-tertiary)" }}>
                    Space / Click to reveal answer
                  </span>
                </div>
              )}

              {(flipped || !reduced) && (
                <div
                  className={`${
                    reduced ? "" : "absolute inset-0"
                  } flex min-h-[240px] w-full flex-col justify-between rounded-3xl border p-6 sm:p-8`}
                  style={{
                    backfaceVisibility: "hidden",
                    transform: reduced ? undefined : "rotateY(180deg)",
                    backgroundColor: "var(--bg-surface-solid)",
                    borderColor: "var(--border-strong)",
                    boxShadow: "var(--shadow-md)",
                  }}
                >
                  <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider" style={{ color: "var(--accent)" }}>
                    <span>Verified answer</span>
                    <span className="inline-flex items-center gap-1" style={{ color: "var(--text-tertiary)" }}>
                      <RotateCw className="h-3 w-3" aria-hidden="true" />
                      Tap to flip back
                    </span>
                  </div>
                  <p className="my-auto text-sm leading-relaxed sm:text-base">
                    {activeCard.answer}
                  </p>
                  <div
                    className="flex flex-wrap items-center gap-1.5 pt-2"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {activeCard.citations.map((cit, cIdx) => {
                      const layoutId = `card-${activeCard.id}-${cIdx}-${cit.chunk_id}`;
                      return (
                        <button
                          key={cit.chunk_id}
                          type="button"
                          onClick={() => onSelectCitation(cit, cIdx, layoutId)}
                          className="inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium hover:bg-[var(--bg-elevated)]"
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
                </div>
              )}
            </motion.div>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-2.5">
            {(["again", "good", "easy"] as const).map((rating) => {
              const days = previewRatingDays(activeState, rating);
              return (
                <motion.button
                  key={rating}
                  type="button"
                  whileTap={reduced ? undefined : PRESS_TAP}
                  onClick={() => handleRate(rating)}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border px-4 text-xs font-medium capitalize transition hover:bg-[var(--bg-elevated)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                  style={{
                    borderColor: "var(--border-hairline)",
                    backgroundColor: "var(--bg-surface-solid)",
                  }}
                >
                  <span>{rating}</span>
                  <span style={{ color: "var(--text-tertiary)" }}>({days}d)</span>
                </motion.button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
