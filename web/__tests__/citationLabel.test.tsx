import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { MessageBubble } from "@/components/MessageBubble";
import { formatCitationChipLabel, getCleanHeadingPath } from "@/lib/citationLabel";
import type { StoredMessage } from "@/lib/types";

describe("citationLabel", () => {
  it("drops redundant Page N from heading_path when page_number is present", () => {
    expect(getCleanHeadingPath("Page 2", 2)).toBeNull();
    expect(getCleanHeadingPath("page 2", 2)).toBeNull();
    expect(getCleanHeadingPath("Page 2 > Summary", 2)).toBe("Summary");
    expect(getCleanHeadingPath("Overview > Setup", null)).toBe("Overview > Setup");
  });

  it("formats citation chip without duplicating Page N · Page N", () => {
    expect(formatCitationChipLabel(1, "report.pdf", 2, "Page 2")).toBe(
      "[1] report.pdf · Page 2"
    );
    expect(formatCitationChipLabel(2, "report.pdf", 2, "Page 2 > Evaluation")).toBe(
      "[2] report.pdf · Page 2 · Evaluation"
    );
    expect(formatCitationChipLabel(1, "notes.md", null, "Intro")).toBe(
      "[1] notes.md · page unavailable · Intro"
    );
  });

  it("renders MessageBubble citation chip once for PDF page citations", () => {
    const msg: StoredMessage = {
      id: "msg-1",
      role: "assistant",
      content: "Refusal accuracy was 0.971 [doc1::0001].",
      citations: [
        {
          chunk_id: "doc1::0001",
          source_path: "project_report.pdf",
          heading_path: "Page 2",
          page_number: 2,
          text: "Refusal accuracy: 0.971.",
        },
      ],
      createdAt: "2026-12-28T00:00:00Z",
    };

    render(
      <MessageBubble
        message={msg}
        animateReveal={false}
        onSelectCitation={() => {}}
      />
    );

    const chip = screen.getByRole("button", {
      name: /open citation 1: project_report\.pdf/i,
    });
    expect(chip).toHaveTextContent("[1] project_report.pdf · Page 2");
    expect(chip.textContent).not.toContain("Page 2 · Page 2");
  });
});
