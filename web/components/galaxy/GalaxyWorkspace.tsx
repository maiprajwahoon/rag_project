"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Compass,
  ExternalLink,
  Loader2,
  Menu,
  MessageSquare,
  RotateCcw,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import { useReducedMotion } from "motion/react";

import { fetchIdeaGalaxy } from "@/lib/api";
import type {
  Citation,
  Conversation,
  GalaxyResponse,
  GalaxyStar,
  ThemePreference,
} from "@/lib/types";

import { getCleanHeadingPath } from "@/lib/citationLabel";
import { ThemeToggle } from "../ThemeToggle";
import { GalaxyCanvas, type ProjectedStarPoint } from "./GalaxyCanvas";

interface GalaxyWorkspaceProps {
  sessionId: string | null;
  hasDocuments: boolean;
  selectedDocIds: string[];
  activeConversation: Conversation | null;
  paused?: boolean;
  themePreference: ThemePreference;
  onCycleTheme: () => void;
  onOpenMobileSidebar: () => void;
  onSelectCitation: (
    citation: Citation,
    index: number,
    layoutId: string,
    answerText?: string
  ) => void;
  onReturnToChat: () => void;
}

function starToCitation(star: GalaxyStar): Citation {
  return {
    chunk_id: star.chunk_id,
    source_path: star.filename,
    heading_path: star.heading_path,
    text: star.text,
    score: star.score ?? undefined,
    page_number: star.page_number ?? null,
    char_start: star.char_start ?? null,
    char_end: star.char_end ?? null,
  };
}

function HighlightedSnippet({ text, query }: { text: string; query: string }) {
  const cleanQ = query.trim();
  if (!cleanQ) {
    return <>{text}</>;
  }
  const tokens = Array.from(
    new Set(
      cleanQ
        .split(/\s+/)
        .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, ""))
        .filter((t) => t.length >= 2)
    )
  );
  if (tokens.length === 0) return <>{text}</>;
  const regex = new RegExp(`(${tokens.join("|")})`, "gi");
  const parts = text.split(regex);
  return (
    <>
      {parts.map((part, idx) =>
        idx % 2 === 1 ? (
          <mark
            key={idx}
            className="rounded bg-[var(--accent-soft)] px-0.5 text-[var(--text-primary)]"
          >
            {part}
          </mark>
        ) : (
          part
        )
      )}
    </>
  );
}

export function GalaxyWorkspace({
  sessionId,
  hasDocuments,
  selectedDocIds,
  activeConversation,
  paused = false,
  themePreference,
  onCycleTheme,
  onOpenMobileSidebar,
  onSelectCitation,
  onReturnToChat,
}: GalaxyWorkspaceProps) {
  const reduced = Boolean(useReducedMotion());
  const [data, setData] = useState<GalaxyResponse | null>(null);
  const [loadedKey, setLoadedKey] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [queryInput, setQueryInput] = useState("");
  const [activeQuery, setActiveQuery] = useState("");
  const [filterDocId, setFilterDocId] = useState<string>("");
  const [hoveredStarId, setHoveredStarId] = useState<string | null>(null);
  const [focusedStarId, setFocusedStarId] = useState<string | null>(null);
  const [focusedDocId, setFocusedDocId] = useState<string | null>(null);
  const [resetSignal, setResetSignal] = useState(0);
  const [showTraceLines, setShowTraceLines] = useState(true);
  const [projectedCoords, setProjectedCoords] = useState<
    Record<string, ProjectedStarPoint>
  >({});
  const [projectedGalaxies, setProjectedGalaxies] = useState<
    Record<string, ProjectedStarPoint>
  >({});
  const [traceLines, setTraceLines] = useState<
    Array<{
      id: string;
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      starId: string;
      color: string;
    }>
  >([]);

  const traceSentenceRefs = useRef<Record<string, HTMLElement | null>>({});
  const overlayRef = useRef<SVGSVGElement | null>(null);

  const effectiveDocIds = useMemo(() => {
    if (filterDocId) return [filterDocId];
    return selectedDocIds.length > 0 ? selectedDocIds : undefined;
  }, [filterDocId, selectedDocIds]);

  const desiredKey =
    sessionId && hasDocuments
      ? `${sessionId}|${(effectiveDocIds ?? []).join(",")}|${activeQuery}`
      : "";
  const loading = Boolean(desiredKey) && loadedKey !== desiredKey && !error;

  useEffect(() => {
    if (!sessionId || !hasDocuments) {
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    const requestKey = `${sessionId}|${(effectiveDocIds ?? []).join(",")}|${activeQuery}`;

    fetchIdeaGalaxy(sessionId, {
      docIds: effectiveDocIds,
      q: activeQuery,
      signal: controller.signal,
    })
      .then((res) => {
        if (cancelled) return;
        setData(res);
        setError(null);
        setLoadedKey(requestKey);
        if (activeQuery.trim()) {
          const topMatch = res.stars
            .filter((s) => s.matched)
            .sort((a, b) => (b.score ?? 0) - (a.score ?? 0))[0];
          setFocusedStarId(topMatch ? topMatch.star_id : null);
          setFocusedDocId(null);
        } else {
          setFocusedStarId(null);
          setFocusedDocId(null);
        }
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
  }, [sessionId, hasDocuments, effectiveDocIds, activeQuery]);

  const galaxies = useMemo(() => data?.galaxies ?? [], [data]);
  const isMultiGalaxy = galaxies.length > 1;

  const displayedResults = useMemo(() => {
    if (!data) return [];
    let stars = [...data.stars];
    if (focusedDocId && !activeQuery.trim()) {
      stars = stars.filter((s) => s.doc_id === focusedDocId);
    }
    if (activeQuery.trim()) {
      const matched = stars
        .filter((s) => s.matched)
        .sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
      return matched.length > 0
        ? matched
        : stars.sort((a, b) => (b.score ?? 0) - (a.score ?? 0)).slice(0, 12);
    }
    return stars.slice(0, 40);
  }, [data, activeQuery, focusedDocId]);

  // Cited sentences from the latest cited assistant answer in the active conversation
  const citedSentences = useMemo(() => {
    if (!activeConversation || !data) return [];
    const lastCited = [...activeConversation.messages]
      .reverse()
      .find(
        (m) => m.role === "assistant" && !m.refused && (m.citations?.length ?? 0) > 0
      );
    if (!lastCited || !lastCited.citations) return [];

    const indexById = new Map<string, Citation>();
    lastCited.citations.forEach((cit) => {
      indexById.set(cit.chunk_id, cit);
    });

    const starByChunkId = new Map<string, GalaxyStar>();
    for (const s of data.stars) {
      if (!starByChunkId.has(s.chunk_id)) {
        starByChunkId.set(s.chunk_id, s);
      }
    }

    const lines = lastCited.content
      .split(/(?<=[.!?])\s+|\n+/)
      .map((s) => s.trim())
      .filter(Boolean);

    const out: Array<{
      id: string;
      text: string;
      star: GalaxyStar;
      citation: Citation;
    }> = [];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const matches = Array.from(line.matchAll(/\[([^\[\]]+)\]/g));
      for (const m of matches) {
        const ids = m[1].split(",").map((s) => s.trim());
        for (const rawId of ids) {
          const cit =
            indexById.get(rawId) ??
            (/^\d+$/.test(rawId)
              ? lastCited.citations[Number(rawId) - 1]
              : undefined);
          if (!cit) continue;
          const star = starByChunkId.get(cit.chunk_id);
          if (star) {
            out.push({
              id: `trace-${i}-${cit.chunk_id}`,
              text: line.slice(0, 120),
              star,
              citation: cit,
            });
            break;
          }
        }
      }
    }
    return out.slice(0, 6);
  }, [activeConversation, data]);

  useEffect(() => {
    const raf = window.requestAnimationFrame(() => {
      if (!showTraceLines || citedSentences.length === 0) {
        setTraceLines([]);
        return;
      }
      const lines: Array<{
        id: string;
        x1: number;
        y1: number;
        x2: number;
        y2: number;
        starId: string;
        color: string;
      }> = [];
      for (const item of citedSentences) {
        const el = traceSentenceRefs.current[item.id];
        const target = projectedCoords[item.star.star_id];
        if (!el || !target || !target.visible) continue;
        const rect = el.getBoundingClientRect();
        lines.push({
          id: item.id,
          x1: rect.right,
          y1: rect.top + rect.height / 2,
          x2: target.x,
          y2: target.y,
          starId: item.star.star_id,
          color: item.star.color,
        });
      }
      setTraceLines(lines);
    });
    return () => window.cancelAnimationFrame(raf);
  }, [showTraceLines, citedSentences, projectedCoords]);

  const activeStar = useMemo(() => {
    if (!data) return null;
    const id = hoveredStarId ?? focusedStarId;
    return id ? data.stars.find((s) => s.star_id === id) ?? null : null;
  }, [data, hoveredStarId, focusedStarId]);

  const handleKeyNavigation = (event: React.KeyboardEvent) => {
    if (displayedResults.length === 0) return;
    const currentIdx = displayedResults.findIndex(
      (s) => s.star_id === (focusedStarId ?? hoveredStarId)
    );
    if (event.key === "ArrowDown") {
      event.preventDefault();
      const next = displayedResults[(currentIdx + 1) % displayedResults.length];
      setFocusedStarId(next.star_id);
      setHoveredStarId(next.star_id);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      const prev =
        displayedResults[
          (currentIdx - 1 + displayedResults.length) % displayedResults.length
        ];
      setFocusedStarId(prev.star_id);
      setHoveredStarId(prev.star_id);
    } else if (event.key === "Enter" && activeStar) {
      event.preventDefault();
      onSelectCitation(starToCitation(activeStar), 1, `galaxy-${activeStar.star_id}`, activeStar.text);
    } else if (event.key === "Escape") {
      setFocusedStarId(null);
      setHoveredStarId(null);
    }
  };

  return (
    <section
      aria-label="Idea Galaxy 3D document explorer"
      onKeyDown={handleKeyNavigation}
      className="relative flex min-w-0 flex-1 flex-col overflow-hidden"
    >
      {/* Top toolbar */}
      <header
        className="glass-surface z-20 flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3"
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
            {data && (
              <p className="text-[11px]" style={{ color: "var(--text-tertiary)" }}>
                {isMultiGalaxy
                  ? `${galaxies.length} document galaxies · ${data.total_stars} stars from ${data.total_chunks} chunks`
                  : `${data.total_stars} ${data.granularity}-stars from ${data.total_chunks} chunks`}
              </p>
            )}
          </div>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            setActiveQuery(queryInput);
          }}
          className="flex flex-1 flex-wrap items-center justify-end gap-2"
        >
          <div className="relative flex min-w-[200px] max-w-sm flex-1 items-center">
            <Search
              className="pointer-events-none absolute left-3 h-3.5 w-3.5"
              style={{ color: "var(--text-tertiary)" }}
              aria-hidden="true"
            />
            <input
              type="text"
              value={queryInput}
              onChange={(e) => setQueryInput(e.target.value)}
              placeholder="Search ideas inside your galaxy..."
              aria-label="Search inside Idea Galaxy"
              className="h-9 w-full rounded-xl border pl-8 pr-8 text-xs focus:outline-none focus:ring-2 focus:ring-[var(--accent)]"
              style={{
                backgroundColor: "var(--bg-elevated)",
                borderColor: "var(--border-hairline)",
                color: "var(--text-primary)",
              }}
            />
            {(queryInput || activeQuery) && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => {
                  setQueryInput("");
                  setActiveQuery("");
                  setFocusedStarId(null);
                }}
                className="absolute right-2 rounded p-0.5 hover:bg-[var(--bg-surface-solid)]"
                style={{ color: "var(--text-tertiary)" }}
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
          </div>

          {data && data.documents.length > 0 && (
            <select
              aria-label="Filter galaxy by document"
              value={filterDocId}
              onChange={(e) => setFilterDocId(e.target.value)}
              className="h-9 max-w-[180px] rounded-xl border px-2.5 text-xs focus:outline-none focus:ring-2 focus:ring-[var(--accent)]"
              style={{
                backgroundColor: "var(--bg-elevated)",
                borderColor: "var(--border-hairline)",
                color: "var(--text-primary)",
              }}
            >
              <option value="">All documents ({data.documents.length})</option>
              {data.documents.map((d) => (
                <option key={d.doc_id} value={d.doc_id}>
                  {d.filename}
                </option>
              ))}
            </select>
          )}

          <button
            type="button"
            onClick={() => {
              setFocusedStarId(null);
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
            <span className="hidden sm:inline">Reset view</span>
          </button>

          <button
            type="button"
            onClick={onReturnToChat}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl border px-3 text-xs font-medium transition hover:bg-[var(--bg-elevated)]"
            style={{
              borderColor: "var(--border-hairline)",
              color: "var(--text-primary)",
            }}
          >
            <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Chat</span>
          </button>

          <ThemeToggle preference={themePreference} onCycle={onCycleTheme} compact />
        </form>
      </header>

      {/* Main split: 3D canvas + results sidebar */}
      <div className="relative flex min-h-0 flex-1 flex-col lg:flex-row">
        <div
          className="relative min-h-[340px] flex-1 overflow-hidden"
          style={{
            background:
              "radial-gradient(circle at 50% 45%, rgba(96,165,250,0.12), transparent 68%)",
          }}
        >
          {!hasDocuments ? (
            <div className="flex h-full flex-col items-center justify-center p-8 text-center">
              <Compass
                className="mb-3 h-8 w-8 text-[var(--accent)]"
                aria-hidden="true"
              />
              <h2 className="text-base font-semibold" style={{ color: "var(--text-primary)" }}>
                Upload a document to launch your Idea Galaxy
              </h2>
              <p className="mt-1 max-w-md text-xs" style={{ color: "var(--text-secondary)" }}>
                Small documents (&lt;30 chunks) render one glowing star per sentence;
                larger collections map every chunk by semantic topic.
              </p>
            </div>
          ) : loading && !data ? (
            <div className="flex h-full items-center justify-center gap-2 text-xs">
              <Loader2 className="h-4 w-4 animate-spin text-[var(--accent)]" />
              <span style={{ color: "var(--text-secondary)" }}>
                Projecting embeddings into 3D space...
              </span>
            </div>
          ) : error ? (
            <div className="flex h-full flex-col items-center justify-center p-8 text-center text-xs text-rose-500">
              <p>{error}</p>
            </div>
          ) : data ? (
            <GalaxyCanvas
              stars={data.stars}
              galaxies={galaxies}
              hasQuery={Boolean(activeQuery.trim())}
              focusedStarId={focusedStarId}
              focusedDocId={focusedDocId}
              hoveredStarId={hoveredStarId}
              resetSignal={resetSignal}
              reducedMotion={reduced}
              paused={paused}
              onHoverStar={setHoveredStarId}
              onSelectStar={(star) => {
                setFocusedStarId(star.star_id);
                setFocusedDocId(star.doc_id);
                onSelectCitation(starToCitation(star), 1, `galaxy-${star.star_id}`, star.text);
              }}
              onFallbackToChat={onReturnToChat}
              onProjectedCoords={
                showTraceLines && citedSentences.length > 0 ? setProjectedCoords : undefined
              }
              onProjectedGalaxies={isMultiGalaxy ? setProjectedGalaxies : undefined}
            />
          ) : null}

          {/* Floating clickable 3D galaxy labels when multiple document galaxies exist */}
          {isMultiGalaxy &&
            galaxies.map((galaxy) => {
              const pos = projectedGalaxies[galaxy.doc_id];
              if (!pos || !pos.visible) return null;
              const isFocused = focusedDocId === galaxy.doc_id;
              return (
                <button
                  key={`galaxy-label-${galaxy.doc_id}`}
                  type="button"
                  onClick={() => {
                    setFocusedStarId(null);
                    setFocusedDocId((prev) =>
                      prev === galaxy.doc_id ? null : galaxy.doc_id
                    );
                    if (isFocused) {
                      setResetSignal((n) => n + 1);
                    }
                  }}
                  style={{
                    left: `${Math.round(pos.x)}px`,
                    top: `${Math.max(54, Math.round(pos.y - 28))}px`,
                    borderColor: isFocused ? galaxy.color : "var(--border-hairline)",
                    color: "var(--text-primary)",
                  }}
                  className="glass-surface absolute z-10 inline-flex -translate-x-1/2 -translate-y-1/2 items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium shadow-sm transition hover:scale-105"
                >
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{ backgroundColor: galaxy.color }}
                  />
                  <span className="max-w-[140px] truncate">{galaxy.filename}</span>
                  <span style={{ color: "var(--text-tertiary)" }}>
                    {galaxy.star_count}
                  </span>
                </button>
              );
            })}

          {/* Document galaxy pills (when > 1 doc) or topic cluster legend (single doc) */}
          {data && (isMultiGalaxy || data.clusters.length > 0) && (
            <div className="pointer-events-auto absolute left-3 top-3 z-10 flex max-w-[72%] flex-wrap gap-1.5">
              {isMultiGalaxy
                ? galaxies.map((galaxy) => {
                    const isFocused = focusedDocId === galaxy.doc_id;
                    return (
                      <button
                        key={galaxy.doc_id}
                        type="button"
                        onClick={() => {
                          setFocusedStarId(null);
                          setFocusedDocId((prev) =>
                            prev === galaxy.doc_id ? null : galaxy.doc_id
                          );
                          if (isFocused) {
                            setResetSignal((n) => n + 1);
                          }
                        }}
                        aria-pressed={isFocused}
                        className="glass-surface inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition hover:border-[var(--accent)]"
                        style={{
                          borderColor: isFocused
                            ? galaxy.color
                            : "var(--border-hairline)",
                          color: "var(--text-primary)",
                          boxShadow: isFocused ? "var(--shadow-sm)" : undefined,
                        }}
                      >
                        <span
                          className="h-2 w-2 rounded-full"
                          style={{ backgroundColor: galaxy.color }}
                        />
                        <span className="max-w-[150px] truncate">
                          {galaxy.filename}
                        </span>{" "}
                        <span style={{ color: "var(--text-tertiary)" }}>
                          {galaxy.star_count}★
                        </span>
                      </button>
                    );
                  })
                : data.clusters.map((cluster) => (
                    <span
                      key={cluster.cluster_id}
                      className="glass-surface inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium"
                      style={{
                        borderColor: "var(--border-hairline)",
                        color: "var(--text-primary)",
                      }}
                    >
                      <span
                        className="h-2 w-2 rounded-full"
                        style={{ backgroundColor: cluster.color }}
                      />
                      <span>{cluster.label}</span>
                    </span>
                  ))}
            </div>
          )}

          {/* Cited answer -> 3D star trace overlay */}
          {citedSentences.length > 0 && (
            <div className="glass-surface absolute bottom-3 left-3 z-20 max-w-xs rounded-2xl border p-3 text-xs">
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <span className="font-semibold" style={{ color: "var(--text-primary)" }}>
                  Answer → Star trace
                </span>
                <button
                  type="button"
                  onClick={() => setShowTraceLines((v) => !v)}
                  className="text-[11px] text-[var(--accent)] hover:underline"
                >
                  {showTraceLines ? "Hide lines" : "Show lines"}
                </button>
              </div>
              <ul className="space-y-1">
                {citedSentences.map((item, idx) => (
                  <li key={item.id}>
                    <button
                      ref={(el) => {
                        traceSentenceRefs.current[item.id] = el;
                      }}
                      type="button"
                      onMouseEnter={() => setHoveredStarId(item.star.star_id)}
                      onMouseLeave={() => setHoveredStarId(null)}
                      onClick={() => {
                        setFocusedStarId(item.star.star_id);
                        onSelectCitation(item.citation, idx + 1, `trace-cit-${idx}`, item.text);
                      }}
                      className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1 text-left transition hover:bg-[var(--bg-elevated)]"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      <span className="truncate">{item.text}</span>
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: item.star.color }}
                      />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Hover star HUD preview */}
          {activeStar && (
            <div
              className="glass-surface absolute right-3 top-3 z-20 max-w-xs rounded-2xl border p-3 text-xs"
              style={{
                borderColor: "var(--border-hairline)",
                boxShadow: "var(--shadow-md)",
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="truncate font-semibold" style={{ color: "var(--text-primary)" }}>
                  {activeStar.filename}
                </span>
                <span className="shrink-0 text-[10px]" style={{ color: "var(--text-tertiary)" }}>
                  {typeof activeStar.page_number === "number"
                    ? `Page ${activeStar.page_number}`
                    : "page unavailable"}
                </span>
              </div>
              {getCleanHeadingPath(activeStar.heading_path, activeStar.page_number) && (
                <p className="mt-0.5 truncate text-[11px] text-[var(--accent)]">
                  {getCleanHeadingPath(activeStar.heading_path, activeStar.page_number)}
                </p>
              )}
              <p className="mt-1.5 line-clamp-3 text-[11px]" style={{ color: "var(--text-secondary)" }}>
                <HighlightedSnippet text={activeStar.highlight} query={activeQuery} />
              </p>
              <button
                type="button"
                onClick={() =>
                  onSelectCitation(
                    starToCitation(activeStar),
                    1,
                    `hud-${activeStar.star_id}`,
                    activeStar.text
                  )
                }
                className="mt-2 inline-flex items-center gap-1 text-[11px] font-medium text-[var(--accent)] hover:underline"
              >
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
                <span>Open source</span>
              </button>
            </div>
          )}
        </div>

        {/* Side results list */}
        <aside
          aria-label="Galaxy search results"
          className="glass-surface flex max-h-[42vh] w-full flex-col border-t lg:max-h-none lg:w-80 lg:border-l lg:border-t-0"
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
              {activeQuery.trim() ? `Matches (${displayedResults.length})` : `Stars (${displayedResults.length})`}
            </span>
            <span className="text-[11px] font-normal" style={{ color: "var(--text-tertiary)" }}>
              Arrow keys · Enter
            </span>
          </div>
          <ul className="flex-1 space-y-2 overflow-y-auto p-3">
            {displayedResults.map((star, idx) => {
              const isHighlighted =
                hoveredStarId === star.star_id || focusedStarId === star.star_id;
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
                    onClick={() => setFocusedStarId(star.star_id)}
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
                    {getCleanHeadingPath(star.heading_path, star.page_number) && (
                      <p className="mt-0.5 truncate text-[11px] text-[var(--accent)]">
                        {getCleanHeadingPath(star.heading_path, star.page_number)}
                      </p>
                    )}
                    <p
                      className="mt-1.5 line-clamp-3 text-[11px] leading-relaxed"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      <HighlightedSnippet text={star.highlight} query={activeQuery} />
                    </p>
                  </button>
                  <div className="mt-2 flex items-center justify-between">
                    <span className="text-[10px]" style={{ color: "var(--text-tertiary)" }}>
                      {star.cluster_label}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        onSelectCitation(
                          starToCitation(star),
                          idx + 1,
                          `galaxy-list-${star.star_id}`,
                          star.text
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
        </aside>
      </div>

      {/* Fixed viewport SVG overlay drawing lines from cited sentences to projected 3D stars */}
      {traceLines.length > 0 && (
        <svg
          ref={overlayRef}
          aria-hidden="true"
          className="pointer-events-none fixed inset-0 z-10 h-full w-full"
        >
          {traceLines.map((line) => {
            const cx = (line.x1 + line.x2) / 2;
            const d = `M ${line.x1} ${line.y1} C ${cx} ${line.y1}, ${cx} ${line.y2}, ${line.x2} ${line.y2}`;
            const active = hoveredStarId === line.starId || focusedStarId === line.starId;
            return (
              <path
                key={line.id}
                d={d}
                fill="none"
                stroke={line.color}
                strokeWidth={active ? 2.5 : 1.5}
                strokeDasharray={reduced ? undefined : "5 4"}
                strokeOpacity={active ? 0.95 : 0.45}
              />
            );
          })}
        </svg>
      )}
    </section>
  );
}
