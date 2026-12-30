import { useState } from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MotionConfig } from "motion/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CitationDrawer } from "@/components/CitationDrawer";
import { MessageBubble } from "@/components/MessageBubble";
import {
  getMessageMotionProps,
  HOVER_TRANSITION,
  PANEL_TRANSITION,
  PRESS_TAP,
} from "@/lib/motion";
import type { Citation, StoredMessage } from "@/lib/types";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const SAMPLE_CITATION: Citation = {
  chunk_id: "doc1::0002",
  source_path: "guide.md",
  heading_path: "Intro > Setup",
  text: "Run npm run dev to start the frontend.",
};

const SAMPLE_MESSAGE: StoredMessage = {
  id: "msg-1",
  role: "assistant",
  content: "You can start the dev server easily.",
  citations: [SAMPLE_CITATION],
  groundednessScore: 0.92,
  searchMode: "hybrid",
  createdAt: "2026-12-09T00:00:00Z",
};

function DrawerHarness() {
  const [selected, setSelected] = useState<{
    citation: Citation;
    index: number;
    layoutId: string;
  } | null>(null);

  return (
    <MotionConfig reducedMotion="user">
      <MessageBubble
        message={SAMPLE_MESSAGE}
        animateReveal={false}
        activeCitationLayoutId={selected?.layoutId ?? null}
        onSelectCitation={(citation, index, layoutId) =>
          setSelected({ citation, index, layoutId })
        }
      />
      <CitationDrawer
        citation={selected?.citation ?? null}
        citationIndex={selected?.index ?? null}
        layoutId={selected?.layoutId}
        onClose={() => setSelected(null)}
      />
    </MotionConfig>
  );
}

describe("Reduced motion & citation drawer flow", () => {
  it("disables translation and blur when reducedMotion is enabled", () => {
    const reduced = getMessageMotionProps(true);
    expect(reduced.initial).toEqual({ opacity: 0 });
    expect(reduced.animate).toEqual({ opacity: 1 });

    const normal = getMessageMotionProps(false);
    expect(normal.initial).toMatchObject({ opacity: 0, y: 8 });
    expect(normal.animate).toMatchObject({ opacity: 1, y: 0 });
    expect("filter" in normal.initial).toBe(false);
    expect(HOVER_TRANSITION).toMatchObject({ duration: 0.15, ease: "easeOut" });
    expect(PANEL_TRANSITION).toMatchObject({ duration: 0.2, ease: "easeOut" });
    expect(PRESS_TAP).toEqual({ scale: 0.98 });
  });

  it("renders newly arrived answer immediately when prefers-reduced-motion matches", async () => {
    vi.stubGlobal(
      "matchMedia",
      vi.fn().mockImplementation((query: string) => ({
        matches: query.includes("prefers-reduced-motion"),
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }))
    );

    render(
      <MotionConfig reducedMotion="user">
        <MessageBubble
          message={SAMPLE_MESSAGE}
          animateReveal={true}
          onSelectCitation={() => {}}
        />
      </MotionConfig>
    );

    // Under reduced motion, citation chips appear immediately without word-by-word delay
    expect(
      screen.getByRole("button", { name: /open citation 1: guide\.md/i })
    ).toBeInTheDocument();
    expect(screen.getByText(/supported/i)).toBeInTheDocument();
    expect(screen.getByText("92%")).toBeInTheDocument();
    expect(
      await screen.findByText(
        "You can start the dev server easily.",
        {},
        { timeout: 10000 }
      )
    ).toBeInTheDocument();
  });

  it("opens CitationDrawer when clicking a citation chip and closes via close button or Escape", async () => {
    const user = userEvent.setup();
    render(<DrawerHarness />);

    expect(screen.queryByRole("dialog")).toBeNull();

    await user.click(
      screen.getByRole("button", { name: /open citation 1: guide\.md/i })
    );

    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(
      screen.getByText("Run npm run dev to start the frontend.")
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: /close citation drawer/i })
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    await user.click(
      screen.getByRole("button", { name: /open citation 1: guide\.md/i })
    );
    expect(await screen.findByRole("dialog")).toBeInTheDocument();

    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
  });
});
