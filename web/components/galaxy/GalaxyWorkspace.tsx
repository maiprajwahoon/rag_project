"use client";

import { useEffect, useMemo, useState } from "react";
import {
  Compass,
  ExternalLink,
  Info,
  Loader2,
  Menu,
  Mic,
  MicOff,
  Pause,
  Play,
  RotateCcw,
  Search,
  SkipForward,
  Square,
  Upload,
  X,
} from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";

import type { ThinkingPhase } from "@/hooks/useChat";
import { useSpeechInput } from "@/hooks/useSpeechInput";
import { fetchIdeaGalaxy } from "@/lib/api";
import { formatCitationChipLabel, getCleanHeadingPath } from "@/lib/citationLabel";
import { EXAMPLE_QUESTIONS } from "@/lib/constants";
import { PANEL_TRANSITION, REDUCED_FADE_TRANSITION } from "@/lib/motion";
import { TEXTURE_CREDITS } from "@/lib/planetTextures";
import type {
  Citation,
  Conversation,
  GalaxyResponse,
  GalaxyStar,
  ReplayTrace,
  StoredMessage,
} from "@/lib/types";

import { MessageBubble } from "../MessageBubble";
import { GalaxyCanvas, type ReplayHighlightState } from "./GalaxyCanvas";

interface GalaxyWorkspaceProps {
  sessionId: string | null;
  hasDocuments: boolean;
  documentsKey?: string;
  selectedDocIds: string[];
  activeConversation: Conversation | null;
  isSending?: boolean;
  thinkingPhase?: ThinkingPhase;
  isColdStart?: boolean;
  activeCitationLayoutId?: string | null;
  paused?: boolean;
  onOpenMobileSidebar: () => void;
  onSendQuestion?: (question: string) => void;
  onStopStreaming?: () => void;
  onRetryLast?: () => void;
  onClearAnswer?: () => void;
  onSelectCitation: (
    citation: Citation,
    index: number,
    layoutId: string,
    answerText?: string,
    autoOpenSource?: boolean
  ) => void;
}

function starToCitation(star: GalaxyStar): Citation {
  return {
    chunk_id: star.chunk_id,
    source_path: star.filename,
    heading_path: star.heading_path,
    text: star.text,
    score: star.score ?? undefined,
    retrieval_score: star.score ?? undefined,
    page_number: star.page_number ?? null,
    char_start: star.char_start ?? null,
    char_end: star.char_end ?? null,
  };
}

export function GalaxyWorkspace({
  sessionId,
  hasDocuments,
  documentsKey = "",
  selectedDocIds,
  activeConversation,
  isSending = false,
  isColdStart = false,
  activeCitationLayoutId = null,
  paused = false,
  onOpenMobileSidebar,
  onSendQuestion,
  onStopStreaming,
  onRetryLast,
  onClearAnswer,
  onSelectCitation,
}: GalaxyWorkspaceProps) {
  const hookReduced = Boolean(useReducedMotion());
  const reduced =
    hookReduced ||
    (typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      Boolean(window.matchMedia("(prefers-reduced-motion: reduce)")?.matches));
  const [data, setData] = useState<GalaxyResponse | null>(null);
  const [loadedKey, setLoadedKey] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [queryInput, setQueryInput] = useState("");
  const speech = useSpeechInput();
  const [filterDocId, setFilterDocId] = useState<string>("");
  const [hoveredStarId, setHoveredStarId] = useState<string | null>(null);
  const [manualFocusedStarId, setManualFocusedStarId] = useState<string | null>(null);
  const [focusedDocId, setFocusedDocId] = useState<string | null>(null);
  const [resetSignal, setResetSignal] = useState(0);
  const [showAbout, setShowAbout] = useState(false);
  const [replay, setReplay] = useState<{
    messageId: string;
    trace: ReplayTrace;
    stepIndex: number;
    paused: boolean;
  } | null>(null);

  const effectiveDocIds = useMemo(() => {
    if (filterDocId) return [filterDocId];
    return selectedDocIds.length > 0 ? selectedDocIds : undefined;
  }, [filterDocId, selectedDocIds]);

  const desiredKey =
    sessionId && hasDocuments
      ? `${sessionId}|${documentsKey}|${(effectiveDocIds ?? []).join(",")}`
      : "";
  const loading = Boolean(desiredKey) && loadedKey !== desiredKey && !error;

  useEffect(() => {
    if (!sessionId || !hasDocuments) {
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    const requestKey = `${sessionId}|${documentsKey}|${(effectiveDocIds ?? []).join(",")}`;

    fetchIdeaGalaxy(sessionId, {
      docIds: effectiveDocIds,
      signal: controller.signal,
    })
      .then((res) => {
        if (cancelled) return;
        setData(res);
        setError(null);
        setLoadedKey(requestKey);
      })
      .catch((err) => {
        if (cancelled || (err instanceof DOMException && err.name === "AbortError")) {
          return;
        }
        setLoadedKey(requestKey);
        setError(err instanceof Error ? err.message : "Failed to load Idea Galaxy.");
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [sessionId, hasDocuments, documentsKey, effectiveDocIds]);

  const activeData = hasDocuments ? data : null;

  // Latest question + cited assistant answer in the active session
  const { latestUserQuestion, latestAssistant } = useMemo(() => {
    const msgs = activeConversation?.messages ?? [];
    let lastUser = null;
    let lastAsst = null;
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (!lastAsst && msgs[i].role === "assistant") {
        lastAsst = msgs[i];
      }
      if (!lastUser && msgs[i].role === "user") {
        lastUser = msgs[i];
        break;
      }
    }
    return { latestUserQuestion: lastUser, latestAssistant: lastAsst };
  }, [activeConversation]);

  const hasActiveRetrieval = Boolean(latestAssistant || isSending);

  // Rank citations strictly by retrieval score (descending) so lit stars and side panel match
  const rankedCitations = useMemo(() => {
    if (!latestAssistant || latestAssistant.refused || latestAssistant.error) {
      return [];
    }
    const cits = [...(latestAssistant.citations ?? [])];
    cits.sort((a, b) => {
      const ra = a.retrieval_rank ?? Number.MAX_SAFE_INTEGER;
      const rb = b.retrieval_rank ?? Number.MAX_SAFE_INTEGER;
      if (ra !== rb) return ra - rb;
      const sa = a.retrieval_score ?? -Infinity;
      const sb = b.retrieval_score ?? -Infinity;
      return sb - sa;
    });
    return cits;
  }, [latestAssistant]);

  const litRankByChunkId = useMemo(() => {
    const map: Record<string, number> = {};
    rankedCitations.forEach((cit, idx) => {
      if (!(cit.chunk_id in map)) {
        map[cit.chunk_id] = idx + 1;
      }
    });
    return map;
  }, [rankedCitations]);

  // Auto-fly target: best-matching retrieved chunk star unless user picked a specific star
  const autoBestStarId = useMemo(() => {
    if (!activeData || rankedCitations.length === 0) return null;
    const bestChunkId = rankedCitations[0].chunk_id;
    const star = activeData.stars.find((s) => s.chunk_id === bestChunkId);
    return star ? star.star_id : null;
  }, [activeData, rankedCitations]);

  const focusedStarId = manualFocusedStarId ?? autoBestStarId;

  const starByChunkId = useMemo(() => {
    const map = new Map<string, GalaxyStar>();
    for (const s of activeData?.stars ?? []) {
      map.set(s.chunk_id, s);
    }
    return map;
  }, [activeData]);

  const displayedChunks = useMemo(() => {
    if (!activeData) return [];
    return activeData.stars.slice(0, 60);
  }, [activeData]);

  // Planet detail card opens ONLY on hover or explicit planet selection
  const activeStar = useMemo(() => {
    if (!activeData) return null;
    const id = hoveredStarId ?? manualFocusedStarId;
    return id ? activeData.stars.find((s) => s.star_id === id) ?? null : null;
  }, [activeData, hoveredStarId, manualFocusedStarId]);

  const activeStarCleanHeading = activeStar
    ? getCleanHeadingPath(activeStar.heading_path, activeStar.page_number)
    : null;

  const handleSubmitQuery = (e: React.FormEvent) => {
    e.preventDefault();
    speech.stop();
    const trimmed = queryInput.trim();
    if (!trimmed || isSending) return;
    setManualFocusedStarId(null);
    setReplay(null);
    onSendQuestion?.(trimmed);
  };

  const handleClearRetrieval = () => {
    speech.stop();
    setQueryInput("");
    setManualFocusedStarId(null);
    setFocusedDocId(null);
    setHoveredStarId(null);
    setReplay(null);
    setResetSignal((n) => n + 1);
    onClearAnswer?.();
  };

  const activeReplay =
    replay && !isSending && latestAssistant?.id === replay.messageId
      ? replay
      : null;

  const replayStage = activeReplay
    ? activeReplay.trace.stages[activeReplay.stepIndex] ?? null
    : null;

  const droppedByStage = useMemo(() => {
    if (!activeReplay || !replayStage) return [];
    const prevStage =
      activeReplay.stepIndex > 0
        ? activeReplay.trace.stages[activeReplay.stepIndex - 1]
        : null;
    const allIds = Array.from(
      new Set(
        (activeReplay.trace.stages[0]?.candidates ?? []).map((c) => c.chunk_id)
      )
    );
    const stageSet = new Set(replayStage.candidates.map((c) => c.chunk_id));
    if (replayStage.id === "candidates" || replayStage.id === "fusion") {
      return [];
    }
    const pool =
      replayStage.id === "cited"
        ? allIds
        : prevStage
          ? prevStage.candidates.map((c) => c.chunk_id)
          : allIds;
    return pool.filter((id) => !stageSet.has(id));
  }, [activeReplay, replayStage]);

  const replayOverride = useMemo<ReplayHighlightState | null>(() => {
    if (!activeReplay || !replayStage) return null;
    const stageIds = replayStage.candidates.map((c) => c.chunk_id);
    const focusChunkId = replayStage.candidates[0]?.chunk_id ?? null;

    if (replayStage.id === "candidates" || replayStage.id === "fusion") {
      return {
        candidateChunkIds: stageIds,
        mutedChunkIds: [],
        litChunkIds: [],
        focusChunkId,
        cameraRadius: 19,
      };
    }

    if (replayStage.id === "rerank" || replayStage.id === "context") {
      return {
        candidateChunkIds: stageIds,
        mutedChunkIds: droppedByStage,
        litChunkIds: [],
        focusChunkId,
        cameraRadius: 15,
      };
    }

    return {
      candidateChunkIds: [],
      mutedChunkIds: droppedByStage,
      litChunkIds: stageIds,
      focusChunkId,
      cameraRadius: 11.5,
    };
  }, [activeReplay, replayStage, droppedByStage]);

  useEffect(() => {
    if (!activeReplay || activeReplay.paused || reduced) return;
    const totalStages = activeReplay.trace.stages.length;
    if (totalStages === 0) return;
    const stepMs = Math.max(900, Math.round(6000 / totalStages));
    const timer = window.setTimeout(() => {
      setReplay((prev) => {
        if (!prev || prev.messageId !== activeReplay.messageId) return prev;
        if (prev.stepIndex + 1 >= prev.trace.stages.length) {
          return null;
        }
        return { ...prev, stepIndex: prev.stepIndex + 1 };
      });
    }, stepMs);
    return () => window.clearTimeout(timer);
  }, [activeReplay, reduced]);

  const startReplay = (msg: StoredMessage) => {
    if (!msg.replayTrace || msg.replayTrace.stages.length === 0) return;
    setManualFocusedStarId(null);
    setFocusedDocId(null);
    setReplay({
      messageId: msg.id,
      trace: msg.replayTrace,
      stepIndex: 0,
      paused: reduced,
    });
  };

  const handleKeyNavigation = (event: React.KeyboardEvent) => {
    if (
      event.target instanceof HTMLInputElement ||
      event.target instanceof HTMLTextAreaElement
    ) {
      return;
    }
    if (displayedChunks.length === 0) return;
    const currentIdx = displayedChunks.findIndex(
      (s) => s.star_id === (focusedStarId ?? hoveredStarId)
    );
    if (event.key === "ArrowDown") {
      event.preventDefault();
      const next = displayedChunks[(currentIdx + 1) % displayedChunks.length];
      setManualFocusedStarId(next.star_id);
      setHoveredStarId(next.star_id);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      const prev =
        displayedChunks[
        (currentIdx - 1 + displayedChunks.length) % displayedChunks.length
        ];
      setManualFocusedStarId(prev.star_id);
      setHoveredStarId(prev.star_id);
    } else if (event.key === "Enter" && activeStar) {
      event.preventDefault();
      onSelectCitation(
        starToCitation(activeStar),
        1,
        `galaxy-${activeStar.star_id}`,
        latestAssistant?.content ?? activeStar.text,
        true
      );
    } else if (event.key === "Escape") {
      setManualFocusedStarId(null);
      setHoveredStarId(null);
    }
  };

  const noMatchRefusal = Boolean(
    latestAssistant &&
    !latestAssistant.isStreaming &&
    !latestAssistant.error &&
    (latestAssistant.refused || rankedCitations.length === 0)
  );

  const thinkingLabel = "Reading your pages...";

  return (
    <section
      aria-label="Document map workspace"
      onKeyDown={handleKeyNavigation}
      className="relative flex min-w-0 flex-1 flex-col overflow-hidden"
      style={{ backgroundColor: "var(--bg-canvas)" }}
    >
      {/* Shared header aligned with Sidebar header (64px) */}
      <header className="ed-header z-20 flex h-16 shrink-0 items-center justify-between gap-4 px-4">
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={onOpenMobileSidebar}
            aria-label="Open sidebar"
            className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-[10px] transition-[background-color,color,transform] duration-150 ease-out hover:bg-[var(--bg-surface)] active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--text-primary)] lg:hidden"
            style={{ color: "var(--text-primary)" }}
          >
            <Menu className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
          </button>
          <div className="flex min-w-0 items-baseline gap-2">
            <h1
              className="min-w-0 truncate text-[20px] font-medium"
              style={{ color: "var(--text-primary)" }}
            >
              Your sky
            </h1>
            {activeData && (
              <span
                className="hidden truncate text-[13px] md:inline"
                style={{ color: "var(--text-secondary)" }}
              >
                {activeData.total_stars} {activeData.total_stars === 1 ? "source" : "sources"} ·{" "}
                {activeData.documents.length} {activeData.documents.length === 1 ? "document" : "documents"}
              </span>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {activeData && activeData.documents.length > 1 && (
            <select
              aria-label="Filter galaxy by document"
              value={filterDocId}
              onChange={(e) => setFilterDocId(e.target.value)}
              className="ed-input hidden w-auto max-w-[180px] text-[13px] sm:block"
            >
              <option value="">All documents ({activeData.documents.length})</option>
              {activeData.documents.map((d) => (
                <option key={d.doc_id} value={d.doc_id}>
                  {d.filename}
                </option>
              ))}
            </select>
          )}

          <button
            type="button"
            onClick={() => {
              setManualFocusedStarId(null);
              setFocusedDocId(null);
              setHoveredStarId(null);
              setResetSignal((n) => n + 1);
            }}
            aria-label="Reset view"
            className="ed-btn-secondary px-2 sm:px-4"
          >
            <RotateCcw className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            <span className="hidden md:inline">Reset view</span>
          </button>

          <button
            type="button"
            onClick={() => setShowAbout((v) => !v)}
            className="ed-btn-secondary px-2 sm:px-4"
          >
            <span>About</span>
          </button>
        </div>
      </header>

      {/* Main split: center sky + bottom question box | right Answer & Sources panel */}
      <div className="relative flex min-h-0 flex-1 flex-col lg:flex-row">
        <div
          className="relative flex min-h-[340px] min-w-0 flex-1 flex-col overflow-hidden"
          style={{ backgroundColor: "var(--bg-canvas)" }}
        >
          <div className="relative min-h-0 flex-1 overflow-hidden">
            {!error && (
              <GalaxyCanvas
                stars={activeData?.stars ?? []}
                galaxies={activeData?.galaxies ?? []}
                hasQuery={hasActiveRetrieval || Boolean(replayOverride)}
                litRankByChunkId={litRankByChunkId}
                focusedStarId={focusedStarId}
                focusedDocId={focusedDocId}
                hoveredStarId={hoveredStarId}
                replayState={replayOverride}
                resetSignal={resetSignal}
                reducedMotion={reduced}
                paused={paused}
                onHoverStar={setHoveredStarId}
                onSelectSun={(docId) => {
                  setManualFocusedStarId(null);
                  setFocusedDocId(docId);
                }}
                onClearSelection={() => {
                  setManualFocusedStarId(null);
                  setFocusedDocId(null);
                }}
                onSelectStar={(star) => {
                  setManualFocusedStarId(star.star_id);
                  onSelectCitation(
                    starToCitation(star),
                    litRankByChunkId[star.chunk_id] ?? 1,
                    `galaxy-${star.star_id}`,
                    latestAssistant?.content ?? star.text,
                    true
                  );
                }}
              />
            )}

            {showAbout && (
              <div
                role="dialog"
                aria-label="About and texture credits"
                className="ed-card absolute right-4 top-4 z-30 w-80 max-w-[calc(100%-32px)] p-4 text-[13px]"
              >
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-[15px] font-medium" style={{ color: "var(--text-primary)" }}>
                    About Starcite
                  </h2>
                  <button
                    type="button"
                    aria-label="Close about panel"
                    onClick={() => setShowAbout(false)}
                    className="rounded-[10px] p-1 transition-[background-color,opacity,transform] duration-150 ease-out hover:bg-[var(--bg-canvas)] active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--text-primary)]"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <X className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                  </button>
                </div>
                <p className="mt-2 leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                  Each document appears as a sun orbited by its passages. Ask a question to glide to the answer and inspect the exact page.
                </p>
                <p className="mt-2" style={{ color: "var(--text-secondary)" }}>
                  Planet and solar textures:{" "}
                  <a
                    href={TEXTURE_CREDITS.licenseUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="underline underline-offset-4 hover:opacity-80"
                    style={{ color: "var(--text-primary)" }}
                  >
                    {TEXTURE_CREDITS.attribution} ({TEXTURE_CREDITS.license})
                  </a>
                </p>
              </div>
            )}

            {activeReplay && replayStage && (
              <div
                role="region"
                aria-label="Answer Replay controls"
                data-testid="replay-hud"
                className="ed-card pointer-events-auto absolute bottom-4 left-4 right-4 z-30 mx-auto max-w-xl p-4 text-[13px]"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[13px] font-medium" style={{ color: "var(--text-primary)" }}>
                    Answer Replay · Step {activeReplay.stepIndex + 1} /{" "}
                    {activeReplay.trace.stages.length}
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setReplay((prev) =>
                          prev ? { ...prev, paused: !prev.paused } : prev
                        )
                      }
                      className="ed-btn-secondary min-h-[32px] px-2 py-1"
                    >
                      {activeReplay.paused ? (
                        <>
                          <Play className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                          <span>Resume</span>
                        </>
                      ) : (
                        <>
                          <Pause className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                          <span>Pause</span>
                        </>
                      )}
                    </button>
                    {activeReplay.paused &&
                      activeReplay.stepIndex + 1 <
                        activeReplay.trace.stages.length && (
                        <button
                          type="button"
                          onClick={() =>
                            setReplay((prev) =>
                              prev
                                ? { ...prev, stepIndex: prev.stepIndex + 1 }
                                : prev
                            )
                          }
                          className="ed-btn-secondary min-h-[32px] px-2 py-1"
                        >
                          <span>Next</span>
                        </button>
                      )}
                    <button
                      type="button"
                      onClick={() => setReplay(null)}
                      className="ed-btn-secondary min-h-[32px] px-2 py-1"
                    >
                      <SkipForward className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                      <span>Skip</span>
                    </button>
                  </div>
                </div>
                <p className="mt-2 text-[15px] font-medium" style={{ color: "var(--text-primary)" }}>
                  {replayStage.label}
                </p>
                <p className="mt-1 text-[13px]" style={{ color: "var(--text-secondary)" }}>
                  {replayStage.detail}
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
                  {replayStage.candidates.slice(0, 5).map((cand, i) => (
                    <span
                      key={`${cand.chunk_id}-${i}`}
                      className="inline-flex items-center gap-2 rounded-[10px] border px-2 py-0.5 text-[13px]"
                      style={{
                        backgroundColor: "var(--bg-canvas)",
                        borderColor: "var(--border-hairline)",
                        color: "var(--text-primary)",
                      }}
                    >
                      <span className="max-w-[140px] truncate">{cand.filename}</span>
                      {typeof cand.score === "number" && (
                        <span className="font-mono" style={{ color: "var(--text-secondary)" }}>
                          {cand.score.toFixed(3)}
                        </span>
                      )}
                    </span>
                  ))}
                  {droppedByStage.length > 0 && (
                    <span
                      className="inline-flex items-center rounded-[10px] border px-2 py-0.5 text-[13px]"
                      style={{
                        backgroundColor: "var(--bg-canvas)",
                        borderColor: "var(--border-hairline)",
                        color: "var(--text-secondary)",
                      }}
                    >
                      {droppedByStage.length} faded
                    </span>
                  )}
                </div>
                <div className="mt-2 flex gap-2">
                  {activeReplay.trace.stages.map((st, idx) => (
                    <button
                      key={st.id}
                      type="button"
                      aria-label={`Jump to replay step ${idx + 1}: ${st.label}`}
                      onClick={() =>
                        setReplay((prev) =>
                          prev ? { ...prev, stepIndex: idx, paused: true } : prev
                        )
                      }
                      className="h-1.5 flex-1 rounded-[4px] transition-colors"
                      style={{
                        backgroundColor:
                          idx <= activeReplay.stepIndex
                            ? "var(--text-primary)"
                            : "var(--border-hairline)",
                      }}
                    />
                  ))}
                </div>
              </div>
            )}

            {!hasDocuments && !error && (
              <div className="pointer-events-none absolute inset-x-0 bottom-6 z-20 flex justify-center px-4">
                <div className="ed-card pointer-events-auto max-w-md p-4 text-center">
                  <div className="flex items-center justify-center gap-2 text-[15px] font-medium" style={{ color: "var(--text-primary)" }}>
                    <Compass className="h-4 w-4" strokeWidth={1.75} style={{ color: "var(--text-secondary)" }} aria-hidden="true" />
                    <span>Your sky is empty</span>
                  </div>
                  <p className="mt-1 text-[13px]" style={{ color: "var(--text-secondary)" }}>
                    Your sky is empty. Add a document to light it up.
                  </p>
                  <button
                    type="button"
                    onClick={onOpenMobileSidebar}
                    className="ed-btn-secondary mt-4 lg:hidden"
                  >
                    <Upload className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                    <span>Add a document</span>
                  </button>
                </div>
              </div>
            )}

            {hasDocuments && loading && !activeData && (
              <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center">
                <div className="ed-card inline-flex items-center gap-2 px-4 py-2 text-[13px]" style={{ color: "var(--text-secondary)" }}>
                  <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.75} style={{ color: "var(--text-primary)" }} />
                  <span>Reading your pages...</span>
                </div>
              </div>
            )}

            {error && (
              <div className="flex h-full flex-col items-center justify-center p-8 text-center text-[13px]" style={{ color: "var(--text-primary)" }}>
                <p>Couldn&apos;t load your sky just now. Check your connection and refresh.</p>
                <p className="mt-1 text-[13px]" style={{ color: "var(--text-secondary)" }}>
                  {error}
                </p>
              </div>
            )}

            {/* Planet details shown ONLY on hover or selection */}
            {activeStar && (
              <div className="ed-card absolute right-4 top-4 z-20 w-80 max-w-[calc(100%-32px)] p-4 text-[13px]">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-medium" style={{ color: "var(--text-primary)" }}>
                    {activeStar.filename}
                  </span>
                  <div className="flex items-center gap-2">
                    <span className="font-mono shrink-0 text-[13px]" style={{ color: "var(--text-secondary)" }}>
                      {typeof activeStar.page_number === "number"
                        ? `Page ${activeStar.page_number}`
                        : "page unavailable"}
                    </span>
                    <button
                      type="button"
                      aria-label="Close planet details"
                      onClick={() => {
                        setManualFocusedStarId(null);
                        setHoveredStarId(null);
                      }}
                      className="rounded-[10px] p-1 transition-[background-color,opacity,transform] duration-150 ease-out hover:bg-[var(--bg-canvas)] active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--text-primary)]"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      <X className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                    </button>
                  </div>
                </div>
                {activeStarCleanHeading && (
                  <p className="mt-1 truncate text-[13px]" style={{ color: "var(--text-primary)" }}>
                    {activeStarCleanHeading}
                  </p>
                )}
                <p className="mt-2 line-clamp-3 text-[13px]" style={{ color: "var(--text-secondary)" }}>
                  {activeStar.highlight}
                </p>
                <button
                  type="button"
                  onClick={() =>
                    onSelectCitation(
                      starToCitation(activeStar),
                      litRankByChunkId[activeStar.chunk_id] ?? 1,
                      `hud-${activeStar.star_id}`,
                      latestAssistant?.content ?? activeStar.text,
                      true
                    )
                  }
                  className="ed-link mt-2 text-[13px] font-medium"
                >
                  <ExternalLink className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                  <span>Show me the page</span>
                </button>
              </div>
            )}
          </div>

          {/* Speech recognition status / audio disclosure notice */}
          {(speech.listening || speech.error) && (
            <div
              role="status"
              aria-live="polite"
              className="flex items-center justify-between gap-2 border-t px-4 py-2 text-[13px]"
              style={{
                backgroundColor: "var(--bg-surface)",
                borderColor: "var(--border-hairline)",
                color: speech.error ? "var(--text-primary)" : "var(--text-secondary)",
              }}
            >
              <span className="min-w-0 flex-1">
                {speech.error ??
                  "Listening... Browser may send audio to its speech service. Edit words before asking."}
              </span>
              {speech.error && (
                <button
                  type="button"
                  onClick={speech.clearError}
                  aria-label="Dismiss microphone message"
                  className="shrink-0 rounded-[10px] p-1 transition-[opacity,transform] duration-150 ease-out hover:opacity-80 active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--text-primary)]"
                >
                  <X className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                </button>
              )}
            </div>
          )}

          {/* Question box pinned at the bottom of the centre area (72px, aligned with Sidebar footer) */}
          <div
            className="flex h-[72px] shrink-0 items-center border-t p-4"
            style={{
              backgroundColor: "var(--bg-canvas)",
              borderColor: "var(--border-hairline)",
            }}
          >
            <form onSubmit={handleSubmitQuery} className="flex w-full items-center gap-2">
              <div
                className="ed-input flex min-w-0 flex-1 items-center gap-2 px-3 focus-within:border-[var(--text-secondary)]"
                style={{
                  borderColor: speech.listening
                    ? "var(--text-primary)"
                    : undefined,
                }}
              >
                <Search
                  className="h-4 w-4 shrink-0"
                  strokeWidth={1.75}
                  style={{ color: "var(--text-secondary)" }}
                  aria-hidden="true"
                />
                <input
                  type="text"
                  value={queryInput}
                  onChange={(e) => setQueryInput(e.target.value)}
                  placeholder="What are you looking for?"
                  aria-label="Search or ask inside Idea Galaxy"
                  className="min-w-0 flex-1 bg-transparent text-[15px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:outline-none"
                />
                {(queryInput || hasActiveRetrieval) && !isSending && (
                  <button
                    type="button"
                    aria-label="Clear search"
                    onClick={handleClearRetrieval}
                    className="shrink-0 rounded-[10px] p-1 transition-[opacity,background-color,transform] duration-150 ease-out hover:bg-[var(--bg-canvas)] active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--text-primary)]"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <X className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                  </button>
                )}
              </div>

              {speech.supported && (
                <button
                  type="button"
                  onClick={() => speech.toggle(queryInput, setQueryInput)}
                  disabled={isSending}
                  aria-pressed={speech.listening}
                  aria-label={
                    speech.listening
                      ? "Stop listening"
                      : "Voice input (browser may send audio to its speech service)"
                  }
                  title="Voice input (browser may send audio to its speech service)"
                  className="ed-btn-secondary min-w-[40px] px-3"
                  style={
                    speech.listening
                      ? {
                          borderColor: "var(--text-primary)",
                          color: "var(--text-primary)",
                        }
                      : undefined
                  }
                >
                  {speech.listening ? (
                    <>
                      <MicOff className="h-4 w-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                      <span className="hidden sm:inline">Listening</span>
                    </>
                  ) : (
                    <Mic className="h-4 w-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                  )}
                </button>
              )}

              {isSending && onStopStreaming ? (
                <button
                  type="button"
                  onClick={onStopStreaming}
                  aria-label="Stop generating"
                  className="ed-btn-secondary"
                >
                  <Square className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                  <span>Stop</span>
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={!queryInput.trim() || !sessionId}
                  className="ed-btn-primary"
                >
                  <span>Ask</span>
                </button>
              )}
            </form>
          </div>
        </div>

        {/* Right answer & sources panel */}
        <aside
          aria-label="Galaxy search results and answer panel"
          className="flex max-h-[46vh] w-full flex-col border-t lg:max-h-none lg:w-[384px] lg:border-l lg:border-t-0"
          style={{
            backgroundColor: "var(--bg-canvas)",
            borderColor: "var(--border-hairline)",
          }}
        >
          <div
            className="flex items-center justify-between border-b px-4 py-4 text-[13px]"
            style={{
              borderColor: "var(--border-hairline)",
              color: "var(--text-primary)",
            }}
          >
            <span className="text-[15px] font-medium">
              {hasActiveRetrieval
                ? latestAssistant?.error
                  ? latestAssistant.error.kind === "no_documents"
                    ? "No documents yet"
                    : "Couldn't answer"
                  : rankedCitations.length > 0
                    ? `Answer · ${rankedCitations.length} ${rankedCitations.length === 1 ? "source" : "sources"}`
                    : noMatchRefusal
                      ? "Not in your documents"
                      : "Reading your pages..."
                : `Sources (${displayedChunks.length})`}
            </span>
            {hasActiveRetrieval && (
              <button
                type="button"
                onClick={handleClearRetrieval}
                className="ed-link text-[13px] font-medium"
              >
                Show all sources
              </button>
            )}
          </div>

          <div className="flex-1 overflow-y-auto p-4">
            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={hasActiveRetrieval ? "answer-panel" : "sources-panel"}
                initial={reduced ? { opacity: 0 } : { opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={reduced ? { opacity: 0 } : { opacity: 0, y: -8 }}
                transition={reduced ? REDUCED_FADE_TRANSITION : PANEL_TRANSITION}
                className="space-y-4"
              >
                {!hasActiveRetrieval ? (
                  !hasDocuments ? (
                    <div className="space-y-4 text-[13px]" style={{ color: "var(--text-secondary)" }}>
                      <p>Your sky is empty. Add a document to light it up.</p>
                      <div className="space-y-2">
                        <p className="text-[13px] font-medium" style={{ color: "var(--text-primary)" }}>
                          Try asking
                        </p>
                        {EXAMPLE_QUESTIONS.uploads.map((q) => (
                          <button
                            key={q}
                            type="button"
                            onClick={() => setQueryInput(q)}
                            className="ed-row block w-full p-4 text-left text-[13px]"
                            style={{ color: "var(--text-primary)" }}
                          >
                            {q}
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <ul className="space-y-2">
                      {displayedChunks.map((star, idx) => {
                        const isHighlighted =
                          hoveredStarId === star.star_id || focusedStarId === star.star_id;
                        const cleanHeading = getCleanHeadingPath(
                          star.heading_path,
                          star.page_number
                        );
                        return (
                          <li
                            key={star.star_id}
                            onMouseEnter={() => setHoveredStarId(star.star_id)}
                            onMouseLeave={() => setHoveredStarId(null)}
                            className="ed-row p-4 text-[13px]"
                            style={{
                              borderColor: isHighlighted
                                ? "var(--text-secondary)"
                                : "var(--border-hairline)",
                            }}
                          >
                        <button
                          type="button"
                          onClick={() => setManualFocusedStarId(star.star_id)}
                          className="w-full text-left focus-visible:outline-none"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate font-medium" style={{ color: "var(--text-primary)" }}>
                              {star.filename}
                            </span>
                            <span className="font-mono shrink-0 text-[13px]" style={{ color: "var(--text-secondary)" }}>
                              {typeof star.page_number === "number"
                                ? `Page ${star.page_number}`
                                : "page unavailable"}
                            </span>
                          </div>
                          {cleanHeading && (
                            <p className="mt-1 truncate text-[13px]" style={{ color: "var(--text-primary)" }}>
                              {cleanHeading}
                            </p>
                          )}
                          <p
                            className="mt-2 line-clamp-3 text-[13px] leading-relaxed"
                            style={{ color: "var(--text-secondary)" }}
                          >
                            {star.highlight}
                          </p>
                        </button>
                        <div className="mt-2 flex items-center justify-between">
                          <span className="text-[13px]" style={{ color: "var(--text-secondary)" }}>
                            Source #{idx + 1}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              onSelectCitation(
                                starToCitation(star),
                                idx + 1,
                                `galaxy-list-${star.star_id}`,
                                star.text,
                                true
                              )
                            }
                            className="ed-link mt-2 text-[13px] font-medium"
                          >
                            <ExternalLink className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                            <span>Show me the page</span>
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )
            ) : (
              <div className="space-y-4">
                {latestUserQuestion && (
                  <div
                    className="ed-card p-4 text-[15px] font-medium"
                    style={{ color: "var(--text-primary)" }}
                  >
                    {latestUserQuestion.content}
                  </div>
                )}

                {isSending && (!latestAssistant || !latestAssistant.content) && (
                  <div
                    role="status"
                    aria-live="polite"
                    className="ed-card flex items-center gap-2 p-4 text-[13px]"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.75} style={{ color: "var(--text-primary)" }} />
                    <div>
                      <span>{thinkingLabel}</span>
                      {isColdStart && (
                        <p className="mt-1 text-[13px]" style={{ color: "var(--text-secondary)" }}>
                          Waking up the library, this can take up to a minute...
                        </p>
                      )}
                    </div>
                  </div>
                )}

                {noMatchRefusal && latestAssistant ? (
                  <div
                    role="status"
                    data-testid="galaxy-no-match"
                    className="ed-card p-4 text-[15px]"
                    style={{ color: "var(--text-primary)" }}
                  >
                    <div className="flex items-start gap-2">
                      <Info
                        className="mt-0.5 h-4 w-4 shrink-0"
                        strokeWidth={1.75}
                        style={{ color: "var(--text-secondary)" }}
                        aria-hidden="true"
                      />
                      <div className="space-y-2">
                        <p className="font-medium">I couldn&apos;t find that in your documents.</p>
                        <p className="text-[13px]" style={{ color: "var(--text-secondary)" }}>
                          0 sources highlighted. Try adding a document about this topic,
                          clearing filters, or rephrasing your question.
                        </p>
                        {latestAssistant.replayTrace &&
                          latestAssistant.replayTrace.stages.length > 0 && (
                            <button
                              type="button"
                              onClick={() => startReplay(latestAssistant)}
                              aria-label="Replay retrieval and answer"
                              className="ed-btn-secondary mt-2"
                            >
                              <Play className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                              <span>Replay</span>
                            </button>
                          )}
                      </div>
                    </div>
                  </div>
                ) : latestAssistant && (latestAssistant.content || latestAssistant.error) ? (
                  <MessageBubble
                    message={latestAssistant}
                    animateReveal={false}
                    activeCitationLayoutId={activeCitationLayoutId}
                    onSelectCitation={onSelectCitation}
                    onRetry={onRetryLast}
                    onOpenUploads={onOpenMobileSidebar}
                    onReplay={startReplay}
                  />
                ) : null}

                {rankedCitations.length > 0 && (
                  <div className="space-y-2 pt-2">
                    <p
                      className="text-[15px] font-medium"
                      style={{ color: "var(--text-primary)" }}
                    >
                      Sources ({rankedCitations.length})
                    </p>
                    <ul className="space-y-2">
                      {rankedCitations.map((cit, idx) => {
                        const matchedStar = starByChunkId.get(cit.chunk_id);
                        const isHighlighted =
                          matchedStar &&
                          (hoveredStarId === matchedStar.star_id ||
                            focusedStarId === matchedStar.star_id);
                        const chipLabel = formatCitationChipLabel(
                          idx + 1,
                          cit.source_path,
                          cit.page_number,
                          cit.heading_path
                        );
                        return (
                          <li
                            key={`${cit.chunk_id}-${idx}`}
                            onMouseEnter={() => {
                              if (matchedStar) setHoveredStarId(matchedStar.star_id);
                            }}
                            onMouseLeave={() => setHoveredStarId(null)}
                            className="ed-row p-4 text-[13px]"
                            style={{
                              borderColor: isHighlighted
                                ? "var(--text-secondary)"
                                : "var(--border-hairline)",
                            }}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <button
                                type="button"
                                onClick={() => {
                                  if (matchedStar) {
                                    setManualFocusedStarId(matchedStar.star_id);
                                  }
                                }}
                                className="min-w-0 truncate text-left font-medium transition-opacity duration-150 ease-out hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--text-primary)]"
                                style={{ color: "var(--text-primary)" }}
                              >
                                {chipLabel}
                              </button>
                              {typeof cit.retrieval_score === "number" && (
                                <span
                                  className="font-mono shrink-0 text-[13px]"
                                  style={{ color: "var(--text-secondary)" }}
                                >
                                  {cit.retrieval_score.toFixed(3)}
                                </span>
                              )}
                            </div>
                            <p
                              className="mt-2 line-clamp-3 text-[13px] leading-relaxed"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              {cit.text}
                            </p>
                            <button
                              type="button"
                              onClick={() =>
                                onSelectCitation(
                                  cit,
                                  idx + 1,
                                  `ranked-cit-${cit.chunk_id}-${idx}`,
                                  latestAssistant?.content ?? cit.text,
                                  true
                                )
                              }
                              className="ed-link mt-2 text-[13px] font-medium"
                            >
                              <ExternalLink className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                              <span>Show me the page</span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                )}
              </div>
                )}
              </motion.div>
            </AnimatePresence>
          </div>
        </aside>
      </div>
    </section>
  );
}
