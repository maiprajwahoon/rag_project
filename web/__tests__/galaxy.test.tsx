import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { GalaxyCanvas } from "@/components/galaxy/GalaxyCanvas";
import { GalaxyWorkspace } from "@/components/galaxy/GalaxyWorkspace";
import type { Conversation, GalaxyResponse } from "@/lib/types";

const MOCK_GALAXY: GalaxyResponse = {
  granularity: "chunk",
  total_chunks: 2,
  total_stars: 2,
  query: null,
  documents: [{ doc_id: "d1", filename: "manual.txt", chunks: 2 }],
  clusters: [
    { cluster_id: 0, label: "warranty · service", color: "#9bbcff", count: 2 },
  ],
  stars: [
    {
      star_id: "d1::0000",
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
      color: "#9bbcff",
      score: null,
      matched: false,
    },
    {
      star_id: "d1::0001",
      chunk_id: "d1::0001",
      doc_id: "d1",
      filename: "manual.txt",
      heading_path: "Specs",
      page_number: null,
      char_start: 43,
      char_end: 85,
      text: "Operating voltage is 240V AC.",
      highlight: "Operating voltage is 240V AC.",
      x: -1.5,
      y: 0.5,
      z: -0.2,
      cluster_id: 0,
      cluster_label: "warranty · service",
      color: "#cad7ff",
      score: null,
      matched: false,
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
  it("falls back cleanly to a text view when WebGL is unavailable", async () => {
    const user = userEvent.setup();
    const onSelectStar = vi.fn();

    render(
      <GalaxyCanvas
        stars={MOCK_GALAXY.stars}
        hasQuery={true}
        litRankByChunkId={{ "d1::0000": 1 }}
        focusedStarId="d1::0000"
        hoveredStarId={null}
        resetSignal={0}
        reducedMotion={true}
        onHoverStar={() => {}}
        onSelectStar={onSelectStar}
      />
    );

    expect(screen.getByTestId("galaxy-webgl-fallback")).toBeInTheDocument();
    expect(screen.getByText("Match #1")).toBeInTheDocument();
    await user.click(screen.getAllByRole("button", { name: /open source/i })[0]);
    expect(onSelectStar).toHaveBeenCalledTimes(1);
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
        onOpenMobileSidebar={() => {}}
        onSelectCitation={onSelectCitation}
      />
    );

    const matches = await screen.findAllByText("manual.txt");
    expect(matches.length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText("page unavailable").length).toBeGreaterThanOrEqual(1);
    await user.click(screen.getAllByRole("button", { name: /open source/i })[0]);
    expect(onSelectCitation).toHaveBeenCalledTimes(1);
    expect(onSelectCitation.mock.calls[0]?.[4]).toBe(true);
  });

  it("shows ranked matched chunks on grounded answer and 'Nothing matched' on refusal", async () => {
    const answeredConv: Conversation = {
      id: "c1",
      title: "Warranty",
      workspace: "uploads",
      createdAt: "2026-12-29T00:00:00Z",
      updatedAt: "2026-12-29T00:00:01Z",
      messages: [
        {
          id: "u1",
          role: "user",
          content: "How long is the warranty?",
          createdAt: "2026-12-29T00:00:00Z",
        },
        {
          id: "a1",
          role: "assistant",
          content: "The warranty lasts 5 years [d1::0000].",
          refused: false,
          citations: [
            {
              chunk_id: "d1::0000",
              source_path: "manual.txt",
              heading_path: "Warranty",
              text: "The 5-year service warranty covers batteries.",
              retrieval_score: 0.912,
              retrieval_rank: 1,
            },
          ],
          createdAt: "2026-12-29T00:00:01Z",
        },
      ],
    };

    const { rerender } = render(
      <GalaxyWorkspace
        sessionId="00000000-0000-4000-8000-000000000001"
        hasDocuments={true}
        selectedDocIds={[]}
        activeConversation={answeredConv}
        onOpenMobileSidebar={() => {}}
        onSelectCitation={() => {}}
      />
    );

    expect(
      await screen.findByText(/Answer · 1 matched star/i)
    ).toBeInTheDocument();
    expect(screen.getByText("0.912")).toBeInTheDocument();

    const refusedConv: Conversation = {
      ...answeredConv,
      messages: [
        answeredConv.messages[0],
        {
          id: "a2",
          role: "assistant",
          content: "I could not find enough support in your uploaded documents.",
          refused: true,
          citations: [],
          createdAt: "2026-12-29T00:00:02Z",
        },
      ],
    };

    rerender(
      <GalaxyWorkspace
        sessionId="00000000-0000-4000-8000-000000000001"
        hasDocuments={true}
        selectedDocIds={[]}
        activeConversation={refusedConv}
        onOpenMobileSidebar={() => {}}
        onSelectCitation={() => {}}
      />
    );

    expect(screen.getByTestId("galaxy-no-match")).toBeInTheDocument();
    expect(screen.getByText(/0 stars highlighted/i)).toBeInTheDocument();
  });
});
