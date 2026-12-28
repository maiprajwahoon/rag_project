import type {
  ApiErrorKind,
  ChatRequestPayload,
  ChatResponse,
  ChatUiError,
  Citation,
  ClaimVerification,
  DocumentSourceResponse,
  DocumentSummary,
  GalaxyResponse,
  HealthResponse,
  IndexingStatusResponse,
  QuizDifficulty,
  SimplifyLanguage,
  SimplifyResponse,
  StudyAnswerResponse,
  StudyBankAnswerResponse,
  StudyBankResponse,
  StudyFlashcardsResponse,
  StudyMarks,
  StudyQuizResponse,
  UploadResponse,
} from "./types";

const DEFAULT_API_BASE_URL = "http://localhost:8000";

export function getApiBaseUrl(): string {
  const configured = process.env.NEXT_PUBLIC_API_URL?.trim();
  const base = configured && configured.length > 0 ? configured : DEFAULT_API_BASE_URL;
  return base.replace(/\/+$/, "");
}

export class ApiError extends Error {
  readonly status: number;
  readonly detail: string;
  readonly kind: ApiErrorKind;
  readonly retryAfterSeconds?: number;
  readonly retryable: boolean;

  constructor(params: {
    status: number;
    detail: string;
    message: string;
    kind: ApiErrorKind;
    retryAfterSeconds?: number;
    retryable: boolean;
  }) {
    super(params.message);
    this.name = "ApiError";
    this.status = params.status;
    this.detail = params.detail;
    this.kind = params.kind;
    this.retryAfterSeconds = params.retryAfterSeconds;
    this.retryable = params.retryable;
  }

  toChatUiError(): ChatUiError {
    return {
      kind: this.kind,
      message: this.message,
      retryAfterSeconds: this.retryAfterSeconds,
      retryable: this.retryable,
    };
  }
}

export function parseRetryAfter(value: string | null | undefined): number | undefined {
  if (!value) return undefined;
  const parsed = Number.parseInt(value.trim(), 10);
  if (Number.isFinite(parsed) && parsed > 0) {
    return parsed;
  }
  return undefined;
}

export function mapHttpError(
  status: number,
  detail: string,
  retryAfterHeader?: string | null
): ApiError {
  const cleanDetail = detail.trim();

  if (status === 409) {
    const isNoDocs = cleanDetail === "no_documents" || cleanDetail === "";
    return new ApiError({
      status,
      detail: cleanDetail,
      kind: "no_documents",
      message: isNoDocs
        ? "Upload at least one document before asking questions in My documents."
        : cleanDetail,
      retryable: false,
    });
  }

  if (status === 413) {
    return new ApiError({
      status,
      detail: cleanDetail,
      kind: "too_large",
      message: cleanDetail || "File exceeds the maximum allowed upload size.",
      retryable: false,
    });
  }

  if (status === 415) {
    return new ApiError({
      status,
      detail: cleanDetail,
      kind: "unsupported_type",
      message:
        cleanDetail || "Unsupported file type. Upload a .pdf, .docx, .txt, or .md file.",
      retryable: false,
    });
  }

  if (status === 422) {
    return new ApiError({
      status,
      detail: cleanDetail,
      kind: "unreadable",
      message: cleanDetail || "Could not process this file or request.",
      retryable: false,
    });
  }

  if (status === 429) {
    const retryAfterSeconds = parseRetryAfter(retryAfterHeader);
    const message =
      retryAfterSeconds !== undefined
        ? `Please wait ${retryAfterSeconds} seconds before trying again.`
        : cleanDetail || "Too many requests or session document limit reached.";
    return new ApiError({
      status,
      detail: cleanDetail,
      kind: "rate_limited",
      retryAfterSeconds,
      message,
      retryable: true,
    });
  }

  if (status === 502) {
    return new ApiError({
      status,
      detail: cleanDetail,
      kind: "bad_gateway",
      message: "The answer generator had an error. Please try again.",
      retryable: true,
    });
  }

  if (status === 503) {
    return new ApiError({
      status,
      detail: cleanDetail,
      kind: "service_unavailable",
      message: "The server or vector store is currently unavailable. Please retry.",
      retryable: true,
    });
  }

  return new ApiError({
    status,
    detail: cleanDetail,
    kind: "unknown",
    message: cleanDetail || `Request failed with status ${status}.`,
    retryable: status >= 500,
  });
}

async function readErrorDetail(response: Response): Promise<string> {
  try {
    const data = (await response.json()) as { detail?: unknown };
    if (typeof data.detail === "string") {
      return data.detail;
    }
    if (Array.isArray(data.detail) && data.detail.length > 0) {
      const first = data.detail[0] as { msg?: unknown };
      if (typeof first?.msg === "string") return first.msg;
    }
  } catch {
    // Non-JSON error body
  }
  return response.statusText || "";
}

async function requestJson<T>(
  path: string,
  options: {
    method?: "GET" | "POST" | "DELETE";
    sessionId?: string;
    body?: unknown;
    signal?: AbortSignal;
    baseUrl?: string;
    fetcher?: typeof fetch;
  } = {}
): Promise<T> {
  const fetcher = options.fetcher ?? fetch;
  const url = `${options.baseUrl ?? getApiBaseUrl()}${path}`;
  const headers: Record<string, string> = {};

  if (options.sessionId) {
    headers["X-Session-Id"] = options.sessionId;
  }
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }

  let response: Response;
  try {
    response = await fetcher(url, {
      method: options.method ?? "GET",
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: options.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      throw err;
    }
    throw new ApiError({
      status: 0,
      detail: err instanceof Error ? err.message : "Network error",
      kind: "network",
      message: "Unable to reach the API server. Please check your connection and retry.",
      retryable: true,
    });
  }

  if (!response.ok) {
    const detail = await readErrorDetail(response);
    throw mapHttpError(response.status, detail, response.headers.get("Retry-After"));
  }

  return (await response.json()) as T;
}

function uploadViaXhr(
  url: string,
  sessionId: string,
  file: File,
  onProgress: (percent: number) => void
): Promise<UploadResponse> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url);
    xhr.setRequestHeader("X-Session-Id", sessionId);

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        onProgress(Math.min(99, Math.round((event.loaded / event.total) * 100)));
      }
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress(100);
        try {
          resolve(JSON.parse(xhr.responseText) as UploadResponse);
        } catch {
          reject(
            new ApiError({
              status: xhr.status,
              detail: "Invalid JSON response",
              kind: "unknown",
              message: "Unexpected response from server.",
              retryable: false,
            })
          );
        }
        return;
      }

      let detail = xhr.statusText || "";
      try {
        const parsed = JSON.parse(xhr.responseText) as { detail?: unknown };
        if (typeof parsed.detail === "string") detail = parsed.detail;
      } catch {
        // Ignore parse failure
      }
      reject(
        mapHttpError(xhr.status, detail, xhr.getResponseHeader("Retry-After"))
      );
    };

    xhr.onerror = () => {
      reject(
        new ApiError({
          status: 0,
          detail: "Network error",
          kind: "network",
          message: "Upload failed because the server could not be reached.",
          retryable: true,
        })
      );
    };

    const formData = new FormData();
    formData.append("file", file);
    xhr.send(formData);
  });
}

export async function checkHealth(options?: {
  baseUrl?: string;
  fetcher?: typeof fetch;
  signal?: AbortSignal;
}): Promise<HealthResponse> {
  return requestJson<HealthResponse>("/health", {
    method: "GET",
    baseUrl: options?.baseUrl,
    fetcher: options?.fetcher,
    signal: options?.signal,
  });
}

export async function listDocuments(
  sessionId: string,
  options?: { baseUrl?: string; fetcher?: typeof fetch }
): Promise<DocumentSummary[]> {
  return requestJson<DocumentSummary[]>("/documents", {
    method: "GET",
    sessionId,
    baseUrl: options?.baseUrl,
    fetcher: options?.fetcher,
  });
}

export async function getDocumentStatus(
  sessionId: string,
  docId: string,
  options?: { baseUrl?: string; fetcher?: typeof fetch }
): Promise<IndexingStatusResponse> {
  return requestJson<IndexingStatusResponse>(
    `/documents/${encodeURIComponent(docId)}/status`,
    {
      method: "GET",
      sessionId,
      baseUrl: options?.baseUrl,
      fetcher: options?.fetcher,
    }
  );
}

export async function uploadDocument(
  sessionId: string,
  file: File,
  options?: {
    onProgress?: (percent: number) => void;
    baseUrl?: string;
    fetcher?: typeof fetch;
  }
): Promise<UploadResponse> {
  const baseUrl = options?.baseUrl ?? getApiBaseUrl();
  const url = `${baseUrl}/documents`;

  if (options?.onProgress && typeof XMLHttpRequest !== "undefined" && !options.fetcher) {
    return uploadViaXhr(url, sessionId, file, options.onProgress);
  }

  const fetcher = options?.fetcher ?? fetch;
  const formData = new FormData();
  formData.append("file", file);

  let response: Response;
  try {
    response = await fetcher(url, {
      method: "POST",
      headers: { "X-Session-Id": sessionId },
      body: formData,
    });
  } catch (err) {
    throw new ApiError({
      status: 0,
      detail: err instanceof Error ? err.message : "Network error",
      kind: "network",
      message: "Upload failed because the server could not be reached.",
      retryable: true,
    });
  }

  if (!response.ok) {
    const detail = await readErrorDetail(response);
    throw mapHttpError(response.status, detail, response.headers.get("Retry-After"));
  }

  options?.onProgress?.(100);
  return (await response.json()) as UploadResponse;
}

export async function deleteDocument(
  sessionId: string,
  docId: string,
  options?: { baseUrl?: string; fetcher?: typeof fetch }
): Promise<void> {
  await requestJson<unknown>(`/documents/${encodeURIComponent(docId)}`, {
    method: "DELETE",
    sessionId,
    baseUrl: options?.baseUrl,
    fetcher: options?.fetcher,
  });
}

export async function deleteSession(
  sessionId: string,
  options?: { baseUrl?: string; fetcher?: typeof fetch }
): Promise<void> {
  await requestJson<unknown>("/session", {
    method: "DELETE",
    sessionId,
    baseUrl: options?.baseUrl,
    fetcher: options?.fetcher,
  });
}

export async function sendChat(
  sessionId: string,
  payload: ChatRequestPayload,
  options?: { baseUrl?: string; fetcher?: typeof fetch; signal?: AbortSignal }
): Promise<ChatResponse> {
  return requestJson<ChatResponse>("/chat", {
    method: "POST",
    sessionId,
    body: payload,
    signal: options?.signal,
    baseUrl: options?.baseUrl,
    fetcher: options?.fetcher,
  });
}

export type StreamChatEvent =
  | { type: "status"; stage: string; message: string }
  | { type: "token"; text: string }
  | { type: "citations"; citations: Citation[] }
  | {
      type: "replace";
      answer: string;
      refused: boolean;
      refusal_reason: string | null;
      citations: Citation[];
    }
  | {
      type: "verify";
      groundedness_score: number;
      verified_claims: number;
      total_claims: number;
      citation_scores: Record<string, number>;
      claims: ClaimVerification[];
    }
  | {
      type: "done";
      refused: boolean;
      refusal_reason: string | null;
      attempts: number;
      retrieval_scores: number[];
      search_mode: string;
    }
  | { type: "error"; status: number; detail: string };

function parseSseFrame(frame: string): StreamChatEvent | null {
  let eventName = "message";
  const dataLines: string[] = [];
  for (const rawLine of frame.split(/\r?\n/)) {
    if (rawLine.startsWith("event:")) {
      eventName = rawLine.slice(6).trim();
    } else if (rawLine.startsWith("data:")) {
      dataLines.push(rawLine.slice(5).trim());
    }
  }
  if (dataLines.length === 0) return null;
  const payload = JSON.parse(dataLines.join("\n")) as Record<string, unknown>;
  return { type: eventName, ...payload } as StreamChatEvent;
}

export async function streamChat(
  sessionId: string,
  payload: ChatRequestPayload,
  options: {
    onEvent: (event: StreamChatEvent) => void;
    signal?: AbortSignal;
    baseUrl?: string;
    fetcher?: typeof fetch;
  }
): Promise<void> {
  const fetcher = options.fetcher ?? fetch;
  const url = `${options.baseUrl ?? getApiBaseUrl()}/chat/stream`;

  let response: Response;
  try {
    response = await fetcher(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
        "X-Session-Id": sessionId,
      },
      body: JSON.stringify(payload),
      signal: options.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      throw err;
    }
    throw new ApiError({
      status: 0,
      detail: err instanceof Error ? err.message : "Network error",
      kind: "network",
      message: "Unable to reach the API server. Please check your connection and retry.",
      retryable: true,
    });
  }

  if (!response.ok) {
    const detail = await readErrorDetail(response);
    throw mapHttpError(response.status, detail, response.headers.get("Retry-After"));
  }

  if (!response.body) {
    const text = await response.text();
    for (const block of text.split(/\r?\n\r?\n/)) {
      const ev = parseSseFrame(block.trim());
      if (ev) options.onEvent(ev);
    }
    return;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parts = buffer.split(/\r?\n\r?\n/);
      buffer = parts.pop() ?? "";
      for (const block of parts) {
        const trimmed = block.trim();
        if (!trimmed) continue;
        const ev = parseSseFrame(trimmed);
        if (ev) options.onEvent(ev);
      }
    }
    const remainder = (buffer + decoder.decode()).trim();
    if (remainder) {
      const ev = parseSseFrame(remainder);
      if (ev) options.onEvent(ev);
    }
  } finally {
    reader.releaseLock();
  }
}

export async function fetchStudyAnswer(
  sessionId: string,
  payload: { question: string; marks: StudyMarks; doc_ids?: string[] },
  options?: { baseUrl?: string; fetcher?: typeof fetch; signal?: AbortSignal }
): Promise<StudyAnswerResponse> {
  return requestJson<StudyAnswerResponse>("/study/answer", {
    method: "POST",
    sessionId,
    body: payload,
    signal: options?.signal,
    baseUrl: options?.baseUrl,
    fetcher: options?.fetcher,
  });
}

export async function analyzeQuestionBank(
  sessionId: string,
  payload: { text?: string; file?: File | null; doc_ids?: string[] },
  options?: { baseUrl?: string; fetcher?: typeof fetch; signal?: AbortSignal }
): Promise<StudyBankResponse> {
  const fetcher = options?.fetcher ?? fetch;
  const url = `${options?.baseUrl ?? getApiBaseUrl()}/study/bank`;
  const formData = new FormData();
  if (payload.text && payload.text.trim()) {
    formData.append("text", payload.text.trim());
  }
  if (payload.doc_ids && payload.doc_ids.length > 0) {
    formData.append("doc_ids", JSON.stringify(payload.doc_ids));
  }
  if (payload.file) {
    formData.append("file", payload.file);
  }

  let response: Response;
  try {
    response = await fetcher(url, {
      method: "POST",
      headers: { "X-Session-Id": sessionId },
      body: formData,
      signal: options?.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      throw err;
    }
    throw new ApiError({
      status: 0,
      detail: err instanceof Error ? err.message : "Network error",
      kind: "network",
      message: "Unable to reach the API server. Please check your connection and retry.",
      retryable: true,
    });
  }

  if (!response.ok) {
    const detail = await readErrorDetail(response);
    throw mapHttpError(response.status, detail, response.headers.get("Retry-After"));
  }

  return (await response.json()) as StudyBankResponse;
}

export async function generateBankAnswers(
  sessionId: string,
  payload: { questions: string[]; marks: StudyMarks; doc_ids?: string[] },
  options?: { baseUrl?: string; fetcher?: typeof fetch; signal?: AbortSignal }
): Promise<StudyBankAnswerResponse> {
  return requestJson<StudyBankAnswerResponse>("/study/bank/answer", {
    method: "POST",
    sessionId,
    body: payload,
    signal: options?.signal,
    baseUrl: options?.baseUrl,
    fetcher: options?.fetcher,
  });
}

export async function generateStudyQuiz(
  sessionId: string,
  payload: { n: number; difficulty: QuizDifficulty; doc_ids?: string[] },
  options?: { baseUrl?: string; fetcher?: typeof fetch; signal?: AbortSignal }
): Promise<StudyQuizResponse> {
  return requestJson<StudyQuizResponse>("/study/quiz", {
    method: "POST",
    sessionId,
    body: payload,
    signal: options?.signal,
    baseUrl: options?.baseUrl,
    fetcher: options?.fetcher,
  });
}

export async function fetchDocumentSource(
  sessionId: string,
  docId: string,
  options?: { baseUrl?: string; fetcher?: typeof fetch; signal?: AbortSignal }
): Promise<DocumentSourceResponse> {
  return requestJson<DocumentSourceResponse>(
    `/documents/${encodeURIComponent(docId)}/source`,
    {
      method: "GET",
      sessionId,
      signal: options?.signal,
      baseUrl: options?.baseUrl,
      fetcher: options?.fetcher,
    }
  );
}

export async function fetchDocumentFileBytes(
  sessionId: string,
  docId: string,
  options?: { baseUrl?: string; fetcher?: typeof fetch; signal?: AbortSignal }
): Promise<Uint8Array> {
  const fetcher = options?.fetcher ?? fetch;
  const url = `${options?.baseUrl ?? getApiBaseUrl()}/documents/${encodeURIComponent(docId)}/file`;
  let response: Response;
  try {
    response = await fetcher(url, {
      method: "GET",
      headers: { "X-Session-Id": sessionId },
      signal: options?.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      throw err;
    }
    throw new ApiError({
      status: 0,
      detail: err instanceof Error ? err.message : "Network error",
      kind: "network",
      message: "Unable to load original PDF file.",
      retryable: true,
    });
  }
  if (!response.ok) {
    const detail = await readErrorDetail(response);
    throw mapHttpError(response.status, detail, response.headers.get("Retry-After"));
  }
  const buf = await response.arrayBuffer();
  return new Uint8Array(buf);
}

export async function fetchIdeaGalaxy(
  sessionId: string,
  options?: {
    docIds?: string[];
    q?: string;
    baseUrl?: string;
    fetcher?: typeof fetch;
    signal?: AbortSignal;
  }
): Promise<GalaxyResponse> {
  const params = new URLSearchParams();
  for (const id of options?.docIds ?? []) {
    if (id.trim()) params.append("doc_ids", id.trim());
  }
  if (options?.q && options.q.trim()) {
    params.set("q", options.q.trim());
  }
  const suffix = params.toString() ? `?${params.toString()}` : "";
  return requestJson<GalaxyResponse>(`/galaxy${suffix}`, {
    method: "GET",
    sessionId,
    signal: options?.signal,
    baseUrl: options?.baseUrl,
    fetcher: options?.fetcher,
  });
}

export async function simplifyText(
  sessionId: string,
  payload: { text: string; language: SimplifyLanguage },
  options?: { baseUrl?: string; fetcher?: typeof fetch; signal?: AbortSignal }
): Promise<SimplifyResponse> {
  return requestJson<SimplifyResponse>("/simplify", {
    method: "POST",
    sessionId,
    body: payload,
    signal: options?.signal,
    baseUrl: options?.baseUrl,
    fetcher: options?.fetcher,
  });
}

export async function generateStudyFlashcards(
  sessionId: string,
  payload: { n: number; doc_ids?: string[] },
  options?: { baseUrl?: string; fetcher?: typeof fetch; signal?: AbortSignal }
): Promise<StudyFlashcardsResponse> {
  return requestJson<StudyFlashcardsResponse>("/study/flashcards", {
    method: "POST",
    sessionId,
    body: payload,
    signal: options?.signal,
    baseUrl: options?.baseUrl,
    fetcher: options?.fetcher,
  });
}
