import { describe, expect, it, vi } from "vitest";
import { act, render, renderHook, screen } from "@testing-library/react";

import * as apiModule from "@/lib/api";
import { streamChat, type StreamChatEvent } from "@/lib/api";
import { MessageBubble } from "@/components/MessageBubble";
import { useChat } from "@/hooks/useChat";
import { useDocuments } from "@/hooks/useDocuments";
import type { Conversation, StoredMessage } from "@/lib/types";

function sseResponse(frames: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of frames) {
        controller.enqueue(encoder.encode(frame));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

describe("Streaming SSE client and background indexing", () => {
  it("consumes SSE stream events in order and sends X-Session-Id", async () => {
    const fetcher = vi.fn<typeof fetch>(async () =>
      sseResponse([
        'event: status\ndata: {"stage":"searching","message":"Searching..."}\n\n',
        'event: token\ndata: {"text":"Hello "}\n\n',
        'event: token\ndata: {"text":"world [c1]."}\n\n',
        'event: citations\ndata: {"citations":[{"chunk_id":"c1","source_path":"a.md","heading_path":"H","text":"Hello world."}]}\n\n',
        'event: verify\ndata: {"groundedness_score":0.95,"verified_claims":1,"total_claims":1,"citation_scores":{"c1":0.95},"claims":[]}\n\n',
        'event: done\ndata: {"refused":false,"refusal_reason":null,"attempts":1,"retrieval_scores":[0.9],"search_mode":"hybrid"}\n\n',
      ])
    );

    const events: StreamChatEvent[] = [];
    await streamChat(
      "11111111-1111-4111-8111-111111111111",
      { question: "Hello?", workspace: "uploads" },
      {
        baseUrl: "http://api.test",
        fetcher,
        onEvent: (ev) => events.push(ev),
      }
    );

    expect(events.map((e) => e.type)).toEqual([
      "status",
      "token",
      "token",
      "citations",
      "verify",
      "done",
    ]);
    const [, init] = fetcher.mock.calls[0];
    expect((init?.headers as Record<string, string>)["X-Session-Id"]).toBe(
      "11111111-1111-4111-8111-111111111111"
    );
  });

  it("aborts an in-flight stream cleanly without storing an error bubble", async () => {
    const originalFetch = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn((_url, init?: RequestInit) => {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("Aborted", "AbortError"));
          });
        });
      })
    );

    try {
      let currentAssistant: StoredMessage = {
        id: "assistant-1",
        role: "assistant",
        content: "",
        createdAt: "2026-12-11T00:00:00Z",
      };
      const updates: StoredMessage[] = [];
      const conv: Conversation = {
        id: "conv-1",
        title: "New chat",
        workspace: "uploads",
        messages: [],
        createdAt: "2026-12-11T00:00:00Z",
        updatedAt: "2026-12-11T00:00:00Z",
      };

      const { result } = renderHook(() =>
        useChat({
          sessionId: "11111111-1111-4111-8111-111111111111",
          selectedDocIds: [],
          activeConversation: conv,
          appendMessage: (_cid, msg) => {
            if (msg.role === "assistant") currentAssistant = msg;
          },
          updateMessage: (_cid, _id, updater) => {
            currentAssistant = updater(currentAssistant);
            updates.push(currentAssistant);
          },
        })
      );

      let sendPromise: Promise<void>;
      act(() => {
        sendPromise = result.current.sendQuestion("What is in my notes?");
      });
      act(() => {
        result.current.stopStreaming();
      });
      await act(async () => {
        await sendPromise!;
      });

      const lastMsg = updates[updates.length - 1];
      expect(lastMsg?.isStreaming).toBe(false);
      expect(lastMsg?.isVerifying).toBe(false);
      expect(lastMsg?.aborted).toBe(true);
      expect(lastMsg?.error).toBeUndefined();
      expect(result.current.isSending).toBe(false);
    } finally {
      vi.stubGlobal("fetch", originalFetch);
    }
  });

  it("polls GET /documents/{doc_id}/status when upload enters background processing", async () => {
    vi.useFakeTimers();
    const originalFetch = globalThis.fetch;
    let pollCalls = 0;

    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/documents") && (!init?.method || init.method === "GET")) {
        const docs =
          pollCalls > 0
            ? [
                {
                  doc_id: "bg-doc-1",
                  filename: "large.pdf",
                  chunks: 12,
                  uploaded_at: "2026-12-30T00:00:00Z",
                  status: "ready",
                },
              ]
            : [];
        return new Response(JSON.stringify(docs), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/documents") && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            doc_id: "bg-doc-1",
            filename: "large.pdf",
            chunks: 0,
            status: "processing",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url.endsWith("/documents/bg-doc-1/status")) {
        pollCalls += 1;
        return new Response(
          JSON.stringify({
            doc_id: "bg-doc-1",
            filename: "large.pdf",
            status: "ready",
            progress: 100,
            chunks: 12,
            error: null,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response("{}", { status: 404 });
    });

    vi.stubGlobal("fetch", mockFetch as typeof fetch);

    try {
      const { result } = renderHook(() =>
        useDocuments("11111111-1111-4111-8111-111111111111")
      );
      await act(async () => {
        await Promise.resolve();
      });

      const uploadSpy = vi
        .spyOn(apiModule, "uploadDocument")
        .mockResolvedValueOnce({
          doc_id: "bg-doc-1",
          filename: "large.pdf",
          chunks: 0,
          status: "processing",
        });

      const file = new File(["hello pdf bytes"], "large.pdf", {
        type: "application/pdf",
      });
      await act(async () => {
        await result.current.uploadFiles([file]);
      });
      expect(uploadSpy).toHaveBeenCalledTimes(1);

      expect(result.current.documents[0]?.status).toBe("processing");
      expect(result.current.uploads[0]?.note).toBe("Indexing in background...");

      await act(async () => {
        await vi.advanceTimersByTimeAsync(800);
      });

      expect(pollCalls).toBeGreaterThanOrEqual(1);
      expect(result.current.documents[0]?.status).toBe("ready");
      expect(result.current.uploads[0]?.note).toBe("Indexed");
      uploadSpy.mockRestore();
    } finally {
      vi.useRealTimers();
      vi.stubGlobal("fetch", originalFetch);
    }
  });

  it("shows verifying indicator, flags unsupported claims, and marks stopped answers unverified", () => {
    const { rerender } = render(
      <MessageBubble
        message={{
          id: "m1",
          role: "assistant",
          content: "Draft text",
          isStreaming: false,
          isVerifying: true,
          createdAt: "2026-12-27T00:00:00Z",
        }}
        animateReveal={false}
        onSelectCitation={() => {}}
      />
    );
    expect(screen.getByText(/Checking against your pages/i)).toBeInTheDocument();

    rerender(
      <MessageBubble
        message={{
          id: "m1",
          role: "assistant",
          content: "Supported sentence. Invented unsupported figure 99%.",
          isStreaming: false,
          isVerifying: false,
          groundednessScore: 0.5,
          claims: [
            { sentence: "Supported sentence.", score: 0.9, supported: true },
            {
              sentence: "Invented unsupported figure 99%.",
              score: 0.1,
              supported: false,
            },
          ],
          createdAt: "2026-12-27T00:00:00Z",
        }}
        animateReveal={false}
        onSelectCitation={() => {}}
      />
    );
    expect(screen.getByText(/50%/)).toBeInTheDocument();
    expect(screen.getByText(/supported · 1 unclear/i)).toBeInTheDocument();
    expect(screen.getByText("Invented unsupported figure 99%.")).toBeInTheDocument();
    expect(screen.getByText(/Check/i)).toBeInTheDocument();
    expect(screen.getByText(/10%/)).toBeInTheDocument();

    rerender(
      <MessageBubble
        message={{
          id: "m2",
          role: "assistant",
          content: "Partial text before cancel",
          isStreaming: false,
          aborted: true,
          createdAt: "2026-12-27T00:00:00Z",
        }}
        animateReveal={false}
        onSelectCitation={() => {}}
      />
    );
    expect(screen.getByText(/Stopped · unchecked/i)).toBeInTheDocument();
  });
});
