import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CitationDrawer } from "@/components/CitationDrawer";
import type { Citation } from "@/lib/types";

afterEach(() => {
  cleanup();
});

const SAMPLE_CITATION: Citation = {
  chunk_id: "doc123::0004",
  source_path: "quarterly-report.pdf",
  heading_path: "Page 4 > Financial Summary",
  text: "Revenue grew by 24% year-over-year in Q3.",
  page_number: 4,
};

const UNPAGED_CITATION: Citation = {
  chunk_id: "doc999::0001",
  source_path: "notes.txt",
  heading_path: "Notes",
  text: "Unpaged notes excerpt.",
};

describe("CitationDrawer", () => {
  it("renders nothing when citation is null", () => {
    const { container } = render(
      <CitationDrawer citation={null} citationIndex={null} onClose={() => {}} />
    );
    expect(container.firstChild).toBeNull();
  });

  it("displays filename, page badge, heading path, chunk id, and excerpt text", () => {
    render(
      <CitationDrawer
        citation={SAMPLE_CITATION}
        citationIndex={2}
        onClose={() => {}}
      />
    );

    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText("Source [2]")).toBeInTheDocument();
    expect(screen.getByText("Page 4")).toBeInTheDocument();
    expect(screen.getByText("quarterly-report.pdf")).toBeInTheDocument();
    expect(screen.getByText("Page 4 > Financial Summary")).toBeInTheDocument();
    expect(
      screen.getByText("Revenue grew by 24% year-over-year in Q3.")
    ).toBeInTheDocument();
    expect(screen.getByText("doc123::0004")).toBeInTheDocument();
  });

  it("shows 'page unavailable' when page_number is absent instead of guessing", () => {
    render(
      <CitationDrawer
        citation={UNPAGED_CITATION}
        citationIndex={1}
        onClose={() => {}}
      />
    );
    expect(screen.getByText("page unavailable")).toBeInTheDocument();
  });

  it("closes on close button click or Escape key", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    render(
      <CitationDrawer
        citation={SAMPLE_CITATION}
        citationIndex={1}
        onClose={onClose}
      />
    );

    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: /close citation drawer/i }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
