import { describe, expect, it } from "vitest";

import { applyDomTextLayerHighlights } from "@/components/PdfSourceViewer";
import {
  findNormalizedMatch,
  normalizeForSearch,
  pickHighlightSentences,
} from "@/lib/highlightMatcher";

const PROJECT_REPORT_CHUNK = `## Page 1

Project Status Report
Evaluation: held-out set (35 questions)
Answer and judge model: gemini-3.5-flash-lite.
•
Faithfulness: 0.854 (n=27)
•
Answer relevance: 1.000 (n=27)
•
Refusal accuracy: 0.971, 95% CI 0.855 to 0.995 (n=35)
•
7 of 7 unanswerable questions refused; 1 of 28 answerable questions wrongly refused
•
Average latency 2422.5 ms; median 1589.3 ms`;

describe("highlightMatcher", () => {
  it("picks only the sentence supporting the answer from project_report.pdf chunk", () => {
    const answer = "The refusal accuracy was 0.971 (95% CI 0.855 to 0.995 across 35 questions).";
    const result = pickHighlightSentences(PROJECT_REPORT_CHUNK, answer, "doc1::0000", 1);

    expect(result.confident).toBe(true);
    expect(result.sentences).toEqual(["Refusal accuracy: 0.971, 95% CI 0.855 to 0.995 (n=35)"]);
  });

  it("matches across line breaks, spacing differences, hyphens, and curly quotes", () => {
    const pageText =
      "We used a\nheld-\nout set and “strict”\u00A0rules — zero   tuning applied.";
    const needle = 'held-out set and "strict" rules - zero tuning applied.';

    const match = findNormalizedMatch(pageText, needle);
    expect(match).not.toBeNull();
    expect(match!.start).toBeGreaterThanOrEqual(0);
    expect(match!.end).toBeGreaterThan(match!.start);
    expect(normalizeForSearch(pageText.slice(match!.start, match!.end))).toContain("held-out");
    expect(normalizeForSearch(pageText.slice(match!.start, match!.end))).toContain('"strict"');
  });

  it("matches across hyphen-vs-space splits cleanly", () => {
    const pageText = "The long-term contract requires annual calibration.";
    const needle = "The long term contract requires annual calibration.";
    const match = findNormalizedMatch(pageText, needle);
    expect(match).not.toBeNull();
  });

  it("returns confident=false when no chunk sentence matches the answer", () => {
    const result = pickHighlightSentences(
      PROJECT_REPORT_CHUNK,
      "Solar panels produce 420 kilowatts in summer.",
      "doc1::0000",
      1
    );
    expect(result.confident).toBe(false);
    expect(result.sentences).toEqual([]);
  });

  it("highlights only matched spans across line breaks inside a PDF.js text layer and scrolls to first mark", () => {
    const root = document.createElement("div");
    const layer = document.createElement("div");
    layer.className = "react-pdf__Page__textContent";

    const s1 = document.createElement("span");
    s1.textContent = "Faithfulness: 0.854 (n=27)";
    const s2 = document.createElement("span");
    s2.textContent = "Refusal accuracy: 0.971, 95% CI";
    const s3 = document.createElement("span");
    s3.textContent = "0.855 to 0.995 (n=35)";
    const s4 = document.createElement("span");
    s4.textContent = "Average latency 2422.5 ms";

    layer.append(s1, s2, s3, s4);
    root.appendChild(layer);

    let scrolled = false;
    Element.prototype.scrollIntoView = () => {
      scrolled = true;
    };

    const answer = "Refusal accuracy was 0.971 (95% CI 0.855 to 0.995, n=35).";
    const { sentences, confident } = pickHighlightSentences(
      PROJECT_REPORT_CHUNK,
      answer,
      "doc1::0000",
      1
    );
    expect(confident).toBe(true);

    const count = applyDomTextLayerHighlights(root, sentences, true);
    expect(count).toBe(1);
    expect(scrolled).toBe(true);

    const marks = Array.from(
      root.querySelectorAll("mark[data-pdf-highlight='true']")
    ).map((m) => m.textContent);
    expect(marks).toEqual(["Refusal accuracy: 0.971, 95% CI", "0.855 to 0.995 (n=35)"]);
    expect(s1.querySelector("mark")).toBeNull();
    expect(s4.querySelector("mark")).toBeNull();
  });
});
