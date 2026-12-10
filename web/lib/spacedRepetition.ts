import type {
  FlashcardRating,
  FlashcardReviewState,
} from "./types";

export const SPACED_INTERVALS_DAYS = [1, 3, 7, 14] as const;

const DAY_MS = 24 * 60 * 60 * 1000;
const STORAGE_PREFIX = "docchat.flashcards.v1.";

export function computeNextIntervalIndex(
  current: FlashcardReviewState | undefined,
  rating: FlashcardRating
): number {
  if (rating === "again") return 0;
  const maxIndex = SPACED_INTERVALS_DAYS.length - 1;
  if (!current) {
    return rating === "easy" ? Math.min(2, maxIndex) : 1;
  }
  const step = rating === "easy" ? 2 : 1;
  return Math.min(current.intervalIndex + step, maxIndex);
}

export function reviewFlashcard(
  current: FlashcardReviewState | undefined,
  rating: FlashcardRating,
  now: Date = new Date()
): FlashcardReviewState {
  const intervalIndex = computeNextIntervalIndex(current, rating);
  const intervalDays = SPACED_INTERVALS_DAYS[intervalIndex];
  const dueAt = new Date(now.getTime() + intervalDays * DAY_MS).toISOString();
  return {
    intervalIndex,
    intervalDays,
    dueAt,
    lastRating: rating,
    reps: (current?.reps ?? 0) + 1,
  };
}

export function isCardDue(
  state: FlashcardReviewState | undefined,
  now: Date = new Date()
): boolean {
  if (!state) return true;
  const dueMs = Date.parse(state.dueAt);
  if (Number.isNaN(dueMs)) return true;
  return dueMs <= now.getTime();
}

export function previewRatingDays(
  current: FlashcardReviewState | undefined,
  rating: FlashcardRating
): number {
  return SPACED_INTERVALS_DAYS[computeNextIntervalIndex(current, rating)];
}

export function loadFlashcardSchedule(
  sessionId: string
): Record<string, FlashcardReviewState> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(`${STORAGE_PREFIX}${sessionId}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, FlashcardReviewState>;
    }
  } catch {
    // Ignore invalid storage entries
  }
  return {};
}

export function saveFlashcardSchedule(
  sessionId: string,
  schedule: Record<string, FlashcardReviewState>
): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      `${STORAGE_PREFIX}${sessionId}`,
      JSON.stringify(schedule)
    );
  } catch {
    // Ignore storage quota / private mode issues
  }
}
