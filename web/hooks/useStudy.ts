"use client";

import { useCallback, useEffect, useState } from "react";

import {
  ApiError,
  analyzeQuestionBank,
  fetchStudyAnswer,
  generateBankAnswers,
  generateStudyFlashcards,
  generateStudyQuiz,
} from "@/lib/api";
import {
  loadFlashcardSchedule,
  reviewFlashcard,
  saveFlashcardSchedule,
} from "@/lib/spacedRepetition";
import type {
  FlashcardRating,
  FlashcardReviewState,
  QuizDifficulty,
  StudyAnswerResponse,
  StudyBankResponse,
  StudyFlashcardsResponse,
  StudyMarks,
  StudyQuizResponse,
  StudyTab,
} from "@/lib/types";

function toErrorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof Error) return err.message;
  return "Something went wrong. Please retry.";
}

export function useStudy(sessionId: string | null, selectedDocIds: string[]) {
  const [activeTab, setActiveTab] = useState<StudyTab>("answer");

  // Answer tab state
  const [answerResult, setAnswerResult] = useState<StudyAnswerResponse | null>(null);
  const [answerLoading, setAnswerLoading] = useState(false);
  const [answerError, setAnswerError] = useState<string | null>(null);

  // Question bank tab state
  const [bankReport, setBankReport] = useState<StudyBankResponse | null>(null);
  const [bankLoading, setBankLoading] = useState(false);
  const [bankError, setBankError] = useState<string | null>(null);
  const [bankAnswers, setBankAnswers] = useState<StudyAnswerResponse[]>([]);
  const [bankBatchProgress, setBankBatchProgress] = useState<{
    completed: number;
    total: number;
  } | null>(null);

  // Quiz tab state
  const [quizResult, setQuizResult] = useState<StudyQuizResponse | null>(null);
  const [quizLoading, setQuizLoading] = useState(false);
  const [quizError, setQuizError] = useState<string | null>(null);
  const [quizSelections, setQuizSelections] = useState<Record<number, number>>({});

  // Flashcards tab state + spaced repetition in localStorage
  const [flashcardsResult, setFlashcardsResult] =
    useState<StudyFlashcardsResponse | null>(null);
  const [flashcardsLoading, setFlashcardsLoading] = useState(false);
  const [flashcardsError, setFlashcardsError] = useState<string | null>(null);
  const [schedule, setSchedule] = useState<Record<string, FlashcardReviewState>>({});

  useEffect(() => {
    if (!sessionId) return;
    let active = true;
    Promise.resolve().then(() => {
      if (!active) return;
      setSchedule(loadFlashcardSchedule(sessionId));
    });
    return () => {
      active = false;
    };
  }, [sessionId]);

  const docIdsPayload = selectedDocIds.length > 0 ? selectedDocIds : undefined;

  const askStudyQuestion = useCallback(
    async (question: string, marks: StudyMarks) => {
      if (!sessionId || answerLoading) return;
      const trimmed = question.trim();
      if (trimmed.length < 3) return;
      setAnswerLoading(true);
      setAnswerError(null);
      try {
        const res = await fetchStudyAnswer(sessionId, {
          question: trimmed,
          marks,
          doc_ids: docIdsPayload,
        });
        setAnswerResult(res);
      } catch (err) {
        setAnswerError(toErrorMessage(err));
      } finally {
        setAnswerLoading(false);
      }
    },
    [sessionId, answerLoading, docIdsPayload]
  );

  const analyzeBank = useCallback(
    async (input: { text?: string; file?: File | null }) => {
      if (!sessionId || bankLoading) return;
      setBankLoading(true);
      setBankError(null);
      setBankAnswers([]);
      try {
        const res = await analyzeQuestionBank(sessionId, {
          text: input.text,
          file: input.file,
          doc_ids: docIdsPayload,
        });
        setBankReport(res);
      } catch (err) {
        setBankError(toErrorMessage(err));
      } finally {
        setBankLoading(false);
      }
    },
    [sessionId, bankLoading, docIdsPayload]
  );

  const generateSelectedBankAnswers = useCallback(
    async (questions: string[], marks: StudyMarks) => {
      if (!sessionId || questions.length === 0 || bankBatchProgress) return;
      setBankError(null);
      setBankAnswers([]);
      const total = questions.length;
      setBankBatchProgress({ completed: 0, total });
      const collected: StudyAnswerResponse[] = [];
      try {
        for (let i = 0; i < total; i += 5) {
          const batch = questions.slice(i, i + 5);
          const res = await generateBankAnswers(sessionId, {
            questions: batch,
            marks,
            doc_ids: docIdsPayload,
          });
          collected.push(...res.answers);
          setBankAnswers([...collected]);
          setBankBatchProgress({
            completed: Math.min(total, i + batch.length),
            total,
          });
        }
      } catch (err) {
        setBankError(toErrorMessage(err));
      } finally {
        setBankBatchProgress(null);
      }
    },
    [sessionId, bankBatchProgress, docIdsPayload]
  );

  const generateQuiz = useCallback(
    async (n: number, difficulty: QuizDifficulty) => {
      if (!sessionId || quizLoading) return;
      setQuizLoading(true);
      setQuizError(null);
      setQuizSelections({});
      try {
        const res = await generateStudyQuiz(sessionId, {
          n,
          difficulty,
          doc_ids: docIdsPayload,
        });
        setQuizResult(res);
      } catch (err) {
        setQuizError(toErrorMessage(err));
      } finally {
        setQuizLoading(false);
      }
    },
    [sessionId, quizLoading, docIdsPayload]
  );

  const selectQuizOption = useCallback((questionIdx: number, optionIdx: number) => {
    setQuizSelections((prev) => {
      if (questionIdx in prev) return prev;
      return { ...prev, [questionIdx]: optionIdx };
    });
  }, []);

  const generateFlashcards = useCallback(
    async (n: number) => {
      if (!sessionId || flashcardsLoading) return;
      setFlashcardsLoading(true);
      setFlashcardsError(null);
      try {
        const res = await generateStudyFlashcards(sessionId, {
          n,
          doc_ids: docIdsPayload,
        });
        setFlashcardsResult(res);
      } catch (err) {
        setFlashcardsError(toErrorMessage(err));
      } finally {
        setFlashcardsLoading(false);
      }
    },
    [sessionId, flashcardsLoading, docIdsPayload]
  );

  const rateFlashcard = useCallback(
    (cardId: string, rating: FlashcardRating) => {
      if (!sessionId) return;
      setSchedule((prev) => {
        const nextState = reviewFlashcard(prev[cardId], rating);
        const updated = { ...prev, [cardId]: nextState };
        saveFlashcardSchedule(sessionId, updated);
        return updated;
      });
    },
    [sessionId]
  );

  return {
    activeTab,
    setActiveTab,
    answerResult,
    answerLoading,
    answerError,
    askStudyQuestion,
    bankReport,
    bankLoading,
    bankError,
    bankAnswers,
    bankBatchProgress,
    analyzeBank,
    generateSelectedBankAnswers,
    quizResult,
    quizLoading,
    quizError,
    quizSelections,
    generateQuiz,
    selectQuizOption,
    flashcardsResult,
    flashcardsLoading,
    flashcardsError,
    schedule,
    generateFlashcards,
    rateFlashcard,
  };
}
