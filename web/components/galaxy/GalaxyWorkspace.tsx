"use client";

import { useEffect, useMemo, useState } from "react";
import {
  Compass,
  ExternalLink,
  Info,
  Loader2,
  Menu,
  Pause,
  Play,
  RotateCcw,
  Search,
  SkipForward,
  Sparkles,
  Square,
  Sun,
  Upload,
  X,
} from "lucide-react";
import { useReducedMotion } from "motion/react";

import type { ThinkingPhase } from "@/hooks/useChat";
import { fetchIdeaGalaxy } from "@/lib/api";
import { formatCitationChipLabel, getCleanHeadingPath } from "@/lib/citationLabel";
import { EXAMPLE_QUESTIONS } from "@/lib/constants";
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
  thinkingPhase = null,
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
  const [filterDocId, setFilterDocId] = useState<string>("");
  const [hoveredStarId, setHoveredStarId] = useState<string | null>(null);
  const [manualFocusedStarId, setManualFocusedStarId] = useState<string | null>(null);
  const [focusedDocId, setFocusedDocId] = useState<string | null>(null);
  const [resetSignal, setResetSignal] = useState(0);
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

  const activeStar = useMemo(() => {
    if (!activeData) return null;
    const id = hoveredStarId ?? focusedStarId;
    return id ? activeData.stars.find((s) => s.star_id === id) ?? null : null;
  }, [activeData, hoveredStarId, focusedStarId]);

  const activeStarCleanHeading = activeStar
    ? getCleanHeadingPath(activeStar.heading_path, activeStar.page_number)
    : null;

  const handleSubmitQuery = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = queryInput.trim();
    if (!trimmed || isSending) return;
    setManualFocusedStarId(null);
    setReplay(null);
    onSendQuestion?.(trimmed);
  };

  const handleClearRetrieval = () => {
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

  const thinkingLabel =
    thinkingPhase === "writing"
      ? "Writing grounded answer..."
      : "Searching your documents...";

  return (
    <section
      aria-label="Idea Galaxy 3D document explorer"
      onKeyDown={handleKeyNavigation}
      className="relative flex min-w-0 flex-1 flex-col overflow-hidden"
    >
      {/* Top unified retrieval bar */}
      <header
        className="glass-surface z-20 flex flex-wrap items-center justify-between gap-2.5 border-b px-4 py-3"
        style={{ borderColor: "var(--border-hairline)" }}
      >
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={onOpenMobileSidebar}
            aria-label="Open sidebar"
            className="inline-flex min-h-[38px] min-w-[38px] items-center justify-center rounded-xl transition hover:bg-[var(--bg-elevated)] lg:hidden"
            style={{ color: "var(--text-primary)" }}
          >
            <Menu className="h-4 w-4" aria-hidden="true" />
          </button>
          <Sparkles className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
          <div>
            <h1 className="text-sm font-semibold" style={{ color: "var(--text-primary)" }}>
              Idea Galaxy
            </h1>
            {activeData && (
              <p className="text-[11px]" style={{ color: "var(--text-tertiary)" }}>
                {activeData.total_stars} planet{activeData.total_stars === 1 ? "" : "s"} ·{" "}
                {activeData.documents.length} solar system
                {activeData.documents.length === 1 ? "" : "s"}
              </p>
            )}
          </div>
        </div>

        <form
          onSubmit={handleSubmitQuery}
          className="flex flex-1 flex-wrap items-center justify-end gap-2"
        >
          <div className="relative flex min-w-[220px] max-w-md flex-1 items-center">
            <Search
              className="pointer-events-none absolute left-3 h-3.5 w-3.5"
              style={{ color: "var(--text-tertiary)" }}
              aria-hidden="true"
            />
            <input
              type="text"
              value={queryInput}
              onChange={(e) => setQueryInput(e.target.value)}
              placeholder="Ask a question across your documents..."
              aria-label="Search or ask inside Idea Galaxy"
              className="h-9 w-full rounded-xl border pl-8 pr-8 text-xs focus:outline-none focus:ring-2 focus:ring-[var(--accent)]"
              style={{
                backgroundColor: "var(--bg-elevated)",
                borderColor: "var(--border-hairline)",
                color: "var(--text-primary)",
              }}
            />
            {(queryInput || hasActiveRetrieval) && !isSending && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={handleClearRetrieval}
                className="absolute right-2 rounded p-0.5 hover:bg-[var(--bg-surface-solid)]"
                style={{ color: "var(--text-tertiary)" }}
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
          </div>

          {isSending && onStopStreaming ? (
            <button
              type="button"
              onClick={onStopStreaming}
              aria-label="Stop generating"
              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-rose-500 px-3 text-xs font-medium text-white transition hover:bg-rose-600"
            >
              <Square className="h-3 w-3 fill-current" aria-hidden="true" />
              <span>Stop</span>
            </button>
          ) : (
            <button
              type="submit"
              disabled={!queryInput.trim() || !sessionId}
              className="accent-gradient inline-flex h-9 items-center gap-1.5 rounded-xl px-3.5 text-xs font-semibold text-white transition hover:brightness-105 disabled:opacity-45"
            >
              <span>Ask</span>
            </button>
          )}

          {activeData && activeData.documents.length > 1 && (
            <select
              aria-label="Filter galaxy by document"
              value={filterDocId}
              onChange={(e) => setFilterDocId(e.target.value)}
              className="h-9 max-w-[165px] rounded-xl border px-2.5 text-xs focus:outline-none focus:ring-2 focus:ring-[var(--accent)]"
              style={{
                backgroundColor: "var(--bg-elevated)",
                borderColor: "var(--border-hairline)",
                color: "var(--text-primary)",
              }}
            >
              <option value="">All docs ({activeData.documents.length})</option>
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
            className="inline-flex h-9 items-center gap-1.5 rounded-xl border px-3 text-xs font-medium transition hover:bg-[var(--bg-elevated)]"
            style={{
              borderColor: "var(--border-hairline)",
              color: "var(--text-secondary)",
            }}
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="hidden md:inline">Reset</span>
          </button>
        </form>
      </header>

      {/* Main split: 3D deep-space galaxy + right cited answer & ranked sources side panel */}
      <div className="relative flex min-h-0 flex-1 flex-col lg:flex-row">
        <div
          className="relative min-h-[340px] flex-1 overflow-hidden bg-[#020308]"
        >
          {/* Spiral Galaxy canvas visible immediately on load, even before documents are uploaded */}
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

          {activeReplay && replayStage && (
            <div
              role="region"
              aria-label="Answer Replay controls"
              data-testid="replay-hud"
              className="pointer-events-auto absolute bottom-11 left-4 right-4 z-30 mx-auto max-w-xl rounded-2xl border border-amber-400/35 bg-[#070b16]/92 p-3.5 text-xs text-slate-100 shadow-2xl backdrop-blur-md"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="inline-flex h-2 w-2 rounded-full bg-amber-400" />
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-amber-300">
                    Answer Replay · Step {activeReplay.stepIndex + 1} /{" "}
                    {activeReplay.trace.stages.length}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      setReplay((prev) =>
                        prev ? { ...prev, paused: !prev.paused } : prev
                      )
                    }
                    className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/5 px-2.5 py-1 text-[11px] font-medium text-slate-100 transition hover:bg-white/15"
                  >
                    {activeReplay.paused ? (
                      <>
                        <Play className="h-3 w-3" aria-hidden="true" />
                        <span>Resume</span>
                      </>
                    ) : (
                      <>
                        <Pause className="h-3 w-3" aria-hidden="true" />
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
                        className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/5 px-2.5 py-1 text-[11px] font-medium text-slate-100 transition hover:bg-white/15"
                      >
                        <span>Next</span>
                      </button>
                    )}
                  <button
                    type="button"
                    onClick={() => setReplay(null)}
                    className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/5 px-2.5 py-1 text-[11px] font-medium text-slate-200 transition hover:bg-white/15"
                  >
                    <SkipForward className="h-3 w-3" aria-hidden="true" />
                    <span>Skip</span>
                  </button>
                </div>
              </div>
              <p className="mt-1.5 text-sm font-semibold text-white">
                {replayStage.label}
              </p>
              <p className="mt-0.5 text-[11px] leading-relaxed text-slate-300">
                {replayStage.detail}
              </p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {replayStage.candidates.slice(0, 5).map((cand, i) => (
                  <span
                    key={`${cand.chunk_id}-${i}`}
                    className="inline-flex items-center gap-1.5 rounded-full border border-white/12 bg-white/5 px-2 py-0.5 font-mono text-[10px] text-slate-200"
                  >
                    <span className="max-w-[140px] truncate">{cand.filename}</span>
                    {typeof cand.score === "number" && (
                      <span className="text-sky-300">
                        {cand.score.toFixed(3)}
                      </span>
                    )}
                  </span>
                ))}
                {droppedByStage.length > 0 && (
                  <span className="inline-flex items-center rounded-full border border-rose-400/25 bg-rose-500/10 px-2 py-0.5 text-[10px] text-rose-200">
                    {droppedByStage.length} faded
                  </span>
                )}
              </div>
              <div className="mt-2 flex gap-1">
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
                    className="h-1.5 flex-1 rounded-full transition"
                    style={{
                      backgroundColor:
                        idx <= activeReplay.stepIndex
                          ? "#fbbf24"
                          : "rgba(255,255,255,0.16)",
                    }}
                  />
                ))}
              </div>
            </div>
          )}

          {!hasDocuments && !error && (
            <div className="pointer-events-none absolute inset-x-0 bottom-12 z-20 flex justify-center px-4">
              <div className="pointer-events-auto max-w-md rounded-2xl border border-white/15 bg-black/70 px-5 py-3.5 text-center shadow-2xl backdrop-blur-md">
                <div className="flex items-center justify-center gap-2 text-xs font-semibold text-white">
                  <Compass className="h-4 w-4 text-amber-300" aria-hidden="true" />
                  <span>Upload documents to spawn Solar Systems &amp; orbiting planets</span>
                </div>
                <p className="mt-1 text-[11px] text-zinc-300">
                  Each file becomes a glowing sun; each chunk becomes a lit planet you can ask, fly to, and open.
                </p>
                <button
                  type="button"
                  onClick={onOpenMobileSidebar}
                  className="mt-2.5 inline-flex items-center gap-1.5 rounded-full border border-white/20 bg-white/10 px-3.5 py-1.5 text-xs font-medium text-white transition hover:bg-white/20 lg:hidden"
                >
                  <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Upload document</span>
                </button>
              </div>
            </div>
          )}

          {hasDocuments && loading && !activeData && (
            <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center">
              <div className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-black/70 px-4 py-2 text-xs text-slate-200 backdrop-blur-md">
                <Loader2 className="h-4 w-4 animate-spin text-amber-300" />
                <span>Spawning document solar systems...</span>
              </div>
            </div>
          )}

          {error && (
            <div className="flex h-full flex-col items-center justify-center p-8 text-center text-xs text-rose-400">
              <p>{error}</p>
            </div>
          )}

          {/* Document Solar Systems navigation bar (replaces raw word-cluster labels) */}
          {activeData?.galaxies && activeData.galaxies.length > 0 && (
            <div className="absolute left-3 top-3 z-20 flex max-w-[72%] flex-wrap gap-1.5">
              {activeData.galaxies.map((gal) => {
                const isDocFocused = focusedDocId === gal.doc_id && !focusedStarId;
                return (
                  <button
                    key={gal.doc_id}
                    type="button"
                    onClick={() => {
                      setManualFocusedStarId(null);
                      setFocusedDocId(gal.doc_id);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium backdrop-blur-xs transition"
                    style={{
                      borderColor: isDocFocused ? "#fbbf24" : "rgba(255,255,255,0.14)",
                      backgroundColor: isDocFocused ? "rgba(251,191,36,0.16)" : "rgba(7,11,22,0.82)",
                      color: isDocFocused ? "#fef3c7" : "#e2e8f0",
                    }}
                  >
                    <Sun className="h-3 w-3 shrink-0 text-amber-300" aria-hidden="true" />
                    <span className="max-w-[160px] truncate">{gal.filename}</span>
                    <span className="text-[10px] opacity-65">{gal.chunk_count}</span>
                  </button>
                );
              })}
            </div>
          )}

          {/* Hover/focus star HUD */}
          {activeStar && (
            <div
              className="absolute right-3 top-3 z-20 max-w-xs rounded-2xl border border-white/12 bg-[#080d1a]/90 p-3 text-xs text-slate-100 shadow-xl backdrop-blur-xs"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="truncate font-semibold text-white">
                  {activeStar.filename}
                </span>
                <span className="shrink-0 text-[10px] text-slate-400">
                  {typeof activeStar.page_number === "number"
                    ? `Page ${activeStar.page_number}`
                    : "page unavailable"}
                </span>
              </div>
              {activeStarCleanHeading && (
                <p className="mt-0.5 truncate text-[11px] text-sky-300">
                  {activeStarCleanHeading}
                </p>
              )}
              <p className="mt-1.5 line-clamp-3 text-[11px] text-slate-300">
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
                className="mt-2 inline-flex items-center gap-1 text-[11px] font-medium text-sky-300 hover:underline"
              >
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
                <span>Open source</span>
              </button>
            </div>
          )}
        </div>

        {/* Right side panel: Cited answer + ranked matched chunks (or browsable chunks when idle) */}
        <aside
          aria-label="Galaxy search results and answer panel"
          className="glass-surface flex max-h-[46vh] w-full flex-col border-t lg:max-h-none lg:w-[410px] lg:border-l lg:border-t-0"
          style={{ borderColor: "var(--border-hairline)" }}
        >
          <div
            className="flex items-center justify-between border-b px-4 py-2.5 text-xs font-semibold"
            style={{
              borderColor: "var(--border-hairline)",
              color: "var(--text-primary)",
            }}
          >
            <span>
              {hasActiveRetrieval
                ? rankedCitations.length > 0
                  ? `Answer · ${rankedCitations.length} matched star${rankedCitations.length === 1 ? "" : "s"}`
                  : noMatchRefusal
                    ? "No match in documents"
                    : "Searching galaxy..."
                : `Chunk stars (${displayedChunks.length})`}
            </span>
            {hasActiveRetrieval ? (
              <button
                type="button"
                onClick={handleClearRetrieval}
                className="text-[11px] font-medium text-[var(--accent)] hover:underline"
              >
                Show all chunks
              </button>
            ) : (
              <span className="text-[11px] font-normal" style={{ color: "var(--text-tertiary)" }}>
                Arrow keys · Enter
              </span>
            )}
          </div>

          <div className="flex-1 space-y-3 overflow-y-auto p-3.5">
            {!hasActiveRetrieval ? (
              !hasDocuments ? (
                <div className="space-y-3 text-xs" style={{ color: "var(--text-secondary)" }}>
                  <p>Upload a PDF, DOCX, TXT, or Markdown file to explore its chunks.</p>
                  <div className="space-y-1.5">
                    <p className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: "var(--text-tertiary)" }}>
                      Example questions
                    </p>
                    {EXAMPLE_QUESTIONS.uploads.map((q) => (
                      <button
                        key={q}
                        type="button"
                        onClick={() => setQueryInput(q)}
                        className="block w-full rounded-xl border p-2.5 text-left text-xs transition hover:border-[var(--accent)]"
                        style={{
                          backgroundColor: "var(--bg-elevated)",
                          borderColor: "var(--border-hairline)",
                          color: "var(--text-primary)",
                        }}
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
                        className="rounded-2xl border p-3 text-xs transition"
                        style={{
                          backgroundColor: isHighlighted
                            ? "var(--bg-surface-solid)"
                            : "var(--bg-elevated)",
                          borderColor: isHighlighted
                            ? "var(--accent)"
                            : "var(--border-hairline)",
                          boxShadow: isHighlighted ? "var(--shadow-sm)" : undefined,
                        }}
                      >
                        <button
                          type="button"
                          onClick={() => setManualFocusedStarId(star.star_id)}
                          className="w-full text-left focus-visible:outline-none"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="flex min-w-0 items-center gap-1.5 font-medium" style={{ color: "var(--text-primary)" }}>
                              <span
                                className="h-2 w-2 shrink-0 rounded-full"
                                style={{ backgroundColor: star.color }}
                              />
                              <span className="truncate">{star.filename}</span>
                            </span>
                            <span className="shrink-0 text-[10px]" style={{ color: "var(--text-tertiary)" }}>
                              {typeof star.page_number === "number"
                                ? `Page ${star.page_number}`
                                : "page unavailable"}
                            </span>
                          </div>
                          {cleanHeading && (
                            <p className="mt-0.5 truncate text-[11px] text-[var(--accent)]">
                              {cleanHeading}
                            </p>
                          )}
                          <p
                            className="mt-1.5 line-clamp-3 text-[11px] leading-relaxed"
                            style={{ color: "var(--text-secondary)" }}
                          >
                            {star.highlight}
                          </p>
                        </button>
                        <div className="mt-2 flex items-center justify-between">
                          <span className="font-mono text-[10px]" style={{ color: "var(--text-tertiary)" }}>
                            Chunk #{star.chunk_id.split("::")[1] ?? String(idx + 1).padStart(4, "0")}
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
                            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-[var(--accent)] hover:bg-[var(--accent-soft)]"
                          >
                            <ExternalLink className="h-3 w-3" aria-hidden="true" />
                            <span>Open source</span>
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )
            ) : (
              <div className="space-y-3">
                {latestUserQuestion && (
                  <div
                    className="rounded-xl border px-3 py-2 text-xs font-medium"
                    style={{
                      backgroundColor: "var(--bg-elevated)",
                      borderColor: "var(--border-hairline)",
                      color: "var(--text-primary)",
                    }}
                  >
                    {latestUserQuestion.content}
                  </div>
                )}

                {isSending && (!latestAssistant || !latestAssistant.content) && (
                  <div
                    role="status"
                    aria-live="polite"
                    className="flex items-center gap-2 rounded-2xl border px-3.5 py-3 text-xs"
                    style={{
                      backgroundColor: "var(--bg-elevated)",
                      borderColor: "var(--border-hairline)",
                      color: "var(--text-secondary)",
                    }}
                  >
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
                    <div>
                      <span>{thinkingLabel}</span>
                      {isColdStart && (
                        <p className="mt-1 text-[11px]" style={{ color: "var(--text-tertiary)" }}>
                          Waking the server up, this can take up to a minute...
                        </p>
                      )}
                    </div>
                  </div>
                )}

                {noMatchRefusal && latestAssistant ? (
                  <div
                    role="status"
                    data-testid="galaxy-no-match"
                    className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-3.5 text-xs text-amber-950 dark:text-amber-100"
                  >
                    <div className="flex items-start gap-2">
                      <Info
                        className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400"
                        aria-hidden="true"
                      />
                      <div className="space-y-1">
                        <p className="font-semibold">Nothing matched in your documents</p>
                        <p className="leading-relaxed opacity-90">
                          {latestAssistant.content}
                        </p>
                        <p className="text-[11px] opacity-75">
                          0 stars highlighted. Try uploading relevant files,
                          clearing document filters, or rephrasing your question.
                        </p>
                        {latestAssistant.replayTrace &&
                          latestAssistant.replayTrace.stages.length > 0 && (
                            <button
                              type="button"
                              onClick={() => startReplay(latestAssistant)}
                              aria-label="Replay retrieval and answer"
                              className="mt-1 inline-flex items-center gap-1 rounded-lg border border-amber-500/30 bg-amber-500/15 px-2.5 py-1 text-[11px] font-medium transition hover:bg-amber-500/25"
                            >
                              <Play className="h-3 w-3" aria-hidden="true" />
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
                  <div className="space-y-2 pt-1">
                    <p
                      className="text-[11px] font-semibold uppercase tracking-wider"
                      style={{ color: "var(--text-tertiary)" }}
                    >
                      Matched chunks by retrieval score ({rankedCitations.length})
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
                            className="rounded-2xl border p-3 text-xs transition"
                            style={{
                              backgroundColor: isHighlighted
                                ? "var(--bg-surface-solid)"
                                : "var(--bg-elevated)",
                              borderColor: isHighlighted
                                ? "var(--accent)"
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
                                className="min-w-0 truncate text-left font-medium hover:text-[var(--accent)]"
                                style={{ color: "var(--text-primary)" }}
                              >
                                {chipLabel}
                              </button>
                              {typeof cit.retrieval_score === "number" && (
                                <span
                                  className="shrink-0 rounded-full px-2 py-0.5 font-mono text-[10px]"
                                  style={{
                                    backgroundColor: "var(--accent-soft)",
                                    color: "var(--accent)",
                                  }}
                                >
                                  {cit.retrieval_score.toFixed(3)}
                                </span>
                              )}
                            </div>
                            <p
                              className="mt-1.5 line-clamp-3 text-[11px] leading-relaxed"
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
                              className="mt-2 inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-[var(--accent)] hover:bg-[var(--accent-soft)]"
                            >
                              <ExternalLink className="h-3 w-3" aria-hidden="true" />
                              <span>Open source</span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </div>
        </aside>
      </div>
    </section>
  );
}
