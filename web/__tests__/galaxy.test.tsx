import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { GalaxyCanvas } from "@/components/galaxy/GalaxyCanvas";
import { GalaxyWorkspace } from "@/components/galaxy/GalaxyWorkspace";
import type { GalaxyResponse } from "@/lib/types";

const MOCK_GALAXY: GalaxyResponse = {
  granularity: "sentence",
  total_chunks: 2,
  total_stars: 2,
  query: "warranty",
  documents: [{ doc_id: "d1", filename: "manual.txt", chunks: 2 }],
  clusters: [
    { cluster_id: 0, label: "warranty · service", color: "#60a5fa", count: 2 },
  ],
  stars: [
    {
      star_id: "d1::0000::s000",
      chunk_id: "d1::0000",
      doc_id: "d1",
      filename: "manual.txt",
      heading_path: "Warranty",
      page_number: null,
      char_start: 0,
      char_end: 42,
      text: "The 5-year service warranty covers batteries.",
      highlight: "The 5-year service warranty covers batteries.",
      x: 1.5,
      y: -0.5,
      z: 0.2,
      cluster_id: 0,
      cluster_label: "warranty · service",
      color: "#60a5fa",
      score: 0.91,
      matched: true,
    },
  ],
};

vi.mock("@/lib/api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api")>("@/lib/api");
  return {
    ...actual,
    fetchIdeaGalaxy: vi.fn(async () => MOCK_GALAXY),
  };
});

afterEach(() => {
  cleanup();
});

describe("Idea Galaxy", () => {
  it("falls back cleanly to normal chat when WebGL is unavailable", async () => {
    const user = userEvent.setup();
    const onFallback = vi.fn();

    render(
      <GalaxyCanvas
        stars={MOCK_GALAXY.stars}
        hasQuery={false}
        focusedStarId={null}
        hoveredStarId={null}
        resetSignal={0}
        reducedMotion={true}
        onHoverStar={() => {}}
        onSelectStar={() => {}}
        onFallbackToChat={onFallback}
      />
    );

    expect(screen.getByTestId("galaxy-webgl-fallback")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /back to normal chat/i }));
    expect(onFallback).toHaveBeenCalledTimes(1);
  });

  it("displays 'page unavailable' for unpaged docs and triggers Open source", async () => {
    const user = userEvent.setup();
    const onSelectCitation = vi.fn();

    render(
      <GalaxyWorkspace
        sessionId="00000000-0000-4000-8000-000000000001"
        hasDocuments={true}
        selectedDocIds={[]}
        activeConversation={null}
        themePreference="dark"
        onCycleTheme={() => {}}
        onOpenMobileSidebar={() => {}}
        onSelectCitation={onSelectCitation}
        onReturnToChat={() => {}}
      />
    );

    const matches = await screen.findAllByText("manual.txt");
    expect(matches.length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText("page unavailable")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /open source/i }));
    expect(onSelectCitation).toHaveBeenCalledTimes(1);
  });
});
