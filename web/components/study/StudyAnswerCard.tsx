"use client";

import { useMemo, useState } from "react";
import {
  AlertCircle,
  BookOpen,
  Check,
  Copy,
  Download,
  Printer,
} from "lucide-react";
import { motion, useReducedMotion } from "motion/react";

import { getCleanHeadingPath } from "@/lib/citationLabel";
import { PRESS_TAP, REDUCED_FADE_TRANSITION, SPRING_GENTLE } from "@/lib/motion";
import {
  downloadMarkdownFile,
  formatStudyAnswerMarkdown,
} from "@/lib/studyExport";
import type { Citation, StudyAnswerResponse } from "@/lib/types";

interface StudyAnswerCardProps {
  answer: StudyAnswerResponse;
  idPrefix?: string;
  showExportActions?: boolean;
  onSelectCitation: (citation: Citation, index: number, layoutId: string) => void;
  onAskAnyway?: (question: string) => void;
}

export function StudyAnswerCard({
  answer,
  idPrefix = "study-ans",
  showExportActions = true,
  onSelectCitation,
  onAskAnyway,
}: StudyAnswerCardProps) {
  const reduced = useReducedMotion();
  const [copied, setCopied] = useState(false);

  const citationIndexMap = useMemo(() => {
    const map = new Map<string, number>();
    answer.citations.forEach((c, idx) => {
      if (!map.has(c.chunk_id)) {
        map.set(c.chunk_id, idx + 1);
      }
    });
    return map;
  }, [answer.citations]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(formatStudyAnswerMarkdown(answer));
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard unavailable
    }
  };

  const handleDownload = () => {
    const slug = answer.question
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 48);
    downloadMarkdownFile(
      `${slug || "study-answer"}-${answer.marks}m.md`,
      formatStudyAnswerMarkdown(answer)
    );
  };

  const renderInlineCitationChips = (pointCitations: Citation[], keyPrefix: string) => {
    const unique = pointCitations.filter(
      (c, idx, arr) => arr.findIndex((x) => x.chunk_id === c.chunk_id) === idx
    );
    if (unique.length === 0) return null;
    return (
      <span className="ml-1.5 inline-flex flex-wrap items-center gap-1 align-baseline no-print">
        {unique.map((cit) => {
          const num = citationIndexMap.get(cit.chunk_id) ?? 1;
          const layoutId = `${idPrefix}-${keyPrefix}-${cit.chunk_id}`;
          return (
            <button
              key={cit.chunk_id}
              type="button"
              onClick={() => onSelectCitation(cit, num - 1, layoutId)}
              title={`${cit.source_path}${cit.heading_path ? ` • ${cit.heading_path}` : ""}`}
              className="inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium transition hover:-translate-y-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
              style={{
                borderColor: "var(--border-hairline)",
                backgroundColor: "var(--accent-soft)",
                color: "var(--accent)",
              }}
            >
              [{num}]
            </button>
          );
        })}
      </span>
    );
  };

  const renderPrintFootnoteNumbers = (pointCitations: Citation[]) => {
    const nums = Array.from(
      new Set(
        pointCitations
          .map((c) => citationIndexMap.get(c.chunk_id))
          .filter((n): n is number => n !== undefined)
      )
    );
    if (nums.length === 0) return null;
    return (
      <sup className="hidden print:inline ml-0.5 text-[10px] font-semibold">
        {nums.map((n) => `[${n}]`).join("")}
      </sup>
    );
  };

  return (
    <motion.article
      initial={reduced ? { opacity: 0 } : { opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={reduced ? REDUCED_FADE_TRANSITION : SPRING_GENTLE}
      className="study-print-sheet rounded-2xl border p-5 sm:p-6"
      style={{
        backgroundColor: "var(--bg-surface-solid)",
        borderColor: "var(--border-hairline)",
        boxShadow: "var(--shadow-sm)",
      }}
    >
      <div className="flex flex-wrap items-start justify-between gap-3 border-b pb-3.5" style={{ borderColor: "var(--border-hairline)" }}>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span
              className="inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-semibold"
              style={{
                backgroundColor: "var(--accent-soft)",
                color: "var(--accent)",
              }}
            >
              {answer.marks} marks
            </span>
            <span
              className="text-xs font-medium"
              style={{
                color:
                  answer.status === "covered"
                    ? "var(--text-secondary)"
                    : "#f59e0b",
              }}
            >
              {answer.status === "covered" ? "Grounded in notes" : "Not covered"}
            </span>
          </div>
          <h3 className="mt-1.5 text-base font-semibold tracking-tight sm:text-lg">
            {answer.question}
          </h3>
        </div>

        {showExportActions && (
          <div className="no-print flex flex-wrap items-center gap-1.5">
            <motion.button
              type="button"
              whileTap={reduced ? undefined : PRESS_TAP}
              onClick={() => void handleCopy()}
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-xl border px-2.5 text-xs font-medium transition hover:bg-[var(--bg-elevated)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
              style={{ borderColor: "var(--border-hairline)" }}
            >
              {copied ? (
                <Check className="h-3.5 w-3.5 text-emerald-500" aria-hidden="true" />
              ) : (
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>{copied ? "Copied" : "Copy MD"}</span>
            </motion.button>
            <motion.button
              type="button"
              whileTap={reduced ? undefined : PRESS_TAP}
              onClick={handleDownload}
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-xl border px-2.5 text-xs font-medium transition hover:bg-[var(--bg-elevated)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
              style={{ borderColor: "var(--border-hairline)" }}
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>.md</span>
            </motion.button>
            <motion.button
              type="button"
              whileTap={reduced ? undefined : PRESS_TAP}
              onClick={() => window.print()}
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-xl border px-2.5 text-xs font-medium transition hover:bg-[var(--bg-elevated)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
              style={{ borderColor: "var(--border-hairline)" }}
            >
              <Printer className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Save PDF</span>
            </motion.button>
          </div>
        )}
      </div>

      {answer.status === "not_covered" ? (
        <div
          className="mt-4 flex flex-col gap-3 rounded-xl border p-4 text-sm"
          style={{
            borderColor: "rgba(245, 158, 11, 0.28)",
            backgroundColor: "rgba(245, 158, 11, 0.08)",
          }}
        >
          <div className="flex items-start gap-2.5">
            <AlertCircle
              className="mt-0.5 h-4 w-4 shrink-0 text-amber-500"
              aria-hidden="true"
            />
            <p className="leading-relaxed">{answer.explanation}</p>
          </div>
          {onAskAnyway && (
            <div className="no-print">
              <button
                type="button"
                onClick={() => onAskAnyway(answer.question)}
                className="inline-flex min-h-[34px] items-center rounded-xl border px-3 text-xs font-medium transition hover:bg-[var(--bg-surface-solid)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                style={{ borderColor: "var(--border-hairline)" }}
              >
                Ask anyway in normal chat
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="mt-4 space-y-4 text-sm leading-relaxed">
          {answer.definition && (
            <p>
              <span className="font-semibold">Definition: </span>
              {answer.definition}
            </p>
          )}

          {answer.intro && (
            <p style={{ color: "var(--text-primary)" }}>{answer.intro}</p>
          )}

          {answer.sections.map((section, sIdx) => (
            <div key={sIdx} className="space-y-2">
              {section.heading && (
                <h4 className="text-sm font-semibold tracking-tight">
                  {section.heading}
                </h4>
              )}
              <ul className="list-disc space-y-2 pl-5">
                {section.points.map((pt, pIdx) => (
                  <li key={pIdx}>
                    <span>{pt.text}</span>
                    {renderPrintFootnoteNumbers(pt.citations)}
                    {renderInlineCitationChips(pt.citations, `s${sIdx}-p${pIdx}`)}
                  </li>
                ))}
              </ul>
            </div>
          ))}

          {answer.example && answer.example.text && (
            <div
              className="rounded-xl border px-4 py-3 text-sm"
              style={{
                borderColor: "var(--border-hairline)",
                backgroundColor: "var(--bg-elevated)",
              }}
            >
              <span className="font-semibold">Example: </span>
              <span>{answer.example.text}</span>
              {renderPrintFootnoteNumbers(answer.example.citations)}
              {renderInlineCitationChips(answer.example.citations, "ex")}
            </div>
          )}

          {answer.conclusion && (
            <p>
              <span className="font-semibold">Conclusion: </span>
              {answer.conclusion}
            </p>
          )}

          {answer.citations.length > 0 && (
            <div
              className="border-t pt-3.5"
              style={{ borderColor: "var(--border-hairline)" }}
            >
              <p
                className="mb-2 text-[11px] font-semibold uppercase tracking-wider"
                style={{ color: "var(--text-tertiary)" }}
              >
                Sources ({answer.citations.length})
              </p>
              <div className="no-print flex flex-wrap gap-1.5">
                {answer.citations.map((cit, cIdx) => {
                  const layoutId = `${idPrefix}-src-${cIdx}-${cit.chunk_id}`;
                  return (
                    <motion.button
                      key={cit.chunk_id}
                      type="button"
                      layoutId={layoutId}
                      whileHover={reduced ? undefined : { y: -1 }}
                      whileTap={reduced ? undefined : PRESS_TAP}
                      onClick={() => onSelectCitation(cit, cIdx, layoutId)}
                      className="inline-flex min-h-[32px] max-w-full items-center gap-1.5 rounded-xl border px-2.5 py-1 text-xs transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                      style={{
                        borderColor: "var(--border-hairline)",
                        backgroundColor: "var(--bg-elevated)",
                      }}
                    >
                      <BookOpen
                        className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]"
                        aria-hidden="true"
                      />
                      <span className="truncate font-medium">
                        [{cIdx + 1}] {cit.source_path}
                      </span>
                      {(() => {
                        const pagePart =
                          typeof cit.page_number === "number"
                            ? `Page ${cit.page_number}`
                            : null;
                        const cleanHeading = getCleanHeadingPath(
                          cit.heading_path,
                          cit.page_number
                        );
                        const suffix = [pagePart, cleanHeading]
                          .filter(Boolean)
                          .join(" · ");
                        return suffix ? (
                          <span
                            className="hidden truncate sm:inline"
                            style={{ color: "var(--text-tertiary)" }}
                          >
                            · {suffix}
                          </span>
                        ) : null;
                      })()}
                    </motion.button>
                  );
                })}
              </div>

              <ol className="study-print-footnotes mt-2 hidden list-decimal space-y-1.5 pl-5 text-xs print:block">
                {answer.citations.map((cit) => (
                  <li key={cit.chunk_id}>
                    <strong>{cit.source_path}</strong>
                    {cit.heading_path ? ` (${cit.heading_path})` : ""}:{" "}
                    <span>{cit.text}</span>
                  </li>
                ))}
              </ol>
            </div>
          )}
        </div>
      )}
    </motion.article>
  );
}
