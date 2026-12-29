import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api";
import { CitationDrawer } from "@/components/CitationDrawer";
import type { Citation } from "@/lib/types";

vi.mock("@/lib/api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api")>("@/lib/api");
  return {
    ...actual,
    fetchDocumentSource: vi.fn(async () => ({
      doc_id: "0123456789abcdef0123456789abcdef",
      filename: "quarterly-report.pdf",
      has_pages: true,
      has_pdf: false,
      blocks: [
        {
          key: "page:4",
          page_number: 4,
          heading_path: "Page 4",
          text: "Revenue grew by 24% year-over-year in Q3.\nOperating expenses remained flat.",
          chunks: [],
        },
      ],
    })),
    fetchDocumentFileBytes: vi.fn(async () => {
      throw new ApiError({
        status: 404,
        detail: "Original PDF file unavailable; please re-upload this document.",
        message: "Original PDF file unavailable; please re-upload this document.",
        kind: "unknown",
        retryable: false,
      });
    }),
  };
});

afterEach(() => {
  cleanup();
});

const SAMPLE_CITATION: Citation = {
  chunk_id: "0123456789abcdef0123456789abcdef::0004",
  source_path: "quarterly-report.pdf",
  heading_path: "Page 4 > Financial Summary",
  text: "Revenue grew by 24% year-over-year in Q3.\nOperating expenses remained flat.",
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
    expect(screen.getByText("Financial Summary")).toBeInTheDocument();
    expect(
      screen.getByText(/Revenue grew by 24% year-over-year in Q3\./)
    ).toBeInTheDocument();
    expect(
      screen.getByText("0123456789abcdef0123456789abcdef::0004")
    ).toBeInTheDocument();
  });

  it("shows missing-PDF re-upload prompt and highlights only matched sentence in fallback text view", async () => {
    const user = userEvent.setup();
    render(
      <CitationDrawer
        citation={SAMPLE_CITATION}
        citationIndex={1}
        answerText="In Q3, revenue grew by 24% year-over-year [1]."
        sessionId="00000000-0000-4000-8000-000000000001"
        onClose={() => {}}
      />
    );

    await user.click(screen.getByRole("button", { name: /open source passage/i }));
    expect(await screen.findByTestId("missing-pdf-notice")).toHaveTextContent(/re-upload/i);

    const marks = screen.getByTestId("source-passage-view").querySelectorAll("mark[data-text-highlight='true']");
    expect(marks.length).toBe(1);
    expect(marks[0].textContent).toBe("Revenue grew by 24% year-over-year in Q3.");
  });

  it("opens full source view automatically in one click when autoOpenSource is true", async () => {
    render(
      <CitationDrawer
        citation={SAMPLE_CITATION}
        citationIndex={1}
        answerText="In Q3, revenue grew by 24% year-over-year [1]."
        sessionId="00000000-0000-4000-8000-000000000001"
        autoOpenSource={true}
        onClose={() => {}}
      />
    );

    expect(await screen.findByTestId("source-passage-view")).toBeInTheDocument();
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
