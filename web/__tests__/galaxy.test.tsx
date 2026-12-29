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

  it("renders separate document galaxy pills and filters results when focused", async () => {
    const user = userEvent.setup();
    const apiMod = await import("@/lib/api");
    vi.mocked(apiMod.fetchIdeaGalaxy).mockResolvedValueOnce({
      granularity: "sentence",
      total_chunks: 2,
      total_stars: 2,
      query: null,
      documents: [
        { doc_id: "d1", filename: "alpha.pdf", chunks: 1 },
        { doc_id: "d2", filename: "beta.pdf", chunks: 1 },
      ],
      galaxies: [
        {
          doc_id: "d1",
          filename: "alpha.pdf",
          color: "#60a5fa",
          granularity: "sentence",
          chunk_count: 1,
          star_count: 1,
          center_x: -6,
          center_y: 0,
          center_z: 0,
          radius: 5.2,
        },
        {
          doc_id: "d2",
          filename: "beta.pdf",
          color: "#a78bfa",
          granularity: "sentence",
          chunk_count: 1,
          star_count: 1,
          center_x: 6,
          center_y: 0,
          center_z: 0,
          radius: 5.2,
        },
      ],
      clusters: [
        { cluster_id: 0, label: "alpha.pdf", color: "#60a5fa", count: 1 },
        { cluster_id: 1, label: "beta.pdf", color: "#a78bfa", count: 1 },
      ],
      stars: [
        {
          star_id: "d1::0000::s000",
          chunk_id: "d1::0000",
          doc_id: "d1",
          filename: "alpha.pdf",
          heading_path: "Page 1",
          page_number: 1,
          text: "Alpha range metric 400 km.",
          highlight: "Alpha range metric 400 km.",
          x: -6,
          y: 0,
          z: 0,
          cluster_id: 0,
          cluster_label: "alpha.pdf",
          color: "#60a5fa",
          matched: false,
        },
        {
          star_id: "d2::0000::s000",
          chunk_id: "d2::0000",
          doc_id: "d2",
          filename: "beta.pdf",
          heading_path: "Page 1",
          page_number: 1,
          text: "Beta warranty term 5 years.",
          highlight: "Beta warranty term 5 years.",
          x: 6,
          y: 0,
          z: 0,
          cluster_id: 1,
          cluster_label: "beta.pdf",
          color: "#a78bfa",
          matched: false,
        },
      ],
    });

    render(
      <GalaxyWorkspace
        sessionId="00000000-0000-4000-8000-000000000001"
        hasDocuments={true}
        selectedDocIds={[]}
        activeConversation={null}
        themePreference="dark"
        onCycleTheme={() => {}}
        onOpenMobileSidebar={() => {}}
        onSelectCitation={() => {}}
        onReturnToChat={() => {}}
      />
    );

    expect(
      await screen.findByText(/2 document galaxies/i)
    ).toBeInTheDocument();
    expect(screen.getByText("Alpha range metric 400 km.")).toBeInTheDocument();
    expect(screen.getByText("Beta warranty term 5 years.")).toBeInTheDocument();

    const alphaPill = screen.getByRole("button", { name: /alpha\.pdf 1★/i });
    await user.click(alphaPill);
    expect(screen.getByText("Alpha range metric 400 km.")).toBeInTheDocument();
    expect(
      screen.queryByText("Beta warranty term 5 years.")
    ).not.toBeInTheDocument();
  });
});
