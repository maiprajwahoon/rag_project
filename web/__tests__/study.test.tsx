import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { StudyAnswerCard } from "@/components/study/StudyAnswerCard";
import { StudyBankTab } from "@/components/study/StudyBankTab";
import {
  isCardDue,
  previewRatingDays,
  reviewFlashcard,
} from "@/lib/spacedRepetition";
import {
  formatBankAnswersMarkdown,
  formatStudyAnswerMarkdown,
} from "@/lib/studyExport";
import type { StudyAnswerResponse, StudyBankResponse } from "@/lib/types";

describe("Spaced repetition scheduling (1, 3, 7, 14 days)", () => {
  it("progresses through 1, 3, 7, 14 day intervals and resets on again", () => {
    const start = new Date("2026-01-01T12:00:00Z");

    const sGood1 = reviewFlashcard(undefined, "good", start);
    expect(sGood1.intervalDays).toBe(3);
    expect(isCardDue(sGood1, new Date("2026-01-02T12:00:00Z"))).toBe(false);
    expect(isCardDue(sGood1, new Date("2026-01-04T12:00:00Z"))).toBe(true);

    const sGood2 = reviewFlashcard(sGood1, "good", start);
    expect(sGood2.intervalDays).toBe(7);

    const sGood3 = reviewFlashcard(sGood2, "good", start);
    expect(sGood3.intervalDays).toBe(14);

    // Stays capped at 14 days on subsequent good/easy ratings
    const sCapped = reviewFlashcard(sGood3, "easy", start);
    expect(sCapped.intervalDays).toBe(14);

    // Again resets back to 1 day
    const sAgain = reviewFlashcard(sCapped, "again", start);
    expect(sAgain.intervalDays).toBe(1);
    expect(previewRatingDays(sAgain, "good")).toBe(3);
    expect(previewRatingDays(sAgain, "easy")).toBe(7);
  });
});

describe("Study Markdown export formatting", () => {
  const coveredAnswer: StudyAnswerResponse = {
    question: "Explain HTTP idempotency",
    marks: 5,
    status: "covered",
    explanation: "",
    definition: "",
    intro: "Idempotent methods leave server state unchanged across retries.",
    sections: [
      {
        heading: "",
        points: [
          {
            text: "GET, PUT, and DELETE are idempotent by specification.",
            citations: [
              {
                chunk_id: "c1",
                source_path: "http-notes.md",
                heading_path: "Methods",
                text: "GET, PUT, and DELETE are idempotent.",
              },
            ],
          },
        ],
      },
    ],
    example: null,
    conclusion: "Safely retry idempotent calls over unreliable networks.",
    citations: [
      {
        chunk_id: "c1",
        source_path: "http-notes.md",
        heading_path: "Methods",
        text: "GET, PUT, and DELETE are idempotent.",
      },
    ],
    retrieval_scores: [0.89],
  };

  it("formats cited study answers and not_covered flags cleanly as Markdown", () => {
    const md = formatStudyAnswerMarkdown(coveredAnswer);
    expect(md).toContain("# Explain HTTP idempotency (5 marks)");
    expect(md).toContain(
      "- GET, PUT, and DELETE are idempotent by specification. [1]"
    );
    expect(md).toContain("## Citations");
    expect(md).toContain("[1] **http-notes.md** (Methods):");

    const uncovered: StudyAnswerResponse = {
      ...coveredAnswer,
      status: "not_covered",
      explanation: "Not covered in your notes. No matching chunk.",
      intro: "",
      sections: [],
      conclusion: "",
      citations: [],
    };
    const combined = formatBankAnswersMarkdown([coveredAnswer, uncovered]);
    expect(combined).toContain("---");
    expect(combined).toContain("> **Not covered in your notes:**");
  });
});

describe("Study UI coverage gap & answer card interactions", () => {
  it("lists uncovered/partial questions and forwards 'Ask anyway' click", () => {
    const onAskAnyway = vi.fn();
    const report: StudyBankResponse = {
      total_parsed: 2,
      truncated: false,
      summary: { covered: 1, partial: 0, not_covered: 1 },
      items: [
        {
          index: 0,
          question: "Define HTTP",
          status: "covered",
          top_score: 0.91,
          reason: "Found in lecture 1.",
          matched_sources: ["http.md"],
        },
        {
          index: 1,
          question: "Explain quantum cryptography",
          status: "not_covered",
          top_score: 0.12,
          reason: "Low retrieval support.",
          matched_sources: [],
        },
      ],
    };

    render(
      <StudyBankTab
        hasDocuments
        loading={false}
        error={null}
        report={report}
        answers={[]}
        batchProgress={null}
        onAnalyze={vi.fn(async () => {})}
        onGenerateBatch={vi.fn(async () => {})}
        onAskAnyway={onAskAnyway}
        onSelectCitation={vi.fn()}
      />
    );

    expect(
      screen.getByText(/What my notes don't cover \(1\)/i)
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Ask anyway/i }));
    expect(onAskAnyway).toHaveBeenCalledWith("Explain quantum cryptography");
  });

  it("renders Copy MD, .md, and Save PDF export buttons on StudyAnswerCard", () => {
    render(
      <StudyAnswerCard
        answer={{
          question: "Define REST",
          marks: 3,
          status: "covered",
          explanation: "",
          definition: "REST is an architectural style.",
          intro: "",
          sections: [],
          example: null,
          conclusion: "",
          citations: [],
          retrieval_scores: [0.85],
        }}
        onSelectCitation={vi.fn()}
      />
    );

    expect(screen.getByRole("button", { name: /Copy MD/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /\.md/i })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Save PDF/i })
    ).toBeInTheDocument();
  });
});
