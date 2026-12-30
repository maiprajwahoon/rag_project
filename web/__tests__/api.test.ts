import { describe, expect, it, vi } from "vitest";

import {
  ApiError,
  checkHealth,
  mapHttpError,
  sendChat,
  uploadDocument,
} from "@/lib/api";

function jsonResponse(
  body: unknown,
  status: number,
  headers?: Record<string, string>
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

describe("API client error mapping", () => {
  it("maps 409, 413, 415, 422, 429, 502, and 503 appropriately", () => {
    const err409 = mapHttpError(409, "no_documents");
    expect(err409.kind).toBe("no_documents");
    expect(err409.retryable).toBe(false);
    expect(err409.message.toLowerCase()).toContain("upload");

    const err413 = mapHttpError(413, "File exceeds maximum size of 10 MB");
    expect(err413.kind).toBe("too_large");
    expect(err413.retryable).toBe(false);
    expect(err413.message).toBe(
      "File exceeds maximum size of 10 MB. Try splitting it or choosing a smaller file."
    );

    const err415 = mapHttpError(415, "Unsupported file type");
    expect(err415.kind).toBe("unsupported_type");

    const err422 = mapHttpError(422, "PDF may be scanned");
    expect(err422.kind).toBe("unreadable");
    expect(err422.message).toContain("scanned");

    const err429 = mapHttpError(429, "Rate limit exceeded", "42");
    expect(err429.kind).toBe("rate_limited");
    expect(err429.retryAfterSeconds).toBe(42);
    expect(err429.message).toBe("Please wait 42 seconds before trying again.");
    expect(err429.retryable).toBe(true);

    const err502 = mapHttpError(502, "bad gateway");
    expect(err502.kind).toBe("bad_gateway");
    expect(err502.retryable).toBe(true);

    const err503 = mapHttpError(503, "vector store unavailable");
    expect(err503.kind).toBe("service_unavailable");
    expect(err503.retryable).toBe(true);
  });

  it("sends X-Session-Id on chat and uploads, but not on /health", async () => {
    const fetcher = vi.fn<typeof fetch>(async () =>
      jsonResponse({ status: "ok" }, 200)
    );

    await checkHealth({ baseUrl: "http://api.test", fetcher });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [, healthInit] = fetcher.mock.calls[0];
    expect((healthInit?.headers as Record<string, string>)["X-Session-Id"]).toBeUndefined();

    fetcher.mockResolvedValueOnce(
      jsonResponse(
        {
          answer: "Hello",
          refused: false,
          refusal_reason: null,
          attempts: 1,
          retrieval_scores: [0.9],
          citations: [],
        },
        200
      )
    );
    await sendChat(
      "11111111-1111-4111-8111-111111111111",
      { question: "What is this?", workspace: "uploads" },
      { baseUrl: "http://api.test", fetcher }
    );
    const [, chatInit] = fetcher.mock.calls[1];
    expect((chatInit?.headers as Record<string, string>)["X-Session-Id"]).toBe(
      "11111111-1111-4111-8111-111111111111"
    );
  });

  it("maps fetch network errors and HTTP upload errors into ApiError", async () => {
    const failingFetch = vi.fn<typeof fetch>(async () => {
      throw new TypeError("Failed to fetch");
    });

    await expect(
      sendChat(
        "11111111-1111-4111-8111-111111111111",
        { question: "Hello?", workspace: "uploads" },
        { baseUrl: "http://api.test", fetcher: failingFetch }
      )
    ).rejects.toMatchObject({
      kind: "network",
      retryable: true,
    });

    const uploadRejectFetch = vi.fn<typeof fetch>(async () =>
      jsonResponse({ detail: "Too many uploads" }, 429, { "Retry-After": "15" })
    );
    const file = new File(["hello"], "notes.txt", { type: "text/plain" });

    try {
      await uploadDocument("11111111-1111-4111-8111-111111111111", file, {
        baseUrl: "http://api.test",
        fetcher: uploadRejectFetch,
      });
      expect.unreachable("Expected uploadDocument to throw ApiError");
    } catch (err) {
      expect(err).toBeInstanceOf(ApiError);
      const apiErr = err as ApiError;
      expect(apiErr.status).toBe(429);
      expect(apiErr.retryAfterSeconds).toBe(15);
      expect(apiErr.message).toContain("15 seconds");
    }
  });
});
