import { act, cleanup, render, screen } from "@testing-library/react";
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
        onHoverStar={() => { }}
        onSelectStar={onSelectStar}
      />
    );

    expect(screen.getByTestId("galaxy-webgl-fallback")).toBeInTheDocument();
    expect(screen.getByText(/#1/)).toBeInTheDocument();
    await user.click(screen.getAllByRole("button", { name: /show me the page/i })[0]);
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
        onOpenMobileSidebar={() => { }}
        onSelectCitation={onSelectCitation}
      />
    );

    const matches = await screen.findAllByText("manual.txt");
    expect(matches.length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText("page unavailable").length).toBeGreaterThanOrEqual(1);
    await user.click(screen.getAllByRole("button", { name: /show me the page/i })[0]);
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
        onOpenMobileSidebar={() => { }}
        onSelectCitation={() => { }}
      />
    );

    expect(
      await screen.findByText(/Answer · 1 source/i)
    ).toBeInTheDocument();
    expect(screen.getByText("0.912")).toBeInTheDocument();
    // Planet detail overlay stays hidden until hovered or selected
    expect(
      screen.queryByRole("button", { name: /close planet details/i })
    ).not.toBeInTheDocument();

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
        onOpenMobileSidebar={() => { }}
        onSelectCitation={() => { }}
      />
    );

    expect(screen.getByTestId("galaxy-no-match")).toBeInTheDocument();
    expect(screen.getByText(/0 sources highlighted/i)).toBeInTheDocument();
  });

  it("replays real logged stages without re-running retrieval or LLM, with pause and skip", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const onSendQuestion = vi.fn();
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const replayConv: Conversation = {
      id: "c-replay",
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
          content: "The warranty is 5 years [d1::0000].",
          refused: false,
          citations: [
            {
              chunk_id: "d1::0000",
              source_path: "manual.txt",
              heading_path: "Warranty",
              text: "The 5-year service warranty covers batteries.",
              retrieval_rank: 1,
              retrieval_score: 0.912,
            },
          ],
          replayTrace: {
            sent_chunk_ids: ["d1::0000"],
            cited_chunk_ids: ["d1::0000"],
            stages: [
              {
                id: "candidates",
                label: "Retrieved candidates",
                detail: "2 candidate planets matched.",
                candidates: [
                  {
                    chunk_id: "d1::0000",
                    filename: "manual.txt",
                    heading_path: "Warranty",
                    score: 0.912,
                    score_label: "cosine",
                  },
                  {
                    chunk_id: "d1::0001",
                    filename: "manual.txt",
                    heading_path: "Specs",
                    score: 0.41,
                    score_label: "cosine",
                  },
                ],
              },
              {
                id: "context",
                label: "Sent to answer model",
                detail: "Kept 1 chunk; faded 1 lower-scoring chunk.",
                candidates: [
                  {
                    chunk_id: "d1::0000",
                    filename: "manual.txt",
                    heading_path: "Warranty",
                    score: 0.912,
                    score_label: "rrf",
                  },
                ],
              },
              {
                id: "cited",
                label: "Final cited sources",
                detail: "Highlighted 1 cited source.",
                candidates: [
                  {
                    chunk_id: "d1::0000",
                    filename: "manual.txt",
                    heading_path: "Warranty",
                    score: 0.912,
                    score_label: "cited",
                  },
                ],
              },
            ],
          },
          createdAt: "2026-12-29T00:00:01Z",
        },
      ],
    };

    try {
      render(
        <GalaxyWorkspace
          sessionId="00000000-0000-4000-8000-000000000001"
          hasDocuments={true}
          selectedDocIds={[]}
          activeConversation={replayConv}
          onOpenMobileSidebar={() => { }}
          onSendQuestion={onSendQuestion}
          onSelectCitation={() => { }}
        />
      );

      const replayBtn = await screen.findByRole("button", {
        name: /replay retrieval and answer/i,
      });
      const fetchCallsBefore = fetchSpy.mock.calls.length;

      await user.click(replayBtn);

      const hud = screen.getByTestId("replay-hud");
      expect(hud).toHaveTextContent("Answer Replay · Step 1 / 3");
      expect(hud).toHaveTextContent("Retrieved candidates");
      expect(hud).toHaveTextContent("0.912");
      expect(hud).not.toHaveTextContent(/rerank/i);
      expect(onSendQuestion).not.toHaveBeenCalled();
      expect(fetchSpy.mock.calls.length).toBe(fetchCallsBefore);

      // Pause, jump to step 2 (shows faded chunk count), then skip cleanly
      await user.click(screen.getByRole("button", { name: /pause/i }));
      expect(screen.getByRole("button", { name: /resume/i })).toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: /next/i }));
      expect(screen.getByTestId("replay-hud")).toHaveTextContent("1 faded");
      expect(screen.getByTestId("replay-hud")).toHaveTextContent(
        "Sent to answer model"
      );

      await user.click(screen.getByRole("button", { name: /skip/i }));
      expect(screen.queryByTestId("replay-hud")).not.toBeInTheDocument();
    } finally {
      fetchSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it("starts Answer Replay paused when prefers-reduced-motion is enabled", async () => {
    const user = userEvent.setup();
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes("prefers-reduced-motion"),
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    const replayConv: Conversation = {
      id: "c-reduced",
      title: "Warranty",
      workspace: "uploads",
      createdAt: "2026-12-29T00:00:00Z",
      updatedAt: "2026-12-29T00:00:01Z",
      messages: [
        {
          id: "u1",
          role: "user",
          content: "Warranty?",
          createdAt: "2026-12-29T00:00:00Z",
        },
        {
          id: "a1",
          role: "assistant",
          content: "5 years [d1::0000].",
          refused: false,
          citations: [
            {
              chunk_id: "d1::0000",
              source_path: "manual.txt",
              heading_path: "Warranty",
              text: "The 5-year service warranty covers batteries.",
            },
          ],
          replayTrace: {
            sent_chunk_ids: ["d1::0000"],
            cited_chunk_ids: ["d1::0000"],
            stages: [
              {
                id: "candidates",
                label: "Retrieved candidates",
                detail: "1 candidate matched.",
                candidates: [
                  {
                    chunk_id: "d1::0000",
                    filename: "manual.txt",
                    heading_path: "Warranty",
                    score: 0.91,
                    score_label: "cosine",
                  },
                ],
              },
              {
                id: "cited",
                label: "Final cited sources",
                detail: "Highlighted 1 cited source.",
                candidates: [
                  {
                    chunk_id: "d1::0000",
                    filename: "manual.txt",
                    heading_path: "Warranty",
                    score: 0.91,
                    score_label: "cited",
                  },
                ],
              },
            ],
          },
          createdAt: "2026-12-29T00:00:01Z",
        },
      ],
    };

    try {
      render(
        <GalaxyWorkspace
          sessionId="00000000-0000-4000-8000-000000000001"
          hasDocuments={true}
          selectedDocIds={[]}
          activeConversation={replayConv}
          onOpenMobileSidebar={() => { }}
          onSelectCitation={() => { }}
        />
      );

      await user.click(
        await screen.findByRole("button", { name: /replay retrieval and answer/i })
      );

      const hud = screen.getByTestId("replay-hud");
      expect(hud).toHaveTextContent("Answer Replay · Step 1 / 2");
      expect(screen.getByRole("button", { name: /resume/i })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /next/i })).toBeInTheDocument();
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });

  it("hides mic button when speech recognition is unsupported", async () => {
    render(
      <GalaxyWorkspace
        sessionId="00000000-0000-4000-8000-000000000001"
        hasDocuments={true}
        selectedDocIds={[]}
        activeConversation={null}
        onOpenMobileSidebar={() => { }}
        onSelectCitation={() => { }}
      />
    );

    await screen.findByTestId("galaxy-webgl-fallback");
    expect(screen.queryByRole("button", { name: /voice input/i })).toBeNull();
  });

  it("dictates into the question box for editing without auto-sending and shows audio disclosure", async () => {
    const user = userEvent.setup();
    const onSendQuestion = vi.fn();

    let capturedOnResult:
      | ((ev: {
        results: ArrayLike<{
          0: { transcript: string };
          isFinal: boolean;
          length: number;
        }>;
      }) => void)
      | null = null;

    class MockSpeechRecognition {
      continuous = false;
      interimResults = false;
      lang = "en-US";
      onresult: typeof capturedOnResult = null;
      onerror: ((ev: { error?: string }) => void) | null = null;
      onend: (() => void) | null = null;
      start = vi.fn(() => {
        capturedOnResult = this.onresult;
      });
      stop = vi.fn(() => {
        this.onend?.();
      });
      abort = vi.fn();
    }

    vi.stubGlobal("webkitSpeechRecognition", MockSpeechRecognition);

    try {
      render(
        <GalaxyWorkspace
          sessionId="00000000-0000-4000-8000-000000000001"
          hasDocuments={true}
          selectedDocIds={[]}
          activeConversation={null}
          onOpenMobileSidebar={() => { }}
          onSendQuestion={onSendQuestion}
          onSelectCitation={() => { }}
        />
      );

      await screen.findByTestId("galaxy-webgl-fallback");

      const micBtn = await screen.findByRole("button", {
        name: /voice input/i,
      });
      await user.click(micBtn);

      expect(screen.getByRole("button", { name: /stop listening/i })).toHaveAttribute(
        "aria-pressed",
        "true"
      );
      expect(
        screen.getByText(/browser may send audio to its speech service/i)
      ).toBeInTheDocument();

      // Simulate speech recognition delivering words
      act(() => {
        capturedOnResult?.({
          results: [{ 0: { transcript: "battery warranty" }, isFinal: true, length: 1 }],
        });
      });

      const input = screen.getByLabelText(/search or ask inside idea galaxy/i) as HTMLInputElement;
      expect(input.value).toBe("battery warranty");
      // Never sends automatically
      expect(onSendQuestion).not.toHaveBeenCalled();

      // User can edit the dictated words before sending
      await user.type(input, " period");
      expect(input.value).toBe("battery warranty period");
      expect(onSendQuestion).not.toHaveBeenCalled();

      await user.click(screen.getByRole("button", { name: /^ask$/i }));
      expect(onSendQuestion).toHaveBeenCalledWith("battery warranty period");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("shows an error heading in the right panel instead of 'Reading your pages...' when an error occurs", async () => {
    const errorConv: Conversation = {
      id: "conv-err",
      title: "Error chat",
      workspace: "uploads",
      createdAt: "2026-12-30T00:00:00Z",
      updatedAt: "2026-12-30T00:00:00Z",
      messages: [
        {
          id: "u1",
          role: "user",
          content: "What is the voltage?",
          createdAt: "2026-12-30T00:00:00Z",
        },
        {
          id: "a1",
          role: "assistant",
          content: "",
          error: {
            kind: "network",
            message: "Unable to reach the API server. Please check your connection and retry.",
            retryable: true,
          },
          createdAt: "2026-12-30T00:00:01Z",
        },
      ],
    };

    render(
      <GalaxyWorkspace
        sessionId="00000000-0000-4000-8000-000000000001"
        hasDocuments={true}
        selectedDocIds={[]}
        activeConversation={errorConv}
        onOpenMobileSidebar={() => {}}
        onSelectCitation={() => {}}
      />
    );

    await screen.findByTestId("galaxy-webgl-fallback");
    expect(screen.getByText("Couldn't answer")).toBeInTheDocument();
    expect(screen.queryByText("Reading your pages...")).toBeNull();
  });
});
